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

export function isTransientOrOverloadedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('timeout')
  );
}

export function formatReadableAiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED')) {
    return 'مفتاح Gemini API غير صالح أو لا يملك صلاحية الوصول. يرجى التحقق من Settings > Secrets.';
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return 'خادم الذكاء الاصطناعي يواجه ضغطاً مؤقتاً حالياً. تم تجربه النموذج الاحتياطي أيضاً — يرجى المحاولة مجدداً بعد لحظات.';
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return 'تم تجاوز الحد المجاني المؤقت لطلبات الذكاء الاصطناعي. يمكنك الانتظار قليلاً أو استخدام محرك OCR المحلي.';
  }
  return raw;
}

export async function generateWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction: string;
    responseMimeType?: string;
    responseSchema?: unknown;
  }
) {
  const buildConfig = (useHydrogen: boolean) => {
    const cfg: Record<string, unknown> = {
      systemInstruction: params.systemInstruction,
    };
    if (params.responseMimeType) {
      cfg.responseMimeType = params.responseMimeType;
    }
    if (params.responseSchema) {
      cfg.responseSchema = params.responseSchema;
    }
    if (useHydrogen) {
      cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }
    return cfg;
  };

  // Primary free-tier model: gemini-4-hydrogen (fast LOW thinking)
  try {
    return await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: params.contents as never,
      config: buildConfig(true) as never,
    });
  } catch (primaryErr) {
    if (!isTransientOrOverloadedError(primaryErr)) {
      throw new Error(formatReadableAiError(primaryErr));
    }
    console.warn('gemini-4-hydrogen unavailable, falling back to gemini-3.5-flash-lite...');
  }

  // Fallback free-tier model: gemini-3.5-flash-lite
  await new Promise((r) => setTimeout(r, 400));
  try {
    return await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: params.contents as never,
      config: buildConfig(false) as never,
    });
  } catch (fallbackErr) {
    if (isTransientOrOverloadedError(fallbackErr)) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        return await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: params.contents as never,
          config: buildConfig(false) as never,
        });
      } catch (retryErr) {
        throw new Error(formatReadableAiError(retryErr));
      }
    }
    throw new Error(formatReadableAiError(fallbackErr));
  }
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
      description: 'List of extracted student rows in order.',
      items: {
        type: Type.OBJECT,
        properties: {
          studentName: {
            type: Type.STRING,
            description: 'Full name of the student.',
          },
          signed: {
            type: Type.BOOLEAN,
            description:
              'True if the student signed or is marked present, false if blank or marked absent.',
          },
          signatureNote: {
            type: Type.STRING,
            description: 'Short Arabic description of the signature mark or blank field.',
          },
          confidence: {
            type: Type.STRING,
            description: 'Confidence level: high, medium, or low.',
          },
        },
        required: ['studentName', 'signed', 'signatureNote', 'confidence'],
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

    const promptText = `أنت نظام ذكاء اصطناعي متخصص في قراءة واستخراج بيانات أوراق الحضور والغياب الدراسية (المكتوبة بخط اليد أو المطبوعة) باللغتين العربية والإنجليزية بدقة عالية.
قم بتحليل الصورة المرفقة واستخراج كافة التفاصيل التالية:
1. التاريخ (date): بصيغة YYYY-MM-DD (مثال: ${today}). إذا كان التاريخ مكتوباً بصيغة عربية أو أرقام هندية (مثل ١١/١٢/٢٠٢٦) فقم بتحويله إلى YYYY-MM-DD. إذا لم يظهر تاريخ واضح في الورقة، استخدم تاريخ اليوم ${today} وأشر إلى ذلك في الملاحظات.
2. اسم المادة (subjectName): اسم المادة الدراسية أو المقرر كما ورد في الورقة. إذا لم يذكر اكتب "مادة غير محددة".
3. اسم التدريسي (instructorName): اسم الأستاذ / التدريسي / المحاضر كما ورد في الورقة. إذا لم يذكر اكتب "تدريسي غير محدد".
4. القسم أو المرحلة (department): اسم القسم أو الصف أو الشعبة إن وجد، وإلا نص فارغ "".
5. قائمة الطلبة (students): اقرأ كل صف/سطر في جدول الحضور بترتيبه:
   - studentName: اسم الطالب الكامل باللغة العربية (أو الإنجليزية كما هو مكتوب في الورقة) بدقة دون أي رموز مشوهة.
   - signed: true إذا وجد توقيع خطي، أو علامة صح (✓)، أو كلمة "حاضر" في خانة التوقيع/الحضور؛ و false إذا كانت الخانة فارغة تماماً، أو فيها شرطة (-)، أو كلمة "غائب" / "غ" / علامة X.
   - signatureNote: وصف مختصر باللغة العربية لحالة التوقيع (مثلاً: "توقيع واضح"، "خانة فارغة"، "علامة صح"، "توقيع غير واضح").
   - confidence: "high" أو "medium" أو "low" حسب وضوح الخط والتوقيع.
6. ملاحظات عامة (notes): أي تفاصيل إضافية مهمة من الورقة (رقم القاعة، الوقت، ملاحظات).${
      hasOcrText
        ? `\n\nنص OCR المساعد (للاستئناس فقط، اعتمد على الصورة الأصلية عند التعارض):\n${String(
            ocrText
          ).slice(0, 4000)}`
        : ''
    }`;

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

  const response = await generateWithFallback(ai, {
    contents,
    systemInstruction:
      'You are an expert OCR and document-understanding assistant for academic attendance sheets in Arabic and English. Return only valid JSON matching the requested schema. Read Arabic names accurately from the image and never output garbled Latin characters for Arabic text.',
    responseMimeType: 'application/json',
    responseSchema: ATTENDANCE_RESPONSE_SCHEMA,
  });

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText);

  const normalizedDate =
    typeof parsed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date.trim())
      ? parsed.date.trim()
      : today;

  const students = Array.isArray(parsed.students)
    ? parsed.students
        .filter((s: unknown) => s && typeof s === 'object')
        .map((s: Record<string, unknown>) => ({
          studentName: String(s.studentName ?? '').trim().slice(0, 160),
          signed: Boolean(s.signed),
          signatureNote: String(s.signatureNote ?? '').trim().slice(0, 300),
          confidence:
            s.confidence === 'high' || s.confidence === 'medium' || s.confidence === 'low'
              ? s.confidence
              : 'medium',
        }))
        .filter((s: { studentName: string }) => s.studentName.length > 0)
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

  const response = await generateWithFallback(ai, {
    contents,
    systemInstruction,
  });

  const answer =
    (response.text ?? '').trim() ||
    'لم أتمكن من صياغة إجابة في الوقت الحالي، يرجى المحاولة مرة أخرى.';

  return { answer };
}
