import React, { useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Presentation,
  Save,
  Send,
  Upload,
  X,
} from 'lucide-react';
import type {
  DocumentAnalysisResult,
  DocumentChatMessage,
  ScannedAttendanceDraft,
} from '../types';

interface DocumentAnalyzerProps {
  user: User | null;
  onRequestSignIn: () => Promise<void>;
  onSaveDraft: (draft: ScannedAttendanceDraft) => Promise<void>;
  analyzedDocs: DocumentAnalysisResult[];
  onAddAnalyzedDoc: (doc: DocumentAnalysisResult) => void;
}

interface ActiveFilePayload {
  fileName: string;
  mimeType: string;
  fileBase64: string;
  sizeBytes: number;
}

const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.pptx'];

const DOC_TYPE_LABELS: Record<string, string> = {
  pdf: 'مستند PDF',
  docx: 'مستند Word',
  xlsx: 'جدول Excel',
  pptx: 'عرض PowerPoint',
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] ?? '' : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('تعذر قراءة الملف من الجهاز.'));
    reader.readAsDataURL(file);
  });
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const DocumentAnalyzer: React.FC<DocumentAnalyzerProps> = ({
  user,
  onRequestSignIn,
  onSaveDraft,
  analyzedDocs,
  onAddAnalyzedDoc,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [activeFile, setActiveFile] = useState<ActiveFilePayload | null>(null);
  const [analysis, setAnalysis] = useState<DocumentAnalysisResult | null>(
    analyzedDocs[0] ?? null
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [chatHistory, setChatHistory] = useState<DocumentChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);

  const [savingAttendance, setSavingAttendance] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const handleFileSelected = async (file: File | undefined | null) => {
    if (!file) return;
    setError(null);
    setSavedMessage(null);

    const lower = file.name.toLowerCase();
    const isSupported = ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!isSupported) {
      setError('الصيغة غير مدعومة. يرجى اختيار ملف PDF أو Word (.docx) أو Excel (.xlsx) أو PowerPoint (.pptx).');
      return;
    }

    if (file.size > 25 * 1024 * 1024) {
      setError('حجم الملف يتجاوز الحد الأقصى المسموح به (25 ميجابايت).');
      return;
    }

    setAnalyzing(true);
    setChatHistory([]);

    try {
      const fileBase64 = await readFileAsBase64(file);
      const mimeType = file.type || 'application/octet-stream';
      const payload: ActiveFilePayload = {
        fileName: file.name,
        mimeType,
        fileBase64,
        sizeBytes: file.size,
      };
      setActiveFile(payload);

      const response = await fetch('/api/documents/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: payload.fileName,
          mimeType: payload.mimeType,
          fileBase64: payload.fileBase64,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'تعذر تحليل الملف المرفق.');
      }

      const result = data as DocumentAnalysisResult;
      setAnalysis(result);
      onAddAnalyzedDoc(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تحليل الملف.');
    } finally {
      setAnalyzing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleAskQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanQ = question.trim();
    if (!cleanQ || asking || !activeFile) return;

    setError(null);
    const userMsg: DocumentChatMessage = {
      id: `du_${Date.now()}`,
      role: 'user',
      text: cleanQ,
    };
    const nextHistory = [...chatHistory, userMsg];
    setChatHistory(nextHistory);
    setQuestion('');
    setAsking(true);

    try {
      const response = await fetch('/api/documents/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: activeFile.fileName,
          mimeType: activeFile.mimeType,
          fileBase64: activeFile.fileBase64,
          question: cleanQ,
          history: chatHistory.map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'تعذر الإجابة عن السؤال.');
      }

      setChatHistory((prev) => [
        ...prev,
        {
          id: `dm_${Date.now()}`,
          role: 'model',
          text: String(data.answer ?? ''),
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال السؤال حول الملف.');
    } finally {
      setAsking(false);
    }
  };

  const handleSaveAsAttendance = async () => {
    if (!analysis || !analysis.containsAttendanceData || analysis.extractedRows.length === 0) {
      return;
    }
    if (!user) {
      await onRequestSignIn();
      return;
    }

    setSavingAttendance(true);
    setError(null);
    setSavedMessage(null);
    try {
      const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(analysis.detectedMetadata.date)
        ? analysis.detectedMetadata.date
        : getTodayIso();

      const draft: ScannedAttendanceDraft = {
        isValidAttendanceSheet: true,
        date: dateStr,
        subjectName: analysis.detectedMetadata.subjectName || analysis.detectedMetadata.title || analysis.fileName,
        instructorName: analysis.detectedMetadata.instructorName || 'تدريسي غير محدد',
        department: analysis.detectedMetadata.department || '',
        notes: `مستخرج من ملف: ${analysis.fileName}`,
        sourceType: 'upload',
        students: analysis.extractedRows.map((row, idx) => ({
          tempId: `doc_row_${idx}_${Date.now()}`,
          studentName: row.studentName,
          signed: row.signed,
          signatureNote: row.note || row.status || (row.signed ? 'حاضر' : 'غائب'),
          confidence: 'high',
        })),
      };

      await onSaveDraft(draft);
      setSavedMessage(
        `تم حفظ ${draft.students.length} سجل طالب كجلسة حضور جديدة بنجاح.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ البيانات كجلسة حضور.');
    } finally {
      setSavingAttendance(false);
    }
  };

  const renderDocIcon = (fileType?: string) => {
    if (fileType === 'xlsx') return <FileSpreadsheet className="w-5 h-5 text-teal-700 shrink-0" />;
    if (fileType === 'pptx') return <Presentation className="w-5 h-5 text-teal-700 shrink-0" />;
    return <FileText className="w-5 h-5 text-teal-700 shrink-0" />;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">
          تحليل الملفات والمستندات بالذكاء الاصطناعي
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          ارفع ملفات PDF أو Word (.docx) أو Excel (.xlsx) أو PowerPoint (.pptx) لاستخلاص الملخص والنقاط الرئيسية والبيانات وطرح الأسئلة مباشرة حول محتواها.
        </p>
      </div>

      {/* Upload Dropzone */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.xlsx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          className="hidden"
          onChange={(e) => void handleFileSelected(e.target.files?.[0])}
        />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-lg bg-teal-50 border border-teal-100 text-teal-700 flex items-center justify-center shrink-0">
              {analyzing ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Upload className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {analyzing
                  ? 'جاري قراءة وتحليل الملف...'
                  : activeFile
                  ? activeFile.fileName
                  : 'اختر ملفاً للتحليل الفوري'}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                الصيغ المدعومة: PDF، Word (.docx)، Excel (.xlsx)، PowerPoint (.pptx) — حتى 25 ميجابايت.
              </p>
              {activeFile && (
                <p className="text-xs text-slate-500 font-mono-nums mt-0.5">
                  الحجم: {(activeFile.sizeBytes / 1024).toFixed(1)} KB
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={analyzing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {analyzing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                جاري التحليل...
              </>
            ) : (
              <>
                <Upload className="w-4 h-4" />
                رفع وتحليل ملف
              </>
            )}
          </button>
        </div>

        {error && (
          <div className="mt-4 bg-red-50 border border-red-200 text-red-900 rounded-lg px-4 py-3 text-xs font-medium flex items-center justify-between gap-3">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="p-1">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {savedMessage && (
          <div className="mt-4 bg-teal-50 border border-teal-200 text-teal-900 rounded-lg px-4 py-3 text-xs font-medium flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
            <span>{savedMessage}</span>
          </div>
        )}
      </div>

      {/* Analysis Result View */}
      {analysis && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left / Main Structured Output */}
          <div className="lg:col-span-7 space-y-5">
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div className="flex items-start gap-3">
                  {renderDocIcon(analysis.fileType)}
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      {analysis.detectedMetadata.title || analysis.fileName}
                    </h2>
                    <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>{DOC_TYPE_LABELS[analysis.fileType] ?? analysis.fileType}</span>
                      {analysis.detectedMetadata.date && (
                        <span className="font-mono-nums">
                          التاريخ: {analysis.detectedMetadata.date}
                        </span>
                      )}
                      {analysis.detectedMetadata.subjectName && (
                        <span>المادة: {analysis.detectedMetadata.subjectName}</span>
                      )}
                      {analysis.detectedMetadata.instructorName && (
                        <span>التدريسي: {analysis.detectedMetadata.instructorName}</span>
                      )}
                    </div>
                  </div>
                </div>

                {analysis.containsAttendanceData && analysis.extractedRows.length > 0 && (
                  <button
                    type="button"
                    disabled={savingAttendance}
                    onClick={() => void handleSaveAsAttendance()}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    {savingAttendance ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    حفظ كجلسة حضور
                  </button>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-bold text-slate-700">ملخص المستند</h3>
                <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                  {analysis.summary}
                </p>
              </div>

              {analysis.keyPoints.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <h3 className="text-xs font-bold text-slate-700">أهم النقاط المستخلصة</h3>
                  <ul className="space-y-2 text-sm text-slate-700">
                    {analysis.keyPoints.map((pt, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <span className="text-xs font-mono-nums font-bold text-teal-700 mt-0.5 shrink-0">
                          {idx + 1}.
                        </span>
                        <span className="leading-relaxed">{pt}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {analysis.extractedRows.length > 0 && (
                <div className="space-y-3 pt-3 border-t border-slate-100">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-slate-700">
                      السجلات والبيانات الجدولية المستخرجة
                    </h3>
                    <span className="text-xs font-mono-nums text-slate-500">
                      {analysis.extractedRows.length} سجل
                    </span>
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2.5 px-3 font-semibold">#</th>
                          <th className="py-2.5 px-3 font-semibold">الاسم / البند</th>
                          <th className="py-2.5 px-3 font-semibold">الحالة</th>
                          <th className="py-2.5 px-3 font-semibold">ملاحظة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {analysis.extractedRows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3 font-mono-nums text-slate-400">
                              {idx + 1}
                            </td>
                            <td className="py-2.5 px-3 font-medium text-slate-900">
                              {row.studentName}
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`font-semibold ${
                                  row.signed ? 'text-teal-700' : 'text-red-700'
                                }`}
                              >
                                {row.status || (row.signed ? 'حاضر' : 'غائب')}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600">
                              {row.note || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right / Grounded Q&A on this File */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl flex flex-col min-h-[460px] max-h-[680px] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/60">
              <h3 className="text-sm font-bold text-slate-900">
                اسأل عن محتوى الملف
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                إجابات مستندة حصراً على ملف «{analysis.fileName}»
              </p>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {!activeFile || activeFile.fileName !== analysis.fileName ? (
                <div className="text-xs text-slate-500 py-8 text-center">
                  أعد رفع هذا الملف لطرح أسئلة إضافية حول محتواه الكامل.
                </div>
              ) : chatHistory.length === 0 ? (
                <div className="text-xs text-slate-500 py-8 text-center space-y-2 leading-relaxed">
                  <p>اطرح أي سؤال تفصيلي حول هذا الملف، مثلاً:</p>
                  <p className="text-slate-700 font-medium">
                    «ما أهم التوصيات؟» أو «من هم الطلبة الغائبون في الجدول؟»
                  </p>
                </div>
              ) : (
                chatHistory.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-lg px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                      msg.role === 'user'
                        ? 'bg-slate-900 text-white font-medium'
                        : 'bg-slate-50 border border-slate-200 text-slate-800'
                    }`}
                  >
                    {msg.text}
                  </div>
                ))
              )}

              {asking && (
                <div className="flex items-center gap-2 text-xs text-slate-500 px-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
                  جاري البحث داخل الملف...
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => void handleAskQuestion(e)}
              className="p-3.5 border-t border-slate-200 bg-white flex items-center gap-2"
            >
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={!activeFile || activeFile.fileName !== analysis.fileName || asking}
                placeholder="اكتب سؤالك حول هذا الملف..."
                className="flex-1 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={
                  !question.trim() ||
                  !activeFile ||
                  activeFile.fileName !== analysis.fileName ||
                  asking
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                إرسال
              </button>
            </form>
          </div>
        </div>
      )}

      {/* History of Analyzed Documents in Session */}
      {analyzedDocs.length > 1 && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-xs font-bold text-slate-700">
            الملفات المحلّلة في هذه الجلسة
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {analyzedDocs.map((doc, idx) => (
              <button
                key={`${doc.fileName}_${idx}`}
                type="button"
                onClick={() => setAnalysis(doc)}
                className={`text-right p-3.5 rounded-lg border transition-colors ${
                  analysis?.fileName === doc.fileName
                    ? 'border-teal-600 bg-teal-50/50'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-bold text-slate-900 truncate">
                  {doc.fileName}
                </div>
                <div className="text-xs text-slate-500 mt-1 truncate">
                  {doc.detectedMetadata.title || DOC_TYPE_LABELS[doc.fileType]}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
