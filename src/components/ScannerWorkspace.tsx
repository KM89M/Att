import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  FileSpreadsheet,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  AttendanceSourceType,
  ConfidenceLevel,
  ScannedAttendanceDraft,
  ScannedStudentRow,
} from '../types';
import {
  downloadBlankAttendanceTemplate,
  generateSampleAttendanceSheetDataUrl,
} from '../utils/sampleSheetGenerator';
import {
  parseAttendanceTextLocally,
  runLocalBrowserOcr,
  type OcrLanguageMode,
} from '../utils/localOcr';

interface ScannerWorkspaceProps {
  user: User | null;
  onRequestSignIn: () => Promise<void>;
  onSaveDraft: (draft: ScannedAttendanceDraft) => Promise<void>;
}

type CaptureMode = 'upload' | 'camera';
type ScanEngine = 'ai' | 'ocr' | 'hybrid';

async function compressImageDataUrl(
  dataUrl: string,
  maxDim = 2200
): Promise<{ base64: string; mimeType: string; previewUrl: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('تعذر معالجة الصورة في المتصفح.'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const outputUrl = canvas.toDataURL('image/jpeg', 0.92);
      const base64 = outputUrl.replace(/^data:image\/jpeg;base64,/, '');
      resolve({ base64, mimeType: 'image/jpeg', previewUrl: outputUrl });
    };
    img.onerror = () => reject(new Error('تعذر قراءة ملف الصورة المحدد.'));
    img.src = dataUrl;
  });
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const ScannerWorkspace: React.FC<ScannerWorkspaceProps> = ({
  user,
  onRequestSignIn,
  onSaveDraft,
}) => {
  const [captureMode, setCaptureMode] = useState<CaptureMode>('upload');
  const [scanEngine, setScanEngine] = useState<ScanEngine>('ai');
  const [ocrLang, setOcrLang] = useState<OcrLanguageMode>('ara');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sourceType, setSourceType] = useState<AttendanceSourceType>('upload');
  const [isScanning, setIsScanning] = useState(false);
  const [scanStatusText, setScanStatusText] = useState<string>('');
  const [ocrProgress, setOcrProgress] = useState<number | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const [draft, setDraft] = useState<ScannedAttendanceDraft | null>(null);
  const [ocrLowConfidence, setOcrLowConfidence] = useState(false);
  const [usedLiteFallback, setUsedLiteFallback] = useState(false);
  const [fallbackReason, setFallbackReason] = useState<'quota_exceeded' | 'overloaded' | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  };

  useEffect(() => {
    if (captureMode !== 'camera' || draft !== null) {
      stopCamera();
      return;
    }

    let cancelled = false;
    async function startCamera() {
      setCameraError(null);
      setCameraReady(false);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('المتصفح الحالي لا يدعم الوصول المباشر إلى الكاميرا. يمكنك رفع صورة من الجهاز.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraReady(true);
        }
      } catch {
        if (!cancelled) {
          setCameraError(
            'تعذر تشغيل الكاميرا. يرجى السماح بصلاحية الكاميرا في المتصفح أو استخدام خيار رفع الصورة.'
          );
        }
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [captureMode, facingMode, draft]);

  const analyzeImageDataUrl = async (
    rawDataUrl: string,
    origin: AttendanceSourceType
  ) => {
    setScanError(null);
    setSaveMessage(null);
    setDraft(null);
    setOcrLowConfidence(false);
    setUsedLiteFallback(false);
    setFallbackReason(null);
    setSourceType(origin);
    setIsScanning(true);
    setOcrProgress(null);

    try {
      const { base64, mimeType, previewUrl: compressedPreview } =
        await compressImageDataUrl(rawDataUrl);
      setPreviewUrl(compressedPreview);

      if (scanEngine === 'ocr') {
        setScanStatusText('جاري تشغيل محرك OCR المحلي...');
        const ocrResult = await runLocalBrowserOcr(
          compressedPreview,
          ocrLang,
          (pct, label) => {
            setOcrProgress(pct);
            setScanStatusText(label);
          }
        );
        const localDraft = parseAttendanceTextLocally(ocrResult, origin);
        setOcrLowConfidence(
          ocrResult.avgConfidence < 65 || localDraft.students.length < 5
        );
        setDraft(localDraft);
        return;
      }

      let requestBody: Record<string, string> = { imageBase64: base64, mimeType };
      let extractedOcrText: string | undefined;

      if (scanEngine === 'hybrid') {
        setScanStatusText('الخطوة 1: استخراج النص عبر OCR المحلي...');
        const ocrResult = await runLocalBrowserOcr(
          compressedPreview,
          ocrLang,
          (pct, label) => {
            setOcrProgress(pct);
            setScanStatusText(label);
          }
        );
        extractedOcrText = ocrResult.rawText;
        setOcrProgress(null);
        setScanStatusText('الخطوة 2: تدقيق الأسماء والتواقيع بالذكاء الاصطناعي...');
        requestBody = {
          imageBase64: base64,
          mimeType,
          ocrText: extractedOcrText,
        };
      } else {
        setScanStatusText('جاري تحليل ورقة الحضور والتواقيع بالذكاء الاصطناعي...');
      }

      const response = await fetch('/api/attendance/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const responseText = await response.text();
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(responseText);
      } catch {
        throw new Error(
          response.status === 413
            ? 'حجم الصورة كبير جداً. يرجى اختيار صورة أصغر أو ضغطها.'
            : 'تعذر الاتصال بخادم الذكاء الاصطناعي (رد غير صالح من الخادم). يرجى المحاولة مرة أخرى أو استخدام OCR المحلي.'
        );
      }

      if (!response.ok) {
        throw new Error(String(payload?.error || 'فشل تحليل الصورة عبر الخادم.'));
      }

      const students: ScannedStudentRow[] = Array.isArray(payload.students)
        ? payload.students.map((s: Record<string, unknown>, idx: number) => ({
            tempId: `st_${Date.now()}_${idx}`,
            studentName: String(s.studentName ?? ''),
            signed: Boolean(s.signed),
            signatureNote: String(s.signatureNote ?? ''),
            confidence: (s.confidence === 'high' ||
            s.confidence === 'medium' ||
            s.confidence === 'low'
              ? s.confidence
              : 'medium') as ConfidenceLevel,
          }))
        : [];

      setUsedLiteFallback(payload.modelUsed === 'gemini-3.5-flash-lite');
      setFallbackReason(
        (payload.fallbackReason === 'quota_exceeded' ||
        payload.fallbackReason === 'overloaded'
          ? payload.fallbackReason
          : null) as 'quota_exceeded' | 'overloaded' | null
      );
      setDraft({
        isValidAttendanceSheet: Boolean(payload.isValidAttendanceSheet),
        date: String(payload.date || getTodayIso()),
        subjectName: String(payload.subjectName || 'مادة غير محددة'),
        instructorName: String(payload.instructorName || 'تدريسي غير محدد'),
        department: String(payload.department || ''),
        notes: String(payload.notes || ''),
        sourceType: origin,
        students,
        rawOcrText: extractedOcrText,
      });
    } catch (err) {
      setScanError(
        err instanceof Error
          ? err.message
          : 'حدث خطأ أثناء قراءة ورقة الحضور. يرجى المحاولة مرة أخرى.'
      );
    } finally {
      setIsScanning(false);
      setOcrProgress(null);
      setScanStatusText('');
    }
  };

  const handleRescanWithAiVision = async () => {
    if (!previewUrl || isScanning) return;
    setScanEngine('ai');
    setScanError(null);
    setSaveMessage(null);
    setIsScanning(true);
    setOcrProgress(null);
    setScanStatusText('جاري إعادة قراءة الورقة بالذكاء الاصطناعي (Vision)...');

    try {
      const cleanBase64 = previewUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      const response = await fetch('/api/attendance/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: cleanBase64,
          mimeType: 'image/jpeg',
        }),
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload?.error || 'فشل تحليل الصورة بالذكاء الاصطناعي.');
      }

      const students: ScannedStudentRow[] = Array.isArray(payload.students)
        ? payload.students.map((s: Record<string, unknown>, idx: number) => ({
            tempId: `st_ai_${Date.now()}_${idx}`,
            studentName: String(s.studentName ?? ''),
            signed: Boolean(s.signed),
            signatureNote: String(s.signatureNote ?? ''),
            confidence: (s.confidence === 'high' ||
            s.confidence === 'medium' ||
            s.confidence === 'low'
              ? s.confidence
              : 'medium') as ConfidenceLevel,
          }))
        : [];

      setOcrLowConfidence(false);
      setUsedLiteFallback(payload.modelUsed === 'gemini-3.5-flash-lite');
      setFallbackReason(payload.fallbackReason ?? null);
      setDraft({
        isValidAttendanceSheet: Boolean(payload.isValidAttendanceSheet),
        date: String(payload.date || getTodayIso()),
        subjectName: String(payload.subjectName || 'مادة غير محددة'),
        instructorName: String(payload.instructorName || 'تدريسي غير محدد'),
        department: String(payload.department || ''),
        notes: String(payload.notes || ''),
        sourceType,
        students,
        rawOcrText: draft?.rawOcrText,
      });
    } catch (err) {
      setScanError(
        err instanceof Error
          ? err.message
          : 'حدث خطأ أثناء إعادة التحليل بالذكاء الاصطناعي.'
      );
    } finally {
      setIsScanning(false);
      setScanStatusText('');
    }
  };

  const handleRunLocalOcrOnPreview = async () => {
    if (!previewUrl || isScanning) return;
    setScanEngine('ocr');
    setScanError(null);
    setSaveMessage(null);
    setIsScanning(true);
    setOcrProgress(null);
    setScanStatusText('جاري تشغيل محرك OCR المحلي...');
    try {
      const ocrResult = await runLocalBrowserOcr(
        previewUrl,
        ocrLang,
        (pct, label) => {
          setOcrProgress(pct);
          setScanStatusText(label);
        }
      );
      const localDraft = parseAttendanceTextLocally(ocrResult, sourceType);
      setOcrLowConfidence(
        ocrResult.avgConfidence < 65 || localDraft.students.length < 5
      );
      setUsedLiteFallback(false);
      setFallbackReason(null);
      setDraft(localDraft);
    } catch (err) {
      setScanError(
        err instanceof Error
          ? err.message
          : 'تعذر تشغيل OCR المحلي على هذه الصورة.'
      );
    } finally {
      setIsScanning(false);
      setOcrProgress(null);
      setScanStatusText('');
    }
  };

  const handleCapturePhoto = () => {
    const video = videoRef.current;
    if (!video || !cameraReady) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    stopCamera();
    void analyzeImageDataUrl(dataUrl, 'camera');
  };

  const handleFileSelected = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setScanError('يرجى اختيار ملف صورة صالح (JPG, PNG, WEBP).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        void analyzeImageDataUrl(reader.result, 'upload');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleLoadSampleSheet = () => {
    const sampleUrl = generateSampleAttendanceSheetDataUrl();
    if (sampleUrl) {
      void analyzeImageDataUrl(sampleUrl, 'sample');
    }
  };

  const handleCreateManualDraft = () => {
    setPreviewUrl(null);
    setScanError(null);
    setSaveMessage(null);
    setDraft({
      isValidAttendanceSheet: true,
      date: getTodayIso(),
      subjectName: '',
      instructorName: '',
      department: '',
      notes: '',
      sourceType: 'manual',
      students: [
        {
          tempId: `st_${Date.now()}_0`,
          studentName: '',
          signed: true,
          signatureNote: 'إدخال يدوي',
          confidence: 'high',
        },
      ],
    });
  };

  const handleReset = () => {
    setDraft(null);
    setPreviewUrl(null);
    setScanError(null);
    setSaveMessage(null);
  };

  const updateStudentRow = (
    tempId: string,
    patch: Partial<ScannedStudentRow>
  ) => {
    if (!draft) return;
    setDraft({
      ...draft,
      students: draft.students.map((s) =>
        s.tempId === tempId ? { ...s, ...patch } : s
      ),
    });
  };

  const addStudentRow = () => {
    if (!draft) return;
    setDraft({
      ...draft,
      students: [
        ...draft.students,
        {
          tempId: `st_${Date.now()}_${draft.students.length}`,
          studentName: '',
          signed: true,
          signatureNote: 'إضافة يدوية',
          confidence: 'high',
        },
      ],
    });
  };

  const removeStudentRow = (tempId: string) => {
    if (!draft) return;
    setDraft({
      ...draft,
      students: draft.students.filter((s) => s.tempId !== tempId),
    });
  };

  const handleSave = async () => {
    if (!draft) return;
    if (!draft.subjectName.trim() || !draft.instructorName.trim()) {
      setScanError('يرجى التأكد من إدخال اسم المادة واسم التدريسي قبل الحفظ.');
      return;
    }
    const nonEmptyStudents = draft.students.filter(
      (s) => s.studentName.trim().length > 0
    );
    if (nonEmptyStudents.length === 0) {
      setScanError('يجب وجود اسم طالب واحد على الأقل لحفظ الجلسة.');
      return;
    }

    if (!user) {
      await onRequestSignIn();
      return;
    }

    setIsSaving(true);
    setScanError(null);
    try {
      await onSaveDraft({
        ...draft,
        sourceType,
        students: nonEmptyStudents,
      });
      setSaveMessage('تم حفظ سجل الحضور في قاعدة البيانات بنجاح.');
      setDraft(null);
      setPreviewUrl(null);
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : 'تعذر حفظ السجل في قاعدة البيانات.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const presentCount = draft ? draft.students.filter((s) => s.signed).length : 0;
  const totalCount = draft ? draft.students.length : 0;
  const absentCount = totalCount - presentCount;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            مسح وقراءة ورقة الحضور
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            التقط صورة لورقة الحضور أو ارفعها ليقوم الذكاء الاصطناعي بقراءة التاريخ والمادة والتدريسي وأسماء الطلبة الموقّعين تلقائياً.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={downloadBlankAttendanceTemplate}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            نموذج ورقة للطباعة
          </button>
          <button
            type="button"
            onClick={handleCreateManualDraft}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            إدخال يدوي
          </button>
        </div>
      </div>

      {saveMessage && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{saveMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveMessage(null)}
            className="text-emerald-700 hover:text-emerald-900 p-1"
            aria-label="إغلاق التنبيه"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {scanError && (
        <div className="bg-red-50 border border-red-200 text-red-900 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-sm font-medium">{scanError}</span>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {previewUrl && !isScanning && (
              <>
                <button
                  type="button"
                  onClick={() => void handleRescanWithAiVision()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  إعادة المحاولة
                </button>
                <button
                  type="button"
                  onClick={() => void handleRunLocalOcrOnPreview()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-red-200 rounded-lg hover:bg-red-100/50 transition-colors whitespace-nowrap"
                >
                  تشغيل OCR المحلي
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setScanError(null)}
              className="text-red-700 hover:text-red-900 p-1"
              aria-label="إغلاق الخطأ"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {!draft && !isScanning && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setCaptureMode('upload')}
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  captureMode === 'upload'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Upload className="w-4 h-4" />
                رفع صورة من الجهاز
              </button>
              <button
                type="button"
                onClick={() => setCaptureMode('camera')}
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  captureMode === 'camera'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Camera className="w-4 h-4" />
                التقاط بالكاميرا
              </button>
            </div>

            <button
              type="button"
              onClick={handleLoadSampleSheet}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-4 h-4" />
              تجربة بورقة حضور نموذجية
            </button>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs font-semibold text-slate-700">
                محرك قراءة الورقة:
              </div>
              <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
                <button
                  type="button"
                  onClick={() => setScanEngine('ai')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    scanEngine === 'ai'
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  الذكاء الاصطناعي (Vision — الأدق للعربي وخط اليد)
                </button>
                <button
                  type="button"
                  onClick={() => setScanEngine('ocr')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    scanEngine === 'ocr'
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  OCR محلي بدون إنترنت (للمطبوع فقط)
                </button>
                <button
                  type="button"
                  onClick={() => setScanEngine('hybrid')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    scanEngine === 'hybrid'
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  هجين (OCR + ذكاء)
                </button>
              </div>
            </div>

            {(scanEngine === 'ocr' || scanEngine === 'hybrid') && (
              <div className="space-y-2 pt-2 border-t border-slate-200/80">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600">
                    لغة OCR (اختر «عربي فقط» لتفادي تداخل الحروف اللاتينية):
                  </div>
                  <div className="inline-flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setOcrLang('ara')}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        ocrLang === 'ara'
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      عربي فقط (موصى به)
                    </button>
                    <button
                      type="button"
                      onClick={() => setOcrLang('ara+eng')}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        ocrLang === 'ara+eng'
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      عربي + إنجليزي
                    </button>
                  </div>
                </div>
                {scanEngine === 'ocr' && (
                  <p className="text-[11px] text-slate-500">
                    ملاحظة: محرك OCR المحلي يعمل دون اتصال ومناسب للأسماء المطبوعة الواضحة؛ إذا كانت الورقة مكتوبة بخط اليد أو مائلة، يُنصح بمحرك «الذكاء الاصطناعي (Vision)».
                  </p>
                )}
              </div>
            )}
          </div>

          {captureMode === 'upload' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                handleFileSelected(e.dataTransfer.files?.[0]);
              }}
              className={`border-2 border-dashed rounded-xl p-10 text-center transition-colors ${
                dragActive
                  ? 'border-teal-600 bg-teal-50/40'
                  : 'border-slate-200 bg-slate-50/60 hover:border-slate-300'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => handleFileSelected(e.target.files?.[0])}
              />
              <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 text-slate-700 flex items-center justify-center mx-auto mb-4">
                <Upload className="w-6 h-6" />
              </div>
              <h2 className="text-base font-bold text-slate-900">
                اسحب صورة ورقة الحضور هنا أو اختر ملفاً
              </h2>
              <p className="text-sm text-slate-500 mt-1.5 max-w-md mx-auto">
                يدعم الصور الملتقطة بالهاتف أو الماسح الضوئي (JPG, PNG, WEBP) للورق المكتوب بخط اليد أو المطبوع.
              </p>
              <div className="mt-6 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Upload className="w-4 h-4" />
                  اختيار صورة الورقة
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {cameraError ? (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-8 text-center space-y-3">
                  <p className="text-sm text-slate-700">{cameraError}</p>
                  <button
                    type="button"
                    onClick={() => setCaptureMode('upload')}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
                  >
                    الانتقال إلى رفع صورة
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="relative bg-slate-950 rounded-xl overflow-hidden aspect-[16/10] max-h-[480px] flex items-center justify-center">
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      className="w-full h-full object-contain"
                    />
                    {!cameraReady && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-white gap-2 bg-slate-950/70">
                        <Loader2 className="w-6 h-6 animate-spin" />
                        <span className="text-xs">جاري تشغيل الكاميرا...</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        setFacingMode((prev) =>
                          prev === 'environment' ? 'user' : 'environment'
                        )
                      }
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="w-4 h-4" />
                      تبديل الكاميرا
                    </button>
                    <button
                      type="button"
                      disabled={!cameraReady}
                      onClick={handleCapturePhoto}
                      className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Camera className="w-4 h-4" />
                      التقاط الصورة وقراءتها
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {isScanning && (
        <div className="bg-white border border-slate-200 rounded-xl p-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {previewUrl && (
              <div className="lg:col-span-5">
                <img
                  src={previewUrl}
                  alt="معاينة ورقة الحضور"
                  referrerPolicy="no-referrer"
                  className="w-full rounded-lg border border-slate-200 object-contain max-h-[420px] bg-slate-50"
                />
              </div>
            )}
            <div
              className={`${
                previewUrl ? 'lg:col-span-7' : 'lg:col-span-12'
              } space-y-5 py-4`}
            >
              <div className="flex items-center gap-3 text-teal-800">
                <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                <div className="flex-1">
                  <h2 className="text-base font-bold text-slate-900">
                    {scanStatusText || 'جاري تحليل ورقة الحضور...'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    يتم الآن استخراج التاريخ، اسم المادة، اسم التدريسي، وأسماء الطلبة مع فحص خانات التوقيع.
                  </p>
                  {ocrProgress !== null && (
                    <div className="mt-3 w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                      <div
                        className="bg-teal-700 h-2 transition-all duration-200"
                        style={{ width: `${ocrProgress}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
              <div className="space-y-3 pt-2">
                <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                <div className="h-40 bg-slate-100 rounded-lg animate-pulse" />
              </div>
            </div>
          </div>
        </div>
      )}

      {draft && !isScanning && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {previewUrl && (
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-3 lg:sticky lg:top-6">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  الصورة الأصلية الملتقطة
                </span>
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                >
                  تصوير أو رفع ورقة أخرى
                </button>
              </div>
              <img
                src={previewUrl}
                alt="ورقة الحضور الملتقطة"
                referrerPolicy="no-referrer"
                className="w-full rounded-lg border border-slate-200 object-contain max-h-[620px] bg-slate-50"
              />
              {draft.rawOcrText && (
                <details className="border-t border-slate-100 pt-3">
                  <summary className="text-xs font-semibold text-slate-700 cursor-pointer hover:text-teal-800">
                    عرض النص الخام المستخرج عبر OCR
                  </summary>
                  <pre
                    dir="auto"
                    className="mt-2 p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-700 whitespace-pre-wrap max-h-56 overflow-y-auto font-sans leading-relaxed"
                  >
                    {draft.rawOcrText}
                  </pre>
                </details>
              )}
            </div>
          )}

          <div
            className={`${
              previewUrl ? 'lg:col-span-7' : 'lg:col-span-12'
            } bg-white border border-slate-200 rounded-xl p-6 space-y-6`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  مراجعة واعتماد البيانات المستخرجة
                </h2>
                <div className="flex items-center gap-2 text-xs text-slate-500 mt-1 tabular-nums">
                  <span>الإجمالي: {totalCount}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-700 font-medium">
                    موقّع: {presentCount}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-red-700 font-medium">
                    غير موقّع: {absentCount}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!previewUrl && (
                  <button
                    type="button"
                    onClick={handleReset}
                    className="px-3.5 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    إلغاء
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleSave}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {isSaving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  {user ? 'اعتماد وحفظ في السجل' : 'تسجيل الدخول وحفظ السجل'}
                </button>
              </div>
            </div>

            {!draft.isValidAttendanceSheet && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-2.5 text-xs font-medium">
                تنبيه: لم تبدُ الصورة كجدول حضور تقليدي بشكل كامل، يرجى مراجعة الحقول المستخرجة أدناه قبل الحفظ.
              </div>
            )}

            {usedLiteFallback && previewUrl && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <span className="text-xs font-medium leading-relaxed">
                  {fallbackReason === 'quota_exceeded'
                    ? 'تنبيه: انتهت الحصة المجانية اليومية لنموذج الرؤية الأساسي (20 طلباً/يوم)، لذا تمت القراءة عبر المسح ثنائي المراحل بالنموذج الاحتياطي السريع. يمكنك مراجعة الأسماء أدناه أو اختيار مفتاح مدفوع في Settings > Secrets لرفع الحصة.'
                    : 'تنبيه: كان خادم الذكاء الأساسي مزدحماً مؤقتاً فتمت القراءة عبر النموذج الاحتياطي السريع. إذا لاحظت أخطاء اضغط لإعادة القراءة.'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleRescanWithAiVision()}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  إعادة القراءة الآن
                </button>
              </div>
            )}

            {previewUrl && draft.rawOcrText !== undefined && scanEngine === 'ocr' && (
              <div
                className={`rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border ${
                  ocrLowConfidence
                    ? 'bg-amber-50 border-amber-200'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <span
                  className={`text-xs ${
                    ocrLowConfidence ? 'text-amber-900 font-medium' : 'text-slate-700'
                  }`}
                >
                  {ocrLowConfidence
                    ? 'تنبيه: محرك OCR المحلي يواجه صعوبة في خط اليد أو الصور المائلة (Tesseract يدعم الخط المطبوع الواضح فقط). اضغط الزر لاستخراج جميع الأسماء بدقة عالية عبر الذكاء الاصطناعي المجاني.'
                    : 'هل الأسماء مكتوبة بخط اليد أو لم يقرأها OCR المحلي بدقة؟ يمكنك تدقيق نفس الصورة بالذكاء الاصطناعي بنقرة واحدة.'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleRescanWithAiVision()}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                >
                  استخراج كل الأسماء بالذكاء (Vision)
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  اسم المادة
                </label>
                <input
                  type="text"
                  value={draft.subjectName}
                  onChange={(e) =>
                    setDraft({ ...draft, subjectName: e.target.value })
                  }
                  placeholder="مثال: هندسة البرمجيات"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  اسم التدريسي
                </label>
                <input
                  type="text"
                  value={draft.instructorName}
                  onChange={(e) =>
                    setDraft({ ...draft, instructorName: e.target.value })
                  }
                  placeholder="مثال: د. علي حسين"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  تاريخ المحاضرة
                </label>
                <input
                  type="date"
                  value={draft.date}
                  onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  القسم / المرحلة (اختياري)
                </label>
                <input
                  type="text"
                  value={draft.department}
                  onChange={(e) =>
                    setDraft({ ...draft, department: e.target.value })
                  }
                  placeholder="مثال: علوم الحاسوب - المرحلة الثالثة"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ملاحظات الجلسة
              </label>
              <input
                type="text"
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder="ملاحظات مستخلصة أو إضافية..."
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  قائمة الطلبة والتواقيع
                </h3>
                <button
                  type="button"
                  onClick={addStudentRow}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-800 bg-teal-50 rounded-lg hover:bg-teal-100 transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  إضافة طالب
                </button>
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-right border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <th className="py-2.5 px-3 w-10 text-center">#</th>
                        <th className="py-2.5 px-3">اسم الطالب</th>
                        <th className="py-2.5 px-3 w-36">حالة التوقيع</th>
                        <th className="py-2.5 px-3">ملاحظة الذكاء</th>
                        <th className="py-2.5 px-3 w-12 text-center">حذف</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {draft.students.map((student, idx) => (
                        <tr
                          key={student.tempId}
                          className="hover:bg-slate-50/70 transition-colors"
                        >
                          <td className="py-2 px-3 text-center text-xs text-slate-500 font-mono-nums">
                            {idx + 1}
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              value={student.studentName}
                              onChange={(e) =>
                                updateStudentRow(student.tempId, {
                                  studentName: e.target.value,
                                })
                              }
                              placeholder="اسم الطالب..."
                              className="w-full px-2.5 py-1.5 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <button
                              type="button"
                              onClick={() =>
                                updateStudentRow(student.tempId, {
                                  signed: !student.signed,
                                })
                              }
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                                student.signed
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                                  : 'bg-red-50 text-red-800 border-red-200 hover:bg-red-100'
                              }`}
                            >
                              {student.signed ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  موقّع / حاضر
                                </>
                              ) : (
                                <>
                                  <X className="w-3.5 h-3.5" />
                                  غير موقّع
                                </>
                              )}
                            </button>
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={student.signatureNote}
                                onChange={(e) =>
                                  updateStudentRow(student.tempId, {
                                    signatureNote: e.target.value,
                                  })
                                }
                                placeholder="ملاحظة..."
                                className="w-full px-2.5 py-1.5 text-xs text-slate-600 bg-white border border-slate-200 rounded-md focus:outline-none focus:border-teal-600"
                              />
                              {student.confidence === 'low' && (
                                <span className="text-[11px] font-medium text-amber-700 whitespace-nowrap shrink-0">
                                  مراجعة
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => removeStudentRow(student.tempId)}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded-md transition-colors"
                              aria-label="حذف الطالب"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                      {draft.students.length === 0 && (
                        <tr>
                          <td
                            colSpan={5}
                            className="py-6 text-center text-xs text-slate-500"
                          >
                            لا يوجد طلبة في القائمة. اضغط على "إضافة طالب" لإدراج أسماء.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
