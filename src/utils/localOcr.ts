import { createWorker, PSM } from 'tesseract.js';
import type {
  AttendanceSourceType,
  ScannedAttendanceDraft,
  ScannedStudentRow,
} from '../types';

export type OcrLanguageMode = 'ara' | 'ara+eng';

export interface OcrExtractedRowHint {
  nameText: string;
  signed: boolean;
  signatureNote: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface LocalOcrResult {
  rawText: string;
  avgConfidence: number;
  structuredRows?: OcrExtractedRowHint[];
}

interface PreparedOcrSurface {
  cleanCanvas: HTMLCanvasElement;
  width: number;
  height: number;
  horizontalLines: number[];
  verticalLines: number[];
  inkMask: Uint8Array;
  normGray: Uint8Array;
}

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

function clusterPositions(positions: number[], minGap: number): number[] {
  if (positions.length === 0) return [];
  const sorted = [...positions].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const lastCluster = clusters[clusters.length - 1];
    if (sorted[i] - lastCluster[lastCluster.length - 1] <= minGap) {
      lastCluster.push(sorted[i]);
    } else {
      clusters.push([sorted[i]]);
    }
  }
  return clusters.map((c) => Math.round(c.reduce((a, b) => a + b, 0) / c.length));
}

/**
 * Estimates small tilt angle (-8 deg .. +8 deg) using horizontal projection variance
 * on a downscaled grayscale buffer and rotates the canvas so table rows are level.
 */
function autoDeskewCanvas(srcCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const thumbW = Math.min(420, w);
  const scale = thumbW / w;
  const thumbH = Math.max(60, Math.round(h * scale));

  const thumb = document.createElement('canvas');
  thumb.width = thumbW;
  thumb.height = thumbH;
  const tCtx = thumb.getContext('2d');
  if (!tCtx) return srcCanvas;
  tCtx.drawImage(srcCanvas, 0, 0, thumbW, thumbH);

  const imgData = tCtx.getImageData(0, 0, thumbW, thumbH).data;
  const ink = new Uint8Array(thumbW * thumbH);
  for (let i = 0, p = 0; i < imgData.length; i += 4, p++) {
    const lum = 0.3 * imgData[i] + 0.55 * imgData[i + 1] + 0.15 * imgData[i + 2];
    ink[p] = lum < 175 ? 1 : 0;
  }

  let bestAngle = 0;
  let bestScore = -1;
  const cx = thumbW / 2;
  const cy = thumbH / 2;

  for (let deg = -8; deg <= 8; deg += 0.5) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rowProj = new Int32Array(thumbH);

    for (let y = 8; y < thumbH - 8; y += 2) {
      for (let x = 8; x < thumbW - 8; x += 2) {
        if (ink[y * thumbW + x] === 0) continue;
        const ry = Math.round((x - cx) * sin + (y - cy) * cos + cy);
        if (ry >= 0 && ry < thumbH) {
          rowProj[ry]++;
        }
      }
    }

    let sumSq = 0;
    for (let y = 0; y < thumbH; y++) {
      sumSq += rowProj[y] * rowProj[y];
    }
    if (sumSq > bestScore) {
      bestScore = sumSq;
      bestAngle = deg;
    }
  }

  if (Math.abs(bestAngle) < 0.4) {
    return srcCanvas;
  }

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const oCtx = out.getContext('2d');
  if (!oCtx) return srcCanvas;

  oCtx.fillStyle = '#ffffff';
  oCtx.fillRect(0, 0, w, h);
  oCtx.translate(w / 2, h / 2);
  oCtx.rotate((bestAngle * Math.PI) / 180);
  oCtx.drawImage(srcCanvas, -w / 2, -h / 2);
  return out;
}

/**
 * Prepares a deskewed, anti-aliased grayscale canvas for Arabic LSTM OCR:
 * - Upscales small images (~300 DPI).
 * - Deskews phone photos (-8° to +8°).
 * - Normalizes uneven lighting without destroying Arabic letter dots.
 * - Detects & removes table borders cleanly in grayscale.
 */
async function prepareOcrSurface(imageDataUrl: string): Promise<PreparedOcrSurface> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const targetMinWidth = 2200;
      const maxWidth = 3000;
      let scale = 1;
      if (img.width < targetMinWidth) {
        scale = Math.min(2.6, targetMinWidth / img.width);
      } else if (img.width > maxWidth) {
        scale = maxWidth / img.width;
      }

      const w = Math.max(100, Math.round(img.width * scale));
      const h = Math.max(100, Math.round(img.height * scale));

      const rawCanvas = document.createElement('canvas');
      rawCanvas.width = w;
      rawCanvas.height = h;
      const rawCtx = rawCanvas.getContext('2d');
      if (!rawCtx) {
        reject(new Error('تعذر تجهيز مساحة معالجة الصورة.'));
        return;
      }

      rawCtx.imageSmoothingEnabled = true;
      rawCtx.imageSmoothingQuality = 'high';
      rawCtx.drawImage(img, 0, 0, w, h);

      const canvas = autoDeskewCanvas(rawCanvas);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('تعذر تجهيز مساحة معالجة الصورة.'));
        return;
      }

      const imgData = ctx.getImageData(0, 0, w, h);
      const data = imgData.data;
      const total = w * h;
      const gray = new Uint8Array(total);
      const inkMask = new Uint8Array(total);

      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const lum = Math.round(0.3 * r + 0.55 * g + 0.15 * b);
        gray[p] = lum;
        const isBluePen = b - r > 24 && b > 85 && lum < 215;
        inkMask[p] = lum < 165 || isBluePen ? 1 : 0;
      }

      // Coarse 48px grid local paper brightness estimation (85th percentile per cell)
      const cellSize = 48;
      const cols = Math.max(1, Math.ceil(w / cellSize));
      const rows = Math.max(1, Math.ceil(h / cellSize));
      const cellBg = new Float32Array(cols * rows);
      const bucket = new Uint16Array(256);

      for (let cy = 0; cy < rows; cy++) {
        const y0 = cy * cellSize;
        const y1 = Math.min(h, y0 + cellSize);
        for (let cx = 0; cx < cols; cx++) {
          const x0 = cx * cellSize;
          const x1 = Math.min(w, x0 + cellSize);
          bucket.fill(0);
          let count = 0;
          for (let y = y0; y < y1; y += 2) {
            const off = y * w;
            for (let x = x0; x < x1; x += 2) {
              bucket[gray[off + x]]++;
              count++;
            }
          }
          const target = Math.max(1, Math.floor(count * 0.85));
          let acc = 0;
          let p85 = 240;
          for (let v = 0; v < 256; v++) {
            acc += bucket[v];
            if (acc >= target) {
              p85 = v;
              break;
            }
          }
          cellBg[cy * cols + cx] = Math.max(95, p85);
        }
      }

      const normGray = new Uint8Array(total);
      for (let y = 0; y < h; y++) {
        const gy = Math.min(rows - 1, Math.floor(y / cellSize));
        const gy2 = Math.min(rows - 1, gy + 1);
        const fy = (y % cellSize) / cellSize;
        const rowOff = y * w;

        for (let x = 0; x < w; x++) {
          const gx = Math.min(cols - 1, Math.floor(x / cellSize));
          const gx2 = Math.min(cols - 1, gx + 1);
          const fx = (x % cellSize) / cellSize;

          const b00 = cellBg[gy * cols + gx];
          const b10 = cellBg[gy * cols + gx2];
          const b01 = cellBg[gy2 * cols + gx];
          const b11 = cellBg[gy2 * cols + gx2];
          const localBg =
            b00 * (1 - fx) * (1 - fy) +
            b10 * fx * (1 - fy) +
            b01 * (1 - fx) * fy +
            b11 * fx * fy;

          let n = Math.min(255, Math.round((gray[rowOff + x] / localBg) * 255));
          if (n >= 218) {
            n = 255;
          } else if (n <= 52) {
            n = 0;
          } else {
            n = Math.round(((n - 52) / (218 - 52)) * 255);
          }
          normGray[rowOff + x] = n;
        }
      }

      // Detect & suppress horizontal borders (with 3px gap tolerance)
      const horizMinRun = Math.floor(w * 0.25);
      const rawHorizYs: number[] = [];
      const horizSegmentsToErase: Array<{ y: number; x0: number; x1: number }> = [];

      for (let y = 0; y < h; y++) {
        const rowOff = y * w;
        let runStart = -1;
        let gap = 0;
        let lastInkX = -1;

        for (let x = 0; x < w; x++) {
          const isLineInk = normGray[rowOff + x] < 192;
          if (isLineInk) {
            if (runStart === -1) runStart = x;
            lastInkX = x;
            gap = 0;
          } else if (runStart !== -1) {
            gap++;
            if (gap > 3) {
              if (lastInkX - runStart + 1 >= horizMinRun) {
                rawHorizYs.push(y);
                horizSegmentsToErase.push({ y, x0: runStart, x1: lastInkX });
              }
              runStart = -1;
              gap = 0;
            }
          }
        }
        if (runStart !== -1 && lastInkX - runStart + 1 >= horizMinRun) {
          rawHorizYs.push(y);
          horizSegmentsToErase.push({ y, x0: runStart, x1: lastInkX });
        }
      }

      // Detect & suppress vertical borders (with 3px gap tolerance)
      const vertMinRun = Math.floor(h * 0.15);
      const rawVertXs: number[] = [];
      const vertSegmentsToErase: Array<{ x: number; y0: number; y1: number }> = [];

      for (let x = 0; x < w; x++) {
        let runStart = -1;
        let gap = 0;
        let lastInkY = -1;

        for (let y = 0; y < h; y++) {
          const isLineInk = normGray[y * w + x] < 192;
          if (isLineInk) {
            if (runStart === -1) runStart = y;
            lastInkY = y;
            gap = 0;
          } else if (runStart !== -1) {
            gap++;
            if (gap > 3) {
              if (lastInkY - runStart + 1 >= vertMinRun) {
                rawVertXs.push(x);
                vertSegmentsToErase.push({ x, y0: runStart, y1: lastInkY });
              }
              runStart = -1;
              gap = 0;
            }
          }
        }
        if (runStart !== -1 && lastInkY - runStart + 1 >= vertMinRun) {
          rawVertXs.push(x);
          vertSegmentsToErase.push({ x, y0: runStart, y1: lastInkY });
        }
      }

      for (const seg of horizSegmentsToErase) {
        const yMin = Math.max(0, seg.y - 1);
        const yMax = Math.min(h - 1, seg.y + 1);
        for (let yy = yMin; yy <= yMax; yy++) {
          const off = yy * w;
          for (let x = seg.x0; x <= seg.x1; x++) {
            normGray[off + x] = 255;
            inkMask[off + x] = 0;
          }
        }
      }
      for (const seg of vertSegmentsToErase) {
        const xMin = Math.max(0, seg.x - 1);
        const xMax = Math.min(w - 1, seg.x + 1);
        for (let y = seg.y0; y <= seg.y1; y++) {
          const off = y * w;
          for (let xx = xMin; xx <= xMax; xx++) {
            normGray[off + xx] = 255;
            inkMask[off + xx] = 0;
          }
        }
      }

      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const v = normGray[p];
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
        data[i + 3] = 255;
      }
      ctx.putImageData(imgData, 0, 0);

      resolve({
        cleanCanvas: canvas,
        width: w,
        height: h,
        horizontalLines: clusterPositions(rawHorizYs, 10),
        verticalLines: clusterPositions(rawVertXs, 12),
        inkMask,
        normGray,
      });
    };
    img.onerror = () => reject(new Error('تعذر تجهيز الصورة لمحرك OCR.'));
    img.src = imageDataUrl;
  });
}

function cropPaddedCanvas(
  source: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
  padding = 20
): HTMLCanvasElement {
  const sx = Math.max(0, Math.floor(x));
  const sy = Math.max(0, Math.floor(y));
  const sw = Math.max(8, Math.min(source.width - sx, Math.floor(w)));
  const sh = Math.max(8, Math.min(source.height - sy, Math.floor(h)));

  const out = document.createElement('canvas');
  out.width = sw + padding * 2;
  out.height = sh + padding * 2;
  const ctx = out.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(source, sx, sy, sw, sh, padding, padding, sw, sh);
  }
  return out;
}

function measureBoxInkRatio(
  surface: PreparedOcrSurface,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  const padX = Math.max(6, Math.floor((x1 - x0) * 0.12));
  const padY = Math.max(6, Math.floor((y1 - y0) * 0.15));
  const sx0 = Math.max(0, x0 + padX);
  const sx1 = Math.min(surface.width - 1, x1 - padX);
  const sy0 = Math.max(0, y0 + padY);
  const sy1 = Math.min(surface.height - 1, y1 - padY);
  if (sx1 <= sx0 || sy1 <= sy0) return 0;

  let inkCount = 0;
  let totalCount = 0;
  for (let y = sy0; y <= sy1; y++) {
    const off = y * surface.width;
    for (let x = sx0; x <= sx1; x++) {
      if (surface.inkMask[off + x] === 1 || surface.normGray[off + x] < 165) {
        inkCount++;
      }
      totalCount++;
    }
  }
  return totalCount === 0 ? 0 : inkCount / totalCount;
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

function cleanCandidateStudentName(raw: string): string {
  const norm = normalizeArabicDigits(raw)
    .replace(/[\u0640\u064B-\u065F\u0670]/g, '')
    .replace(/^\d+[\s.\-)|،/\\:]+/, '')
    .replace(
      /(?:غائب|غياب|حاضر|موجود|متأخرة?|متأخر|\d+\s*د|التوقيع|توقيع|ملاحظات|ملاحظة|\babsent\b|\bpresent\b|✓|✔)/gi,
      ' '
    )
    .replace(/[~!@#$%^&*()_+=|\\/<>{}\[\]«»؛،,.\-:;"'0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Keep Arabic words (even 1-char broken fragments inside an Arabic line so names are not wiped out)
  const tokens = norm.split(' ').filter((w) => {
    const hasArabic = /[\u0600-\u06FF]/.test(w);
    const latinCount = (w.match(/[a-zA-Z]/g) ?? []).length;
    return hasArabic || latinCount >= 2;
  });

  const hasArabic = tokens.some((t) => /[\u0600-\u06FF]/.test(t));
  const filtered = hasArabic
    ? tokens.filter((t) => /[\u0600-\u06FF]/.test(t))
    : tokens;

  return filtered.join(' ').trim();
}

const EXACT_HEADER_PATTERNS = [
  /استمارة\s*تسجيل|سجل\s*الحضور|حضور\s*الطلبة\s*اليومي|ورقة\s*تسجيل/i,
  /كلية\s*علوم|تكنولوجيا\s*المعلومات|قسم\s*هندسة|جامعة\s*/i,
  /اسم\s*الطالب(?:\s*الكامل)?|الاسم\s*الكامل/i,
  /توقيع\s*(?:أستاذ|الاستاذ|التدريسي)/i,
  /^\s*(?:اسم\s*)?(?:المادة|التدريسي|الأستاذ|الاستاذ|المحاضر|التاريخ|المرحلة|القسم|الشعبة|التوقيع|ملاحظات|المجموع|العدد)\s*[:：\-]?/i,
];

function isLikelyHeaderOrNoise(line: string): boolean {
  if (EXACT_HEADER_PATTERNS.some((rx) => rx.test(line))) return true;
  const cleaned = cleanCandidateStudentName(line);
  if (!cleaned) return true;
  const arabicChars = (cleaned.match(/[\u0600-\u06FF]/g) ?? []).length;
  const latinChars = (cleaned.match(/[a-zA-Z]/g) ?? []).length;
  const wordsWithTwoPlus = cleaned
    .split(' ')
    .filter((w) => w.length >= 2).length;
  // Reject isolated 1-letter garbage fragments or tiny specks (< 4 Arabic letters)
  return (arabicChars < 4 && latinChars < 5) || wordsWithTwoPlus === 0;
}

export function parseAttendanceTextLocally(
  ocrInput: LocalOcrResult | string,
  sourceType: AttendanceSourceType
): ScannedAttendanceDraft {
  const rawText = typeof ocrInput === 'string' ? ocrInput : ocrInput.rawText;
  const structuredRows =
    typeof ocrInput === 'string' ? undefined : ocrInput.structuredRows;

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

  if (structuredRows && structuredRows.length >= 2) {
    structuredRows.forEach((row, idx) => {
      if (isLikelyHeaderOrNoise(row.nameText)) return;
      const candidateName = cleanCandidateStudentName(row.nameText);
      if (!candidateName || candidateName.length < 3 || candidateName.length > 120) {
        return;
      }
      if (seenNames.has(candidateName)) return;
      seenNames.add(candidateName);

      students.push({
        tempId: `ocr_cell_${Date.now()}_${idx}`,
        studentName: candidateName.slice(0, 160),
        signed: row.signed,
        signatureNote: row.signatureNote,
        confidence: row.confidence,
      });
    });
  }

  // Fallback to full-page line parsing if structured table rows were fewer than line candidates
  const lineStudents: ScannedStudentRow[] = [];
  const lineSeen = new Set<string>();
  lines.forEach((line, idx) => {
    if (isLikelyHeaderOrNoise(line)) return;

    const isMarkedAbsent = /(?:غائب|غياب|\babsent\b|\bغ\b|×|\bX\b)/i.test(line);
    const isMarkedPresent = /(?:حاضر|موجود|موقّ?ع|\bpresent\b|✓|✔)/i.test(line);

    const candidateName = cleanCandidateStudentName(line);
    if (!candidateName || candidateName.length < 3 || candidateName.length > 120) {
      return;
    }
    if (lineSeen.has(candidateName)) return;
    lineSeen.add(candidateName);

    const signed = isMarkedAbsent ? false : true;
    const signatureNote = isMarkedAbsent
      ? 'OCR: وردت إشارة غياب — يرجى التحقق'
      : isMarkedPresent
      ? 'OCR: وردت إشارة حضور — يرجى التحقق'
      : 'OCR محلي — يرجى مراجعة خانة التوقيع';

    lineStudents.push({
      tempId: `ocr_${Date.now()}_${idx}`,
      studentName: candidateName.slice(0, 160),
      signed,
      signatureNote,
      confidence: isMarkedAbsent || isMarkedPresent ? 'medium' : 'low',
    });
  });

  const finalStudents =
    students.length >= lineStudents.length && students.length > 0
      ? students
      : lineStudents;

  return {
    isValidAttendanceSheet: finalStudents.length > 0,
    date,
    subjectName,
    instructorName,
    department,
    notes: 'تم الاستخراج عبر محرك OCR المحلي (مع تحليل خلايا الجدول)',
    sourceType,
    students: finalStudents,
    rawOcrText: rawText.trim(),
  };
}

export async function runLocalBrowserOcr(
  imageDataUrl: string,
  langMode: OcrLanguageMode = 'ara',
  onProgress?: (progressPct: number, statusLabel: string) => void
): Promise<LocalOcrResult> {
  onProgress?.(5, 'جاري تعديل ميلان الورقة وتحسين التباين العربي...');
  const surface = await prepareOcrSurface(imageDataUrl);

  onProgress?.(12, 'جاري تحميل نموذج اللغة العربية...');

  const worker = await createWorker(langMode, 1, {
    cachePath: 'tessdata_best_int_v7',
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        const pct = Math.min(55, Math.max(18, Math.round(18 + m.progress * 37)));
        onProgress?.(pct, `المرحلة 1: مسح هيكل الصفحة... (${pct}%)`);
      } else if (m.status === 'loading language traineddata') {
        onProgress?.(14, 'جاري تحميل بيانات اللغة العربية...');
      }
    },
  });

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '0',
      user_defined_dpi: '300',
    });

    const pass1 = await worker.recognize(
      surface.cleanCanvas,
      {},
      { blocks: true, text: true }
    );

    const allLines = (pass1.data.blocks ?? []).flatMap((b) =>
      b.paragraphs.flatMap((p) => p.lines)
    );
    let rawText = pass1.data.text ?? allLines.map((l) => l.text).join('\n');
    let avgConfidence = Number(pass1.data.confidence ?? 0);

    const hLines = surface.horizontalLines;
    const vLines = surface.verticalLines;
    const structuredRows: OcrExtractedRowHint[] = [];

    if (hLines.length >= 4 && vLines.length >= 2) {
      const bands: Array<{ y0: number; y1: number }> = [];
      for (let i = 0; i < hLines.length - 1; i++) {
        const hGap = hLines[i + 1] - hLines[i];
        if (hGap >= 24 && hGap <= Math.round(surface.height * 0.16)) {
          bands.push({ y0: hLines[i], y1: hLines[i + 1] });
        }
      }

      if (bands.length >= 3) {
        const cols: Array<{ x0: number; x1: number; width: number }> = [];
        for (let i = 0; i < vLines.length - 1; i++) {
          const wGap = vLines[i + 1] - vLines[i];
          if (wGap >= 40) {
            cols.push({ x0: vLines[i], x1: vLines[i + 1], width: wGap });
          }
        }

        const firstBandY1 = bands[0].y1;
        const headerWords = allLines
          .filter((l) => l.bbox.y1 <= firstBandY1 + 25)
          .flatMap((l) => l.words);
        const bodyWords = allLines
          .filter((l) => l.bbox.y0 >= firstBandY1 - 10)
          .flatMap((l) => l.words);

        let nameCol: { x0: number; x1: number; width: number } | undefined;
        let sigCol: { x0: number; x1: number; width: number } | undefined;
        let notesCol: { x0: number; x1: number; width: number } | undefined;

        for (const w of headerWords) {
          const cx = (w.bbox.x0 + w.bbox.x1) / 2;
          const matchingCol = cols.find((c) => cx >= c.x0 && cx <= c.x1);
          if (!matchingCol) continue;
          if (/اسم|الطالب|الاسم/.test(w.text)) nameCol = matchingCol;
          else if (/توقيع|التوقيع|الحضور/.test(w.text)) sigCol = matchingCol;
          else if (/ملاحظ|ملاحط/.test(w.text)) notesCol = matchingCol;
        }

        if (!nameCol && cols.length > 0) {
          let bestScore = -1;
          for (const col of cols) {
            if (col === sigCol || col === notesCol) continue;
            const arabicCharsInCol = bodyWords
              .filter((w) => {
                const cx = (w.bbox.x0 + w.bbox.x1) / 2;
                return cx >= col.x0 && cx <= col.x1;
              })
              .reduce(
                (acc, w) => acc + (w.text.match(/[\u0600-\u06FF]/g)?.length ?? 0),
                0
              );
            const score = arabicCharsInCol * 10 + col.width * 0.05;
            if (score > bestScore) {
              bestScore = score;
              nameCol = col;
            }
          }
        }

        if (!nameCol && cols.length > 0) {
          nameCol = cols.reduce(
            (widest, cur) => (cur.width > widest.width ? cur : widest),
            cols[0]
          );
        }

        if (!sigCol && cols.length >= 3 && nameCol) {
          const nameIdx = cols.indexOf(nameCol);
          if (nameIdx > 0) sigCol = cols[nameIdx - 1];
          else if (nameIdx + 1 < cols.length) sigCol = cols[nameIdx + 1];
          if (nameIdx > 1 && !notesCol) notesCol = cols[nameIdx - 2];
        }

        if (nameCol) {
          await worker.setParameters({
            tessedit_pageseg_mode: PSM.SINGLE_LINE,
            preserve_interword_spaces: '0',
            user_defined_dpi: '300',
          });

          const rowTexts: string[] = [];
          const rowConfs: number[] = [];
          const maxRows = Math.min(bands.length, 45);
          for (let i = 0; i < maxRows; i++) {
            const band = bands[i];
            const pct = Math.min(98, Math.round(58 + ((i + 1) / maxRows) * 40));
            onProgress?.(
              pct,
              `المرحلة 2: قراءة اسم الطالب في الصف ${i + 1} من ${maxRows}...`
            );

            // Skip completely blank name cells before calling OCR so empty rows 13..18 are never hallucinated
            const nameInkRatio = measureBoxInkRatio(
              surface,
              nameCol.x0,
              band.y0,
              nameCol.x1,
              band.y1
            );
            if (nameInkRatio < 0.0035) {
              continue;
            }

            const nameCrop = cropPaddedCanvas(
              surface.cleanCanvas,
              nameCol.x0 + 4,
              band.y0 + 3,
              nameCol.width - 8,
              band.y1 - band.y0 - 6,
              22
            );

            const cellRes = await worker.recognize(nameCrop);
            const cellText = normalizeArabicDigits(cellRes.data.text ?? '')
              .replace(/\r?\n/g, ' ')
              .trim();

            if (
              !cellText ||
              isLikelyHeaderOrNoise(cellText) ||
              Number(cellRes.data.confidence ?? 0) < 22
            ) {
              continue;
            }
            rowConfs.push(Number(cellRes.data.confidence ?? 0));

            let notesText = '';
            if (notesCol) {
              const notesCrop = cropPaddedCanvas(
                surface.cleanCanvas,
                notesCol.x0 + 4,
                band.y0 + 3,
                notesCol.width - 8,
                band.y1 - band.y0 - 6,
                16
              );
              const nRes = await worker.recognize(notesCrop);
              notesText = normalizeArabicDigits(nRes.data.text ?? '').trim();
            }

            const hasAbsentWord = /(?:غائب|غياب|\babsent\b|\bغ\b)/i.test(notesText);
            let signed = true;
            let sigNote = 'OCR: خانة التوقيع — يرجى التحقق';

            if (hasAbsentWord) {
              signed = false;
              sigNote = `OCR: غائب (${notesText})`;
            } else if (sigCol) {
              const inkRatio = measureBoxInkRatio(
                surface,
                sigCol.x0,
                band.y0,
                sigCol.x1,
                band.y1
              );
              if (inkRatio > 0.008) {
                signed = true;
                sigNote = notesText ? `توقيع واضح (${notesText})` : 'OCR: تم رصد توقيع';
              } else {
                signed = false;
                sigNote = 'OCR: خانة التوقيع فارغة';
              }
            }

            rowTexts.push(`${i + 1}. ${cellText}${notesText ? ` (${notesText})` : ''}`);
            structuredRows.push({
              nameText: cellText,
              signed,
              signatureNote: sigNote,
              confidence: cellRes.data.confidence >= 70 ? 'high' : 'medium',
            });
          }

          if (rowTexts.length >= 2) {
            rawText = `${rawText}\n\n--- الأسماء المستخرجة خليةً بخلية ---\n${rowTexts.join('\n')}`;
            if (rowConfs.length > 0) {
              avgConfidence = Math.round(
                rowConfs.reduce((a, b) => a + b, 0) / rowConfs.length
              );
            }
          }
        }
      }
    }

    // Fallback: try SINGLE_COLUMN (mode 4) when grid wasn't cleanly detected
    if (structuredRows.length < 4) {
      onProgress?.(78, 'تحسين التقاط القائمة بنمط العمود الواحد...');
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_COLUMN,
        preserve_interword_spaces: '0',
        user_defined_dpi: '300',
      });
      const colRes = await worker.recognize(surface.cleanCanvas);
      const colText = colRes.data.text ?? '';
      const validColCount = colText
        .split(/\r?\n/)
        .filter((l) => !isLikelyHeaderOrNoise(l)).length;
      const validPass1Count = rawText
        .split(/\r?\n/)
        .filter((l) => !isLikelyHeaderOrNoise(l)).length;
      if (validColCount > validPass1Count) {
        rawText = colText;
        avgConfidence = Number(colRes.data.confidence ?? avgConfidence);
      }
    }

    onProgress?.(100, 'اكتملت القراءة المحلية');
    return {
      rawText,
      avgConfidence,
      structuredRows: structuredRows.length > 0 ? structuredRows : undefined,
    };
  } finally {
    await worker.terminate();
  }
}
