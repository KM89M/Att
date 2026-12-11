import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'مفتاح Gemini API غير متوفر في إعدادات الخادم (GEMINI_API_KEY).'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const hydrogenQuotaCooldownByKey = new Map<string, number>();

function getApiKeyFingerprint(): string {
  const key = process.env.GEMINI_API_KEY ?? '';
  return `${key.length}:${key.slice(-6)}`;
}

function parseRetryDelayMs(rawMsg: string): number {
  const secMatch = rawMsg.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (secMatch) {
    const ms = Number(secMatch[1]) * 1000;
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

function isDailyQuota429(rawMsg: string): boolean {
  const lower = rawMsg.toLowerCase();
  if (!lower.includes('429') && !lower.includes('resource_exhausted')) return false;
  if (
    lower.includes('perday') ||
    lower.includes('per day') ||
    lower.includes('free_tier_requests') ||
    parseRetryDelayMs(rawMsg) > 60_000
  ) {
    return true;
  }
  return true;
}

export function isTransientOrOverloadedError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('429') ||
    msg.includes('unavailable') ||
    msg.includes('resource_exhausted') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

export function formatReadableAiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied')) {
    return 'مفتاح Gemini API غير صالح أو لا يملك صلاحية الوصول. يرجى التحقق من Settings > Secrets.';
  }
  if (
    lower.includes('503') ||
    lower.includes('502') ||
    lower.includes('504') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('timeout')
  ) {
    return 'خادم الذكاء الاصطناعي يواجه ضغطاً مؤقتاً حالياً. تمت تجربة النموذج الاحتياطي أيضاً — يمكنك إعادة المحاولة بعد لحظات أو استخدام OCR المحلي مؤقتاً.';
  }
  if (lower.includes('429') || lower.includes('resource_exhausted')) {
    return 'تم تجاوز الحد المجاني المؤقت لطلبات الذكاء الاصطناعي. يمكنك الانتظار قليلاً أو استخدام محرك OCR المحلي.';
  }
  return raw;
}

export function createAiHttpError(err: unknown): Error & { statusCode?: number } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  const formatted = formatReadableAiError(err);
  let statusCode = 500;
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied')) {
    statusCode = 401;
  } else if (lower.includes('429') || lower.includes('resource_exhausted')) {
    statusCode = 429;
  } else if (
    lower.includes('503') ||
    lower.includes('502') ||
    lower.includes('504') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('timeout')
  ) {
    statusCode = 503;
  }
  return Object.assign(new Error(formatted), { statusCode });
}

function safeParseJsonObject(rawText: string): Record<string, unknown> {
  let cleaned = rawText.trim();
  const fenced = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced && fenced[1]) {
    cleaned = fenced[1].trim();
  }
  return JSON.parse(cleaned || '{}') as Record<string, unknown>;
}

async function callLiteWithBackoff(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    config: Record<string, unknown>;
  }
) {
  const retryDelaysMs = [1000, 2200, 4200];
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      return await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: params.contents as never,
        config: params.config as never,
      });
    } catch (err) {
      lastErr = err;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const isDailyCap =
        (rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED')) &&
        parseRetryDelayMs(rawMsg) > 60_000;

      if (isDailyCap || !isTransientOrOverloadedError(err) || attempt === retryDelaysMs.length) {
        throw createAiHttpError(err);
      }

      const jitter = Math.floor(Math.random() * 350);
      const waitMs = retryDelaysMs[attempt] + jitter;
      console.debug(
        `gemini-3.5-flash-lite transient status, retrying in ${waitMs}ms...`
      );
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  throw createAiHttpError(lastErr);
}

async function tryPrimaryHydrogen(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    config: Record<string, unknown>;
  }
): Promise<{
  response: Awaited<ReturnType<typeof ai.models.generateContent>> | null;
  fallbackReason: 'quota_exceeded' | 'overloaded' | null;
}> {
  const keySig = getApiKeyFingerprint();
  const cooldownUntil = hydrogenQuotaCooldownByKey.get(keySig) ?? 0;
  if (Date.now() < cooldownUntil) {
    return { response: null, fallbackReason: 'quota_exceeded' };
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: params.contents as never,
        config: params.config as never,
      });
      return { response, fallbackReason: null };
    } catch (primaryErr) {
      const rawMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
      const isQuota429 = rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED');
      if (isQuota429) {
        if (isDailyQuota429(rawMsg)) {
          const delayMs = parseRetryDelayMs(rawMsg);
          const cacheMs = delayMs > 0 ? Math.min(delayMs, 15 * 60 * 1000) : 10 * 60 * 1000;
          hydrogenQuotaCooldownByKey.set(keySig, Date.now() + cacheMs);
        }
        console.warn('gemini-4-hydrogen quota exhausted (429), switching to gemini-3.5-flash-lite...');
        return { response: null, fallbackReason: 'quota_exceeded' };
      }
      if (!isTransientOrOverloadedError(primaryErr)) {
        throw createAiHttpError(primaryErr);
      }
      if (attempt === 1) {
        console.warn('gemini-4-hydrogen transient 503, retrying once...');
        await new Promise((r) => setTimeout(r, 850));
      } else {
        console.warn('gemini-4-hydrogen still overloaded, falling back to gemini-3.5-flash-lite...');
        return { response: null, fallbackReason: 'overloaded' };
      }
    }
  }

  return { response: null, fallbackReason: 'overloaded' };
}

export async function generateWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction: string;
    responseMimeType?: string;
    responseSchema?: unknown;
    thinkingLevel?: ThinkingLevel;
  }
) {
  const buildConfig = () => {
    const cfg: Record<string, unknown> = {
      systemInstruction: params.systemInstruction,
      thinkingConfig: {
        thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
      },
    };
    if (params.responseMimeType) {
      cfg.responseMimeType = params.responseMimeType;
    }
    if (params.responseSchema) {
      cfg.responseSchema = params.responseSchema;
    }
    return cfg;
  };

  const primary = await tryPrimaryHydrogen(ai, {
    contents: params.contents,
    config: buildConfig(),
  });
  if (primary.response) {
    return {
      response: primary.response,
      modelUsed: 'gemini-4-hydrogen' as const,
      fallbackReason: null,
    };
  }

  await new Promise((r) => setTimeout(r, 200));
  const liteResponse = await callLiteWithBackoff(ai, {
    contents: params.contents,
    config: buildConfig(),
  });
  return {
    response: liteResponse,
    modelUsed: 'gemini-3.5-flash-lite' as const,
    fallbackReason: primary.fallbackReason,
  };
}


const ATTENDANCE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isValidAttendanceSheet: {
      type: Type.BOOLEAN,
      description: 'Whether the input appears to contain an attendance list or table.',
    },
    date: {
      type: Type.STRING,
      description: 'Extracted date in YYYY-MM-DD format.',
    },
    subjectName: {
      type: Type.STRING,
      description: 'Course or subject name.',
    },
    instructorName: {
      type: Type.STRING,
      description: 'Instructor or professor name.',
    },
    department: {
      type: Type.STRING,
      description: 'Department, stage, or class section if visible, otherwise empty string.',
    },
    notes: {
      type: Type.STRING,
      description: 'Additional observations or sheet notes in Arabic.',
    },
    students: {
      type: Type.ARRAY,
      description:
        'ONLY non-empty rows that actually contain a written/printed student name. Ignore blank numbered rows.',
      items: {
        type: Type.OBJECT,
        properties: {
          rowNumber: {
            type: Type.INTEGER,
            description: 'Row index shown in the sheet (e.g., 1..12).',
          },
          studentName: {
            type: Type.STRING,
            description: 'Exact full name of the student read directly from the image.',
          },
          signatureNote: {
            type: Type.STRING,
            description:
              'Visual observation of the signature cell BEFORE deciding signed: e.g. "توقيع خطي أزرق واضح", "علامة صح", "خانة فارغة تماماً", "مكتوب غائب".',
          },
          signed: {
            type: Type.BOOLEAN,
            description:
              'True ONLY if the signature/attendance cell shows an actual signature, checkmark, or حاضر. False if blank, dash, or absent.',
          },
          confidence: {
            type: Type.STRING,
            description: 'Confidence level: high, medium, or low.',
          },
        },
        required: ['rowNumber', 'studentName', 'signatureNote', 'signed', 'confidence'],
      },
    },
  },
  required: [
    'isValidAttendanceSheet',
    'date',
    'subjectName',
    'instructorName',
    'department',
    'notes',
    'students',
  ],
};

export async function processAttendanceScan(body: unknown) {
  const payload = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const imageBase64 = payload.imageBase64;
  const mimeType = payload.mimeType;
  const ocrText = payload.ocrText;

  const hasImage = typeof imageBase64 === 'string' && imageBase64.trim().length >= 50;
  const hasOcrText = typeof ocrText === 'string' && ocrText.trim().length >= 5;

  if (!hasImage && !hasOcrText) {
    throw Object.assign(new Error('يرجى إرسال صورة صالحة أو نص OCR لورقة الحضور.'), {
      statusCode: 400,
    });
  }

  const ai = getAiClient();
  const today = getTodayIsoDate();

  let contents:
    | string
    | { parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> };

  if (hasOcrText && !hasImage) {
    contents = `أنت نظام ذكاء اصطناعي متخصص في تنظيم وتنظيف مخرجات قارئ النصوص (OCR) لأوراق الحضور والغياب الدراسية باللغتين العربية والإنجليزية.
فيما يلي نص خام مستخرج بواسطة OCR من ورقة حضور (قد يحتوي أخطاء إملائية بسيطة أو رموزاً متفرقة). قم بتحليله واستخراج البيانات المنظمة بدقة:
1. التاريخ (date): بصيغة YYYY-MM-DD (الافتراضي اليوم ${today} إن لم يظهر).
2. اسم المادة (subjectName) واسم التدريسي (instructorName) والقسم/المرحلة (department).
3. قائمة الطلبة (students): صحّح الأخطاء الواضحة في قراءة OCR لأسماء الطلبة، وحدد signed=false إذا وجدت إشارة غياب (غائب، غ، X، absent) و signed=true للحضور أو التوقيع، مع ذكر ملاحظة واضحة.

النص المستخرج عبر OCR:
"""
${String(ocrText).slice(0, 15000)}
"""`;
  } else {
    const normalizedMime =
      typeof mimeType === 'string' && ALLOWED_MIME_TYPES.has(mimeType.toLowerCase())
        ? mimeType.toLowerCase() === 'image/jpg'
          ? 'image/jpeg'
          : mimeType.toLowerCase()
        : 'image/jpeg';

    const cleanBase64 = String(imageBase64).replace(
      /^data:image\/[a-zA-Z0-9+.-]+;base64,/,
      ''
    );

    const promptText = `أنت خبير ذكاء اصطناعي متخصص في تحليل وقراءة أوراق الحضور والغياب باللغة العربية بدقة فائقة.
قم بتحليل الصورة المرفقة واستخراج البيانات وفق القواعد الصارمة التالية:
1. التاريخ (date): بصيغة YYYY-MM-DD (مثال: ${today}).
2. اسم المادة (subjectName) واسم التدريسي (instructorName) والقسم أو المرحلة (department): استخرجها بدقة من الترويسة العليا **فقط**، ولا تضع أبداً أسماء المواد أو أسماء التدريسيين داخل قائمة أسماء الطلبة!
3. قائمة الطلبة (students):
   - **افصل تماماً** بين ترويسة الورقة (أسماء المواد والأساتذة) وبين صفوف الطلبة في الجدول.
   - استخرج أسماء الطلبة **بدون أي أحرف زائدة** أو أرقام مسلسلات بادئة أو رموز مشوهة. يجب أن يكون اسم الطالب نظيفاً تماماً (اسماً ثلاثياً أو رباعياً عربياً صافياً).
   - **تجاهل تماماً أي صف فارغ** أو صف يحتوي على اسم المادة أو اسم التدريسي.
   - لكل طالب، حدد **signed** بدقة متناهية: تكون **false** عند الغياب (غياب، غائب، غ، X، -) وتكون **true** عند الحضور أو التوقيع. وضّح ذلك في **signatureNote**.
4. ملاحظات عامة (notes): أي تفاصيل أو ملاحظات إضافية في ذيل الورقة.`;

    contents = {
      parts: [
        {
          inlineData: {
            mimeType: normalizedMime,
            data: cleanBase64,
          },
        },
        {
          text: promptText,
        },
      ],
    };
  }

  const systemInstruction =
    'You are an ultra-accurate document-understanding assistant for Arabic/English academic attendance sheets. Return only valid JSON matching the schema. CRITICAL RULES: (1) NEVER invent or hallucinate names for blank rows—if a 18-row sheet only has 12 filled names, output ONLY those 12 rows. (2) Inspect each student signature cell independently—do not mark blank cells as signed. (3) Read Arabic letters carefully without inventing unrelated names.';

  let response: Awaited<ReturnType<typeof ai.models.generateContent>>;
  let modelUsed: 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite' = 'gemini-4-hydrogen';
  let fallbackReason: 'quota_exceeded' | 'overloaded' | null = null;

  if (!hasImage) {
    const res = await generateWithFallback(ai, {
      contents,
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: ATTENDANCE_RESPONSE_SCHEMA,
      thinkingLevel: ThinkingLevel.MEDIUM,
    });
    response = res.response;
    modelUsed = res.modelUsed;
    fallbackReason = res.fallbackReason;
  } else {
    const primary = await tryPrimaryHydrogen(ai, {
      contents,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: ATTENDANCE_RESPONSE_SCHEMA,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
      },
    });

    if (primary.response) {
      response = primary.response;
      modelUsed = 'gemini-4-hydrogen';
      fallbackReason = null;
    } else {
      modelUsed = 'gemini-3.5-flash-lite';
      fallbackReason = primary.fallbackReason;

      const normalizedMime =
        typeof mimeType === 'string' && ALLOWED_MIME_TYPES.has(mimeType.toLowerCase())
          ? mimeType.toLowerCase() === 'image/jpg'
            ? 'image/jpeg'
            : mimeType.toLowerCase()
          : 'image/jpeg';
      const cleanBase64 = String(imageBase64).replace(
        /^data:image\/[a-zA-Z0-9+.-]+;base64,/,
        ''
      );

      // Two-Pass Vision on lite with exponential backoff so transient 503s recover cleanly without redundant calls
      await new Promise((r) => setTimeout(r, 200));
      const pass1 = await callLiteWithBackoff(ai, {
        contents: {
          parts: [
            { inlineData: { mimeType: normalizedMime, data: cleanBase64 } },
            {
              text: `انظر بدقة متناهية إلى صورة ورقة الحضور هذه واكتب قراءة حرفية لما هو ظاهر فقط دون أي تخمين:
- التاريخ كما هو مكتوب في الأعلى
- اسم المادة واسم التدريسي والقسم
- قائمة كل صف يحتوي على اسم طالب مكتوب أو مطبوع فعلاً (تجاهل الصفوف الفارغة تماماً حتى لو كانت مرقمة!). اكتب لكل صف:
  [رقم الصف] | [الاسم الحرفي الظاهر] | [هل يوجد توقيع/صح أم خانة فارغة/غائب؟]`,
            },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        },
      });

      const literalTranscription = (pass1.text ?? '').trim();
      if (literalTranscription.length > 20) {
        response = await callLiteWithBackoff(ai, {
          contents: {
            parts: [
              { inlineData: { mimeType: normalizedMime, data: cleanBase64 } },
              {
                text: `حول القراءة الحرفية التالية لورقة الحضور إلى JSON مطابق للمخطط المطلوب مع التحقق من الصورة. تاريخ اليوم الافتراضي إن لم يُذكر هو ${today}. لا تضف أي أسماء غير موجودة في القراءة الحرفية والصورة:\n\n${literalTranscription}`,
              },
            ],
          },
          config: {
            systemInstruction:
              'Convert the literal attendance sheet reading into exact JSON matching the schema. Never invent rows or names beyond what appears in the image and transcription.',
            responseMimeType: 'application/json',
            responseSchema: ATTENDANCE_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
      } else {
        response = await callLiteWithBackoff(ai, {
          contents,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: ATTENDANCE_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          },
        });
      }
    }
  }

  const rawText = (response.text ?? '{}').trim();
  const parsed = safeParseJsonObject(rawText);

  const normalizedDate =
    typeof parsed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date.trim())
      ? parsed.date.trim()
      : today;

  const instructorOrSubjectKeywords = /تدريسي|مادة|محاضر|أستاذ|الدكتور|الدستور|برنامج|قسم|كلية|جامعة|الستوديو|التدريبي|المقرر|اسم\s*المادة|اسم\s*التدريسي/i;

  const sanitizeStudentName = (rawName: string, subName: string, instName: string): string => {
    let name = rawName
      .replace(/^\d+[\s.\-)|،/\\:]+/, '') // remove leading serial numbers
      .replace(/[\u0640\u064B-\u065F\u0670]/g, '') // remove diacritics
      .trim();

    // If name contains instructor name, subject name, or keywords, scrub them
    if (
      instructorOrSubjectKeywords.test(name) ||
      (subName && name.toLowerCase().includes(subName.toLowerCase())) ||
      (instName && name.toLowerCase().includes(instName.toLowerCase()))
    ) {
      return '';
    }

    // Clean extra punctuation / trailing symbols
    name = name
      .replace(/^[~!@#$%^&*()_+=|\\/<>{}\[\]«»؛،,.\-:;"'0-9\s]+/, '')
      .replace(/[~!@#$%^&*()_+=|\\/<>{}\[\]«»؛،,.\-:;"'0-9\s]+$/, '')
      .replace(/\s+/g, ' ');

    // Retain only Arabic tokens
    const tokens = name.split(' ').filter((t) => /[\u0600-\u06FF]/.test(t) && t.length >= 2);
    if (tokens.length < 2) return ''; // Student name must be at least 2 Arabic words (e.g. first + father/family)

    return tokens.join(' ').slice(0, 160);
  };

  const students = Array.isArray(parsed.students)
    ? parsed.students
        .filter((s: unknown) => s && typeof s === 'object')
        .map((s: Record<string, unknown>) => {
          const rawName = String(s.studentName ?? '');
          const cleanedName = sanitizeStudentName(
            rawName,
            String(parsed.subjectName ?? ''),
            String(parsed.instructorName ?? '')
          );
          return {
            studentName: cleanedName,
            signed: Boolean(s.signed),
            signatureNote: String(s.signatureNote ?? '').trim().slice(0, 300),
            confidence:
              s.confidence === 'high' || s.confidence === 'medium' || s.confidence === 'low'
                ? s.confidence
                : 'medium',
          };
        })
        .filter(
          (s: { studentName: string }) =>
            s.studentName.length >= 4 &&
            !/^(?:اسم\s*الطالب|التوقيع|ملاحظات|فارغ|لا\s*يوجد|—|-+)$/i.test(
              s.studentName
            )
        )
    : [];

  return {
    isValidAttendanceSheet: Boolean(parsed.isValidAttendanceSheet ?? students.length > 0),
    date: normalizedDate,
    subjectName:
      String(parsed.subjectName ?? 'مادة غير محددة').trim().slice(0, 160) || 'مادة غير محددة',
    instructorName:
      String(parsed.instructorName ?? 'تدريسي غير محدد').trim().slice(0, 160) ||
      'تدريسي غير محدد',
    department: String(parsed.department ?? '').trim().slice(0, 160),
    notes: String(parsed.notes ?? '').trim().slice(0, 1000),
    students,
    modelUsed,
    fallbackReason,
  };
}

export function buildAttendanceSnapshot(rawContext: unknown) {
  const context = (
    rawContext && typeof rawContext === 'object' ? rawContext : {}
  ) as Record<string, unknown>;

  const todayDate =
    typeof context.todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(context.todayDate)
      ? context.todayDate
      : getTodayIsoDate();

  const rawSessions = Array.isArray(context.sessions) ? context.sessions.slice(0, 200) : [];
  const rawRecords = Array.isArray(context.records) ? context.records.slice(0, 1500) : [];

  const todaySessions = rawSessions.filter((s: Record<string, unknown>) => s.date === todayDate);
  const todayPresent = todaySessions.reduce(
    (sum: number, s: Record<string, unknown>) => sum + Number(s.presentCount ?? 0),
    0
  );
  const todayAbsent = todaySessions.reduce(
    (sum: number, s: Record<string, unknown>) => sum + Number(s.absentCount ?? 0),
    0
  );
  const todayAbsentStudents = rawRecords
    .filter((r: Record<string, unknown>) => r.date === todayDate && !r.signed)
    .map((r: Record<string, unknown>) => ({
      studentName: r.studentName,
      subjectName: r.subjectName,
      instructorName: r.instructorName,
      note: r.signatureNote,
    }));

  const subjectMap = new Map<
    string,
    {
      subjectName: string;
      sessionsCount: number;
      totalPresent: number;
      totalAbsent: number;
      dates: string[];
      instructors: string[];
    }
  >();

  for (const s of rawSessions) {
    const sub = String(s.subjectName ?? 'غير محدد');
    const cur = subjectMap.get(sub) ?? {
      subjectName: sub,
      sessionsCount: 0,
      totalPresent: 0,
      totalAbsent: 0,
      dates: [],
      instructors: [],
    };
    cur.sessionsCount += 1;
    cur.totalPresent += Number(s.presentCount ?? 0);
    cur.totalAbsent += Number(s.absentCount ?? 0);
    if (s.date && !cur.dates.includes(String(s.date))) cur.dates.push(String(s.date));
    if (s.instructorName && !cur.instructors.includes(String(s.instructorName))) {
      cur.instructors.push(String(s.instructorName));
    }
    subjectMap.set(sub, cur);
  }

  const studentMap = new Map<
    string,
    {
      studentName: string;
      subjectName: string;
      totalSessions: number;
      present: number;
      absent: number;
      absentDates: string[];
    }
  >();

  for (const r of rawRecords) {
    const key = `${String(r.studentName ?? '')}__${String(r.subjectName ?? '')}`;
    const cur = studentMap.get(key) ?? {
      studentName: String(r.studentName ?? ''),
      subjectName: String(r.subjectName ?? ''),
      totalSessions: 0,
      present: 0,
      absent: 0,
      absentDates: [],
    };
    cur.totalSessions += 1;
    if (r.signed) {
      cur.present += 1;
    } else {
      cur.absent += 1;
      if (r.date) cur.absentDates.push(String(r.date));
    }
    studentMap.set(key, cur);
  }

  const dataSnapshot = {
    todayDate,
    overall: {
      totalSessionsSaved: rawSessions.length,
      totalStudentRecordsSaved: rawRecords.length,
      todaySessionsCount: todaySessions.length,
      todayPresentCount: todayPresent,
      todayAbsentCount: todayAbsent,
      todayAbsentStudents,
    },
    subjectsSummary: Array.from(subjectMap.values()),
    studentsSummary: Array.from(studentMap.values()),
    sessions: rawSessions.map((s: Record<string, unknown>) => ({
      date: s.date,
      subjectName: s.subjectName,
      instructorName: s.instructorName,
      department: s.department,
      totalStudents: s.totalStudents,
      presentCount: s.presentCount,
      absentCount: s.absentCount,
      notes: s.notes,
    })),
  };

  return { todayDate, dataSnapshot };
}

export async function processAttendanceAssistant(body: unknown) {
  const payload = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const cleanQuestion = typeof payload.question === 'string' ? payload.question.trim() : '';
  if (!cleanQuestion) {
    throw Object.assign(new Error('يرجى كتابة سؤالك أولاً.'), { statusCode: 400 });
  }

  const { todayDate, dataSnapshot } = buildAttendanceSnapshot(payload.context);

  const ai = getAiClient();

  const systemInstruction = `أنت المساعد الذكي لنظام "رصد الحضور". مهمتك الإجابة عن أسئلة المستخدم (التدريسي أو المشرف) حول بيانات الحضور والغياب بدقة ووضوح باللغة العربية.
قواعد صارمة:
1. اعتمد حصراً على البيانات الفعلية المرفقة في سياق الجلسات والسجلات. لا تخترع أي أرقام أو أسماء غير موجودة.
2. إذا سُئلت عن "نقص المحاضرات"، يمكنك تحليل عدد المحاضرات المسجلة لكل مادة في subjectsSummary مقارنةً بباقي المواد أو مقارنةً بحضور الطلبة (كم محاضرة فاتت طالباً معيناً أو مادةً معينة)، مع توضيح أن الإحصاء مبني على الجلسات المحفوظة في النظام.
3. إذا لم توجد سجلات لليوم (${todayDate}) أو لم توجد بيانات بعد، اذكر ذلك بوضوح واعرض أقرب بيانات متوفرة إن وجدت.
4. اجعل الإجابة مرتبة ومختصرة وواضحة باستخدام نقاط بسيطة وأرقام دقيقة.`;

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
        .slice(-10)
    : [];

  const contents = [
    {
      role: 'user' as const,
      parts: [
        {
          text: `هذه بيانات الحضور الحالية المخزنة في النظام (JSON):\n${JSON.stringify(
            dataSnapshot
          )}`,
        },
      ],
    },
    {
      role: 'model' as const,
      parts: [
        {
          text: 'تم استلام بيانات الحضور والسجلات. أنا جاهز للإجابة عن أسئلتك بدقة.',
        },
      ],
    },
    ...validHistory.map((m) => ({
      role: m.role,
      parts: [{ text: m.text }],
    })),
    {
      role: 'user' as const,
      parts: [{ text: cleanQuestion }],
    },
  ];

  const { response } = await generateWithFallback(ai, {
    contents,
    systemInstruction,
  });

  const answer =
    (response.text ?? '').trim() ||
    'لم أتمكن من صياغة إجابة في الوقت الحالي، يرجى المحاولة مرة أخرى.';

  return { answer };
}
