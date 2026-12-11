import { createWorker, PSM } from 'tesseract.js';
import type {
  AttendanceSourceType,
  ScannedAttendanceDraft,
  ScannedStudentRow,
} from '../types';

export type OcrLanguageMode = 'ara' | 'ara+eng';

function normalizeArabicDigits(input: string): string {
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  return input.replace(/[٠-٩]/g, (d) => String(arabicDigits.indexOf(d)));
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Local adaptive thresholding using an integral image (Bradley-Roth algorithm)
 * so shadows and uneven phone lighting do NOT turn half the page black.
 * Also upscales small images and suppresses long horizontal/vertical table borders.
 */
async function preprocessImageForOcr(imageDataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const targetMinWidth = 2000;
      const scale =
        img.width < targetMinWidth ? Math.min(2.5, targetMinWidth / img.width) : 1;
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(imageDataUrl);
        return;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);

      const imgData = ctx.getImageData(0, 0, w, h);
      const data = imgData.data;
      const totalPixels = w * h;
      const gray = new Uint8Array(totalPixels);

      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        gray[p] = Math.round(
          0.35 * data[i] + 0.55 * data[i + 1] + 0.1 * data[i + 2]
        );
      }

      // Compute 2D integral image for fast local window mean
      const integral = new Float64Array(totalPixels);
      for (let y = 0; y < h; y++) {
        let rowSum = 0;
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          rowSum += gray[rowOff + x];
          integral[rowOff + x] =
            (y > 0 ? integral[(y - 1) * w + x] : 0) + rowSum;
        }
      }

      // Bradley-Roth adaptive threshold: window ~ w/24, sensitivity t = 0.12
      const halfWin = Math.max(12, Math.floor(w / 32));
      const binary = new Uint8Array(totalPixels); // 1 = ink, 0 = paper

      for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - halfWin);
        const y2 = Math.min(h - 1, y + halfWin);
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          const x1 = Math.max(0, x - halfWin);
          const x2 = Math.min(w - 1, x + halfWin);
          const count = (x2 - x1 + 1) * (y2 - y1 + 1);
          const sum =
            integral[y2 * w + x2] -
            (y1 > 0 ? integral[(y1 - 1) * w + x2] : 0) -
            (x1 > 0 ? integral[y2 * w + (x1 - 1)] : 0) +
            (y1 > 0 && x1 > 0 ? integral[(y1 - 1) * w + (x1 - 1)] : 0);

          const localMean = sum / count;
          binary[rowOff + x] = gray[rowOff + x] < localMean * 0.88 ? 1 : 0;
        }
      }

      // Suppress long horizontal table lines (> 35% width)
      const horizLimit = Math.floor(w * 0.35);
      for (let y = 0; y < h; y++) {
        let run = 0;
        const rowOff = y * w;
        for (let x = 0; x <= w; x++) {
          const isInk = x < w && binary[rowOff + x] === 1;
          if (isInk) {
            run++;
          } else {
            if (run >= horizLimit) {
              for (let k = x - run; k < x; k++) binary[rowOff + k] = 0;
            }
            run = 0;
          }
        }
      }

      // Suppress long vertical table lines (> 22% height)
      const vertLimit = Math.floor(h * 0.22);
      for (let x = 0; x < w; x++) {
        let run = 0;
        for (let y = 0; y <= h; y++) {
          const isInk = y < h && binary[y * w + x] === 1;
          if (isInk) {
            run++;
          } else {
            if (run >= vertLimit) {
              for (let k = y - run; k < y; k++) binary[k * w + x] = 0;
            }
            run = 0;
          }
        }
      }

      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const val = binary[p] === 1 ? 0 : 255;
        data[i] = val;
        data[i + 1] = val;
        data[i + 2] = val;
        data[i + 3] = 255;
      }

      ctx.putImageData(imgData, 0, 0);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('تعذر تجهيز الصورة لمحرك OCR.'));
    img.src = imageDataUrl;
  });
}

function extractIsoDate(text: string): string {
  const norm = normalizeArabicDigits(text);
  const isoMatch = norm.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const dmyMatch = norm.match(/(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return getTodayIso();
}

function extractFieldAfterLabel(lines: string[], labels: RegExp[]): string {
  for (const line of lines) {
    for (const label of labels) {
      const match = line.match(label);
      if (match && match[1]) {
        const cleaned = match[1]
          .replace(/^[\s:：\-|]+/, '')
          .replace(/(التاريخ|المرحلة|الشعبة|القسم).*$/, '')
          .trim();
        if (cleaned.length > 1) return cleaned.slice(0, 160);
      }
    }
  }
  return '';
}

const HEADER_IGNORE_PATTERNS = [
  /استمارة|تسجيل حضور|سجل الحضور|الغياب|الطلبة اليومي|كلية|جامعة|تكنولوجيا المعلومات|قسم هندسة|المرحلة|التاريخ|المادة|التدريسي|الأستاذ|الاستاذ|التوقيع|ملاحظات|اسم الطالب|توقيع أستاذ/i,
  /^[\d\s\-_/|.:؛،]+$/,
];

export function parseAttendanceTextLocally(
  rawText: string,
  sourceType: AttendanceSourceType
): ScannedAttendanceDraft {
  const normText = normalizeArabicDigits(rawText);
  const lines = normText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 1);

  const date = extractIsoDate(normText);

  const subjectName =
    extractFieldAfterLabel(lines, [
      /(?:اسم\s*)?المادة\s*[:：\-]?\s*(.+)/i,
      /(?:subject|course)\s*[:：\-]?\s*(.+)/i,
    ]) || 'مادة غير محددة';

  const instructorName =
    extractFieldAfterLabel(lines, [
      /(?:اسم\s*)?(?:التدريسي|الأستاذ|الاستاذ|المحاضر|أستاذ المادة)\s*[:：\-]?\s*(.+)/i,
      /(?:instructor|professor|lecturer|teacher)\s*[:：\-]?\s*(.+)/i,
    ]) || 'تدريسي غير محدد';

  const department = extractFieldAfterLabel(lines, [
    /(?:القسم|المرحلة|الشعبة)\s*[:：\-]?\s*(.+)/i,
    /(?:department|stage|class)\s*[:：\-]?\s*(.+)/i,
  ]);

  const students: ScannedStudentRow[] = [];
  const seenNames = new Set<string>();

  lines.forEach((line, idx) => {
    if (HEADER_IGNORE_PATTERNS.some((rx) => rx.test(line))) {
      return;
    }

    const isMarkedAbsent = /(?:غائب|غياب|\babsent\b|\bغ\b|×|\bX\b)/i.test(line);
    const isMarkedPresent = /(?:حاضر|موجود|موقّ?ع|\bpresent\b|✓|✔)/i.test(line);

    const cleaned = line
      .replace(/^\d+[\s.\-)|،]+/, '')
      .replace(
        /(?:غائب|غياب|حاضر|موجود|متأخرة?|متأخر|\d+\s*د|توقيع|\babsent\b|\bpresent\b|✓|✔)/gi,
        ' '
      )
      .replace(/[~!@#$%^&*()_+=|\\/<>{}\[\]«»؛،,.\-:;"'0-9]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const words = cleaned.split(' ').filter((w) => {
      const arabicLetters = (w.match(/[\u0600-\u06FF]/g) ?? []).length;
      const latinLetters = (w.match(/[a-zA-Z]/g) ?? []).length;
      return arabicLetters >= 2 || (latinLetters >= 2 && arabicLetters === 0);
    });

    const hasArabic = words.some((w) => /[\u0600-\u06FF]/.test(w));
    const finalWords = hasArabic
      ? words.filter((w) => /[\u0600-\u06FF]/.test(w))
      : words;

    if (finalWords.length < 2) {
      return;
    }

    const candidateName = finalWords.join(' ').trim();
    if (candidateName.length < 4 || candidateName.length > 100) {
      return;
    }

    if (seenNames.has(candidateName)) return;
    seenNames.add(candidateName);

    const signed = isMarkedAbsent ? false : true;
    const signatureNote = isMarkedAbsent
      ? 'OCR: وردت إشارة غياب — يرجى التحقق'
      : isMarkedPresent
      ? 'OCR: وردت إشارة حضور — يرجى التحقق'
      : 'OCR محلي — يرجى مراجعة خانة التوقيع';

    students.push({
      tempId: `ocr_${Date.now()}_${idx}`,
      studentName: candidateName.slice(0, 160),
      signed,
      signatureNote,
      confidence: isMarkedAbsent || isMarkedPresent ? 'medium' : 'low',
    });
  });

  return {
    isValidAttendanceSheet: students.length > 0,
    date,
    subjectName,
    instructorName,
    department,
    notes: 'تم الاستخراج عبر محرك OCR المحلي (Tesseract)',
    sourceType,
    students,
    rawOcrText: rawText.trim(),
  };
}

export async function runLocalBrowserOcr(
  imageDataUrl: string,
  langMode: OcrLanguageMode = 'ara',
  onProgress?: (progressPct: number, statusLabel: string) => void
): Promise<string> {
  onProgress?.(4, 'جاري تحسين تباين الصورة وتنظيف خطوط الجدول...');
  const preprocessedUrl = await preprocessImageForOcr(imageDataUrl);

  onProgress?.(10, 'جاري تحميل نموذج اللغة العربية عالي الدقة...');

  const worker = await createWorker(langMode, 1, {
    cachePath: 'tessdata_best_int_v7',
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        const pct = Math.min(99, Math.max(20, Math.round(m.progress * 100)));
        onProgress?.(pct, `جاري قراءة النصوص عبر OCR... (${pct}%)`);
      } else if (m.status === 'loading language traineddata') {
        onProgress?.(14, 'جاري تحميل بيانات اللغة العربية...');
      }
    },
  });

  await worker.setParameters({
    tessedit_pageseg_mode: PSM.AUTO,
    preserve_interword_spaces: '1',
  });

  try {
    const result = await worker.recognize(preprocessedUrl);
    return result.data.text ?? '';
  } finally {
    await worker.terminate();
  }
}
