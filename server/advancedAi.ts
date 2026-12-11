import { GoogleGenAI, Type } from '@google/genai';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  buildAttendanceSnapshot,
  formatReadableAiError,
  generateWithFallback,
  getAiClient,
  getTodayIsoDate,
} from './attendanceAi';

// Dedicated module-scope Live API client (BidiGenerateContent requires v1beta; SDK 3.x defaults to v1).
export const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY ?? '',
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export type SupportedDocType = 'pdf' | 'docx' | 'xlsx' | 'pptx';

const MIME_TO_DOC_TYPE: Record<string, SupportedDocType> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};

const EXT_TO_DOC_TYPE: Record<string, SupportedDocType> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pptx': 'pptx',
};

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function extractTextFromWordXml(xml: string): string {
  const lines: string[] = [];
  // Extract tables first or walk paragraphs in sequence
  const paragraphMatches = xml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? [];
  for (const p of paragraphMatches) {
    const runs = Array.from(p.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)).map((m) =>
      decodeXmlEntities(m[1] ?? '')
    );
    const line = runs.join('').trim();
    if (line) {
      lines.push(line);
    }
  }
  if (lines.length === 0) {
    const fallbackRuns = Array.from(xml.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)).map((m) =>
      decodeXmlEntities(m[1] ?? '')
    );
    return fallbackRuns.join(' ').trim();
  }
  return lines.join('\n');
}

async function extractDocxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const sections: string[] = [];

  const headerFiles = Object.keys(zip.files)
    .filter((name) => /^word\/header\d*\.xml$/.test(name))
    .sort();
  for (const file of headerFiles) {
    const xml = await zip.files[file].async('text');
    const txt = extractTextFromWordXml(xml);
    if (txt) sections.push(txt);
  }

  const mainDoc = zip.files['word/document.xml'];
  if (!mainDoc) {
    throw new Error('ملف Word غير صالح أو لا يحتوي على محتوى نصي (word/document.xml).');
  }
  const mainXml = await mainDoc.async('text');

  // Preserve table rows cleanly by extracting w:tr cells separated by " | "
  const tableBlocks: string[] = [];
  const rowMatches = mainXml.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) ?? [];
  for (const row of rowMatches) {
    const cells = (row.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) ?? []).map((cell) => {
      const cellText = Array.from(cell.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g))
        .map((m) => decodeXmlEntities(m[1] ?? ''))
        .join('')
        .trim();
      return cellText;
    });
    if (cells.some((c) => c.length > 0)) {
      tableBlocks.push(cells.join(' | '));
    }
  }

  const bodyText = extractTextFromWordXml(mainXml);
  if (bodyText) sections.push(bodyText);
  if (tableBlocks.length > 0) {
    sections.push('\n--- الجداول المستخرجة من الملف ---\n' + tableBlocks.join('\n'));
  }

  const combined = sections.join('\n').trim();
  if (!combined) {
    throw new Error('لم يتم العثور على نصوص مقروءة داخل ملف Word.');
  }
  return combined;
}

function extractExcelText(buffer: Buffer): string {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  if (!workbook.SheetNames.length) {
    throw new Error('ملف Excel فارغ ولا يحتوي على أوراق عمل.');
  }
  const parts: string[] = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false }).trim();
    if (csv) {
      parts.push(`### ورقة: ${sheetName}\n${csv}`);
    }
  }
  const combined = parts.join('\n\n').trim();
  if (!combined) {
    throw new Error('لا توجد بيانات نصية أو رقمية مقروءة داخل ملف Excel.');
  }
  return combined;
}

async function extractPptxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const numA = Number(a.match(/slide(\d+)\.xml/)?.[1] ?? 0);
      const numB = Number(b.match(/slide(\d+)\.xml/)?.[1] ?? 0);
      return numA - numB;
    });

  if (slideFiles.length === 0) {
    throw new Error('ملف PowerPoint غير صالح أو لا يحتوي على شرائح.');
  }

  const slideTexts: string[] = [];
  for (const slidePath of slideFiles) {
    const slideNum = slidePath.match(/slide(\d+)\.xml/)?.[1] ?? '';
    const xml = await zip.files[slidePath].async('text');
    const paragraphs = xml.match(/<a:p[\s>][\s\S]*?<\/a:p>/g) ?? [];
    const lines: string[] = [];
    for (const p of paragraphs) {
      const runs = Array.from(p.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)).map((m) =>
        decodeXmlEntities(m[1] ?? '')
      );
      const line = runs.join('').trim();
      if (line) lines.push(line);
    }

    // Check matching notesSlide if any
    const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
    let notesStr = '';
    if (zip.files[notesPath]) {
      const notesXml = await zip.files[notesPath].async('text');
      const noteRuns = Array.from(notesXml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)).map((m) =>
        decodeXmlEntities(m[1] ?? '')
      );
      const cleanedNotes = noteRuns.join(' ').trim();
      if (cleanedNotes) notesStr = `\n[ملاحظات المتحدث]: ${cleanedNotes}`;
    }

    if (lines.length > 0 || notesStr) {
      slideTexts.push(`--- الشريحة ${slideNum} ---\n${lines.join('\n')}${notesStr}`);
    }
  }

  const combined = slideTexts.join('\n\n').trim();
  if (!combined) {
    throw new Error('لم يتم العثور على نصوص داخل شرائح PowerPoint.');
  }
  return combined;
}

function resolveDocType(fileName: string, mimeType: string): {
  docType: SupportedDocType;
  canonicalMime: string;
} {
  const lowerMime = mimeType.toLowerCase().trim();
  if (MIME_TO_DOC_TYPE[lowerMime]) {
    return { docType: MIME_TO_DOC_TYPE[lowerMime], canonicalMime: lowerMime };
  }
  const lowerName = fileName.toLowerCase().trim();
  const extMatch = Object.keys(EXT_TO_DOC_TYPE).find((ext) => lowerName.endsWith(ext));
  if (extMatch) {
    const docType = EXT_TO_DOC_TYPE[extMatch];
    const canonicalMime =
      Object.entries(MIME_TO_DOC_TYPE).find(([, v]) => v === docType)?.[0] ?? 'application/pdf';
    return { docType, canonicalMime };
  }
  throw Object.assign(
    new Error('صيغة الملف غير مدعومة. الصيغ المدعومة هي: PDF و Word (.docx) و Excel (.xlsx) و PowerPoint (.pptx).'),
    { statusCode: 400 }
  );
}

const DOCUMENT_ANALYSIS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: {
      type: Type.STRING,
      description: 'Comprehensive yet concise Arabic summary of the document.',
    },
    keyPoints: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Ordered list of key takeaways, facts, or decisions in Arabic.',
    },
    detectedMetadata: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        date: { type: Type.STRING },
        subjectName: { type: Type.STRING },
        instructorName: { type: Type.STRING },
        department: { type: Type.STRING },
      },
      required: ['title', 'date', 'subjectName', 'instructorName', 'department'],
    },
    containsAttendanceData: {
      type: Type.BOOLEAN,
      description: 'True if the file contains student attendance rows or signatures.',
    },
    extractedRows: {
      type: Type.ARRAY,
      description:
        'Extracted student attendance rows if containsAttendanceData is true, otherwise key table/structured items.',
      items: {
        type: Type.OBJECT,
        properties: {
          studentName: { type: Type.STRING },
          status: { type: Type.STRING },
          signed: { type: Type.BOOLEAN },
          note: { type: Type.STRING },
        },
        required: ['studentName', 'status', 'signed', 'note'],
      },
    },
    extractedTextPreview: {
      type: Type.STRING,
      description: 'Clean Arabic/original excerpt of key text or records from the file (max 2500 chars).',
    },
  },
  required: [
    'summary',
    'keyPoints',
    'detectedMetadata',
    'containsAttendanceData',
    'extractedRows',
    'extractedTextPreview',
  ],
};

export async function processDocumentAnalysis(body: unknown) {
  const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const fileName = String(payload.fileName ?? '').trim();
  const mimeType = String(payload.mimeType ?? '').trim();
  const fileBase64Raw = typeof payload.fileBase64 === 'string' ? payload.fileBase64 : '';
  const question = typeof payload.question === 'string' ? payload.question.trim() : '';

  if (!fileName || !fileBase64Raw || fileBase64Raw.length < 20) {
    throw Object.assign(new Error('يرجى اختيار ملف صالح للتحليل (PDF أو Word أو Excel أو PowerPoint).'), {
      statusCode: 400,
    });
  }

  const { docType, canonicalMime } = resolveDocType(fileName, mimeType);
  const cleanBase64 = fileBase64Raw.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleanBase64, 'base64');

  if (buffer.length === 0) {
    throw Object.assign(new Error('محتوى الملف فارغ أو تالف.'), { statusCode: 400 });
  }
  if (buffer.length > 25 * 1024 * 1024) {
    throw Object.assign(new Error('حجم الملف كبير جداً. الحد الأقصى المسموح به هو 25 ميجابايت.'), {
      statusCode: 400,
    });
  }

  const ai = getAiClient();
  const today = getTodayIsoDate();

  let docParts: Array<{ inlineData?: { mimeType: string; data: string }; fileData?: { mimeType: string; fileUri: string }; text?: string }> = [];
  let extractedLocalText = '';

  if (docType === 'pdf') {
    if (buffer.length > 10 * 1024 * 1024) {
      // Large PDF: upload via Gemini Files API
      const uploaded = await ai.files.upload({
        file: new Blob([buffer], { type: 'application/pdf' }),
        config: { mimeType: 'application/pdf', displayName: fileName },
      });
      if (!uploaded.uri) {
        throw new Error('تعذر رفع ملف PDF الكبير إلى واجهة الملفات.');
      }
      docParts = [
        {
          fileData: {
            mimeType: uploaded.mimeType ?? 'application/pdf',
            fileUri: uploaded.uri,
          },
        },
      ];
    } else {
      docParts = [
        {
          inlineData: {
            mimeType: 'application/pdf',
            data: cleanBase64,
          },
        },
      ];
    }
  } else if (docType === 'docx') {
    extractedLocalText = await extractDocxText(buffer);
    docParts = [
      {
        text: `محتوى مستند Word المستخرج من الملف (${fileName}):\n"""\n${extractedLocalText.slice(0, 60000)}\n"""`,
      },
    ];
  } else if (docType === 'xlsx') {
    extractedLocalText = extractExcelText(buffer);
    docParts = [
      {
        text: `جداول بيانات Excel المستخرجة من الملف (${fileName}):\n"""\n${extractedLocalText.slice(0, 60000)}\n"""`,
      },
    ];
  } else {
    extractedLocalText = await extractPptxText(buffer);
    docParts = [
      {
        text: `نصوص شرائح PowerPoint المستخرجة من الملف (${fileName}):\n"""\n${extractedLocalText.slice(0, 60000)}\n"""`,
      },
    ];
  }

  // Mode 1: Grounded Q&A about the uploaded file
  if (question) {
    const validHistory = Array.isArray(payload.history)
      ? payload.history
          .filter(
            (h: unknown): h is { role: 'user' | 'model'; text: string } =>
              Boolean(h) &&
              typeof h === 'object' &&
              ((h as Record<string, unknown>).role === 'user' ||
                (h as Record<string, unknown>).role === 'model') &&
              typeof (h as Record<string, unknown>).text === 'string'
          )
          .slice(-8)
      : [];

    const contents = [
      {
        role: 'user' as const,
        parts: [
          ...docParts,
          {
            text: `هذا هو الملف المرفق (${fileName}). أجب عن أسئلة المستخدم استناداً إلى محتوى هذا الملف فقط باللغة العربية الواضحة.`,
          },
        ],
      },
      {
        role: 'model' as const,
        parts: [{ text: 'تم الاطلاع على محتوى الملف بالكامل. تفضل بطرح سؤالك.' }],
      },
      ...validHistory.map((h) => ({
        role: h.role,
        parts: [{ text: h.text }],
      })),
      {
        role: 'user' as const,
        parts: [{ text: question }],
      },
    ];

    const response = await generateWithFallback(ai, {
      contents,
      systemInstruction:
        'أنت محلل مستندات أكاديمية وإدارية دقيق باللغة العربية. أجب عن السؤال بالاعتماد حصراً على محتوى الملف المرفق. إذا لم تتوفر المعلومة داخل الملف، اذكر ذلك بوضوح ولا تخترع أي بيانات.',
    });

    return {
      answer:
        (response.text ?? '').trim() ||
        'لم أتمكن من استخلاص إجابة واضحة من الملف لهذا السؤال.',
    };
  }

  // Mode 2: Initial structured document analysis
  const promptText = `قم بتحليل الملف المرفق (${fileName}) بدقة بالغة واستخرج ما يلي بصيغة JSON:
1. summary: ملخص عربي شامل وواضح لأهم ما ورد في الملف.
2. keyPoints: قائمة مرتبة بأهم النقاط والأرقام أو القرارات أو المحاور الواردة في الملف.
3. detectedMetadata:
   - title: عنوان المستند أو الموضوع الرئيسي.
   - date: التاريخ المذكور بصيغة YYYY-MM-DD (أو ${today} إذا لم يُذكر، أو "" إذا غير منطبق).
   - subjectName: اسم المادة الدراسية إن وُجدت، وإلا "".
   - instructorName: اسم التدريسي/المحاضر إن وُجد، وإلا "".
   - department: اسم القسم أو المرحلة إن وُجد، وإلا "".
4. containsAttendanceData: true إذا كان الملف يحتوي على قائمة حضور طلبة أو غياب أو تواقيع؛ وإلا false.
5. extractedRows: إذا كان الملف يحتوي على بيانات طلبة/حضور، استخرج كل طالب (studentName، status بالعربية مثل حاضر/غائب، signed كقيمة منطقية، note ملاحظة مختصرة). وإذا كان الملف غير متعلق بالحضور (مثل محاضرة أو تقرير)، اترك القائمة فارغة [] أو أدرج أهم البنود الجدولية إن وجدت.
6. extractedTextPreview: مقتطف نصي واضح ومنظم لأبرز محتوى الملف (حتى 2000 حرف) للاستخدام في البحث الدلالي لاحقاً.`;

  const response = await generateWithFallback(ai, {
    contents: {
      parts: [...docParts, { text: promptText }],
    },
    systemInstruction:
      'You are an expert document intelligence assistant specializing in Arabic and English academic documents (PDF, Word, Excel, PowerPoint). Return valid JSON strictly matching the schema and grounded strictly in the uploaded file.',
    responseMimeType: 'application/json',
    responseSchema: DOCUMENT_ANALYSIS_SCHEMA,
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());

  const extractedRows = Array.isArray(parsed.extractedRows)
    ? parsed.extractedRows
        .filter((r: unknown) => r && typeof r === 'object')
        .map((r: Record<string, unknown>) => ({
          studentName: String(r.studentName ?? '').trim().slice(0, 160),
          status: String(r.status ?? '').trim().slice(0, 80),
          signed: Boolean(r.signed),
          note: String(r.note ?? '').trim().slice(0, 240),
        }))
        .filter((r: { studentName: string }) => r.studentName.length > 0)
    : [];

  return {
    fileName,
    fileType: docType,
    mimeType: canonicalMime,
    summary: String(parsed.summary ?? '').trim() || 'تم تحليل الملف بنجاح.',
    keyPoints: Array.isArray(parsed.keyPoints)
      ? parsed.keyPoints.map((k: unknown) => String(k).trim()).filter(Boolean).slice(0, 15)
      : [],
    detectedMetadata: {
      title: String(parsed.detectedMetadata?.title ?? fileName).trim().slice(0, 200),
      date: String(parsed.detectedMetadata?.date ?? '').trim().slice(0, 32),
      subjectName: String(parsed.detectedMetadata?.subjectName ?? '').trim().slice(0, 160),
      instructorName: String(parsed.detectedMetadata?.instructorName ?? '').trim().slice(0, 160),
      department: String(parsed.detectedMetadata?.department ?? '').trim().slice(0, 160),
    },
    containsAttendanceData: Boolean(parsed.containsAttendanceData && extractedRows.length > 0),
    extractedRows,
    extractedTextPreview:
      String(parsed.extractedTextPreview ?? extractedLocalText).trim().slice(0, 2500),
  };
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export async function processSemanticSearch(body: unknown) {
  const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const queryText = typeof payload.queryText === 'string' ? payload.queryText.trim() : '';
  const queryImageBase64 =
    typeof payload.queryImageBase64 === 'string' ? payload.queryImageBase64.trim() : '';
  const queryImageMimeType =
    typeof payload.queryImageMimeType === 'string' && payload.queryImageMimeType.trim()
      ? payload.queryImageMimeType.trim()
      : 'image/jpeg';

  const candidatesRaw = Array.isArray(payload.candidates) ? payload.candidates.slice(0, 80) : [];

  if (!queryText && queryImageBase64.length < 30) {
    throw Object.assign(new Error('يرجى إدخال نص بحث أو إرفاق صورة للبحث بالتشابه.'), {
      statusCode: 400,
    });
  }

  const candidates = candidatesRaw
    .filter((c: unknown) => c && typeof c === 'object')
    .map((c: Record<string, unknown>) => ({
      id: String(c.id ?? ''),
      kind:
        c.kind === 'student' || c.kind === 'document' || c.kind === 'session'
          ? c.kind
          : 'session',
      title: String(c.title ?? '').trim(),
      subtitle: String(c.subtitle ?? '').trim(),
      contentText: String(c.contentText ?? '').trim().slice(0, 2000),
      date: c.date ? String(c.date) : undefined,
      meta: c.meta && typeof c.meta === 'object' ? c.meta : undefined,
    }))
    .filter((c) => c.id && c.contentText.length > 0);

  if (candidates.length === 0) {
    return { matches: [] };
  }

  const ai = getAiClient();

  try {
    // 1. Embed multimodal query using gemini-embedding-2
    const queryParts: Array<
      { text: string } | { inlineData: { data: string; mimeType: string } }
    > = [];
    if (queryText) {
      queryParts.push({ text: queryText });
    }
    if (queryImageBase64.length >= 30) {
      const cleanImg = queryImageBase64.replace(/^data:[^;]+;base64,/, '');
      queryParts.push({
        inlineData: {
          data: cleanImg,
          mimeType: queryImageMimeType,
        },
      });
    }

    const queryEmbedRes = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: { parts: queryParts },
    });

    const queryVector = queryEmbedRes.embeddings?.[0]?.values ?? [];
    if (queryVector.length === 0) {
      throw new Error('لم يتم توليد متجه البحث الدلالي بنجاح.');
    }

    // 2. Embed candidates in batches of 40
    const candidateVectors: number[][] = [];
    const batchSize = 40;
    for (let i = 0; i < candidates.length; i += batchSize) {
      const slice = candidates.slice(i, i + batchSize);
      const batchRes = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: slice.map((c) => c.contentText),
      });
      const embeddings = batchRes.embeddings ?? [];
      for (let j = 0; j < slice.length; j++) {
        candidateVectors.push(embeddings[j]?.values ?? []);
      }
    }

    // 3. Rank by cosine similarity
    const ranked = candidates
      .map((cand, idx) => {
        const vec = candidateVectors[idx] ?? [];
        const score = cosineSimilarity(queryVector, vec);
        const similarityPercent = Math.max(0, Math.min(100, Math.round(score * 100)));
        return {
          ...cand,
          score: Number(score.toFixed(4)),
          similarityPercent,
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 20);

    return { matches: ranked };
  } catch (err) {
    throw new Error(formatReadableAiError(err));
  }
}

export function buildLiveVoiceSystemInstruction(rawContext: unknown): string {
  const { todayDate, dataSnapshot } = buildAttendanceSnapshot(rawContext);
  const compactSnapshot = {
    todayDate,
    overall: dataSnapshot.overall,
    subjectsSummary: dataSnapshot.subjectsSummary.slice(0, 25),
    studentsSummary: dataSnapshot.studentsSummary.slice(0, 80),
  };

  return `أنت المساعد الصوتي الذكي لنظام "رصد الحضور". تتحدث باللغة العربية الواضحة والمهنية وبنبرة طبيعية ومباشرة ومختصرة تناسب المحادثة الصوتية.
قواعدك:
1. أجب مباشرة وبإيجاز واضح دون إطالة مملة.
2. اعتمد فقط على بيانات الحضور الحقيقية المرفقة أدناه عند الإجابة عن الأسئلة حول الحضور، الغياب، الطلبة، أو نقص المحاضرات. لا تخترع أي أسماء أو أرقام.
3. إذا كانت السجلات فارغة أو لم يُسجل حضور اليوم (${todayDate})، أخبر المتحدث بذلك بلطف ووضوح.

بيانات الحضور المتاحة حالياً:
${JSON.stringify(compactSnapshot)}`;
}
