import React, { useMemo, useRef, useState } from 'react';
import {
  FileText,
  ImagePlus,
  Loader2,
  Search,
  Sparkles,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  AttendanceRecord,
  AttendanceSession,
  DocumentAnalysisResult,
  SemanticSearchCandidate,
  SemanticSearchMatch,
} from '../types';

interface SmartSearchProps {
  sessions: AttendanceSession[];
  records: AttendanceRecord[];
  analyzedDocs: DocumentAnalysisResult[];
  onNavigateToHistory: () => void;
  onNavigateToDocs: () => void;
}

type SearchScope = 'all' | 'session' | 'student' | 'document';

const QUICK_QUERIES = [
  'الطلبة الذين لديهم غياب متكرر',
  'ملاحظات حول مختبرات أو محاضرات ناقصة',
  'جلسات حضور بمشاركة عالية',
  'مستندات تحتوي على جداول طلبة',
];

function readImageAsBase64(file: File): Promise<{ base64: string; mimeType: string; previewUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] ?? '' : dataUrl;
      resolve({
        base64,
        mimeType: file.type || 'image/jpeg',
        previewUrl: dataUrl,
      });
    };
    reader.onerror = () => reject(new Error('تعذر قراءة الصورة.'));
    reader.readAsDataURL(file);
  });
}

export const SmartSearch: React.FC<SmartSearchProps> = ({
  sessions,
  records,
  analyzedDocs,
  onNavigateToHistory,
  onNavigateToDocs,
}) => {
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [queryText, setQueryText] = useState('');
  const [queryImage, setQueryImage] = useState<{
    base64: string;
    mimeType: string;
    previewUrl: string;
    name: string;
  } | null>(null);
  const [scope, setScope] = useState<SearchScope>('all');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<SemanticSearchMatch[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = useMemo<SemanticSearchCandidate[]>(() => {
    const items: SemanticSearchCandidate[] = [];

    // 1. Attendance Sessions
    for (const s of sessions) {
      const sessionAbsent = records
        .filter((r) => r.sessionId === s.id && !r.signed)
        .map((r) => r.studentName)
        .slice(0, 15);
      const sessionPresent = records
        .filter((r) => r.sessionId === s.id && r.signed)
        .map((r) => r.studentName)
        .slice(0, 15);

      items.push({
        id: `session_${s.id}`,
        kind: 'session',
        title: `${s.subjectName} — ${s.instructorName}`,
        subtitle: `التاريخ: ${s.date}${s.department ? ` · ${s.department}` : ''}`,
        date: s.date,
        contentText: `جلسة محاضرة مادة ${s.subjectName} للتدريسي ${s.instructorName} بتاريخ ${s.date} القسم ${s.department || 'عام'}. عدد الطلبة ${s.totalStudents}، الحاضرون ${s.presentCount}، الغائبون ${s.absentCount}. ملاحظات: ${s.notes || 'لا توجد'}. أسماء غائبين: ${sessionAbsent.join('، ') || 'لا يوجد'}. أسماء حاضرين: ${sessionPresent.join('، ') || 'لا يوجد'}.`,
        meta: {
          presentCount: s.presentCount,
          absentCount: s.absentCount,
          totalStudents: s.totalStudents,
        },
      });
    }

    // 2. Aggregated Student Summaries
    const studentMap = new Map<
      string,
      {
        studentName: string;
        subjectName: string;
        instructorName: string;
        present: number;
        absent: number;
        lastDate: string;
        absentDates: string[];
        notes: string[];
      }
    >();

    for (const r of records) {
      const key = `${r.studentName}__${r.subjectName}`;
      const cur = studentMap.get(key) ?? {
        studentName: r.studentName,
        subjectName: r.subjectName,
        instructorName: r.instructorName,
        present: 0,
        absent: 0,
        lastDate: r.date,
        absentDates: [],
        notes: [],
      };
      if (r.signed) {
        cur.present += 1;
      } else {
        cur.absent += 1;
        cur.absentDates.push(r.date);
      }
      if (r.date > cur.lastDate) cur.lastDate = r.date;
      if (r.signatureNote && !cur.notes.includes(r.signatureNote)) {
        cur.notes.push(r.signatureNote);
      }
      studentMap.set(key, cur);
    }

    for (const [key, st] of studentMap.entries()) {
      items.push({
        id: `student_${key}`,
        kind: 'student',
        title: st.studentName,
        subtitle: `${st.subjectName} · ${st.instructorName}`,
        date: st.lastDate,
        contentText: `الطالب ${st.studentName} في مادة ${st.subjectName} مع التدريسي ${st.instructorName}. مرات الحضور: ${st.present}، مرات الغياب: ${st.absent}. تواريخ الغياب: ${st.absentDates.join('، ') || 'بدون غياب'}. ملاحظات التوقيع: ${st.notes.join('، ') || 'اعتيادي'}.`,
        meta: {
          present: st.present,
          absent: st.absent,
        },
      });
    }

    // 3. Analyzed Documents
    analyzedDocs.forEach((doc, idx) => {
      items.push({
        id: `doc_${idx}_${doc.fileName}`,
        kind: 'document',
        title: doc.detectedMetadata.title || doc.fileName,
        subtitle: `ملف ${doc.fileType.toUpperCase()} · ${doc.fileName}`,
        date: doc.detectedMetadata.date || undefined,
        contentText: `ملف ${doc.fileName} بعنوان ${doc.detectedMetadata.title}. المادة ${doc.detectedMetadata.subjectName}. التدريسي ${doc.detectedMetadata.instructorName}. الملخص: ${doc.summary}. النقاط: ${doc.keyPoints.join(' | ')}. مقتطف: ${doc.extractedTextPreview}`,
      });
    });

    return items;
  }, [sessions, records, analyzedDocs]);

  const filteredCandidates = useMemo(() => {
    if (scope === 'all') return candidates;
    return candidates.filter((c) => c.kind === scope);
  }, [candidates, scope]);

  const executeSearch = async (overrideText?: string) => {
    const effectiveText = (overrideText ?? queryText).trim();
    if (!effectiveText && !queryImage) {
      setError('أدخل نصاً للبحث أو أرفق صورة ورقة للبحث عن سجلات مشابهة.');
      return;
    }

    if (filteredCandidates.length === 0) {
      setError('لا توجد سجلات أو ملفات في النطاق المحدد للبحث ضمنها.');
      return;
    }

    if (overrideText !== undefined) {
      setQueryText(overrideText);
    }

    setError(null);
    setSearching(true);
    setHasSearched(true);

    try {
      const response = await fetch('/api/search/semantic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          queryText: effectiveText,
          queryImageBase64: queryImage?.base64 ?? '',
          queryImageMimeType: queryImage?.mimeType ?? 'image/jpeg',
          candidates: filteredCandidates.slice(0, 80),
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'تعذر تنفيذ البحث الدلالي.');
      }

      setMatches(Array.isArray(data.matches) ? data.matches : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء البحث الدلالي.');
    } finally {
      setSearching(false);
    }
  };

  const handleImagePick = async (file: File | undefined | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('يرجى اختيار ملف صورة صالح للبحث متعدد الوسائط.');
      return;
    }
    try {
      const parsed = await readImageAsBase64(file);
      setQueryImage({ ...parsed, name: file.name });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل الصورة.');
    }
  };

  const kindLabel = (kind: SemanticSearchMatch['kind']) => {
    if (kind === 'session') return 'جلسة حضور';
    if (kind === 'student') return 'سجل طالب';
    return 'ملف محلّل';
  };

  const renderKindIcon = (kind: SemanticSearchMatch['kind']) => {
    if (kind === 'session') return <UserCheck className="w-4 h-4 text-teal-700 shrink-0" />;
    if (kind === 'student') return <Users className="w-4 h-4 text-slate-700 shrink-0" />;
    return <FileText className="w-4 h-4 text-teal-700 shrink-0" />;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">
          البحث الذكي والتطابق الدلالي
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          ابحث بالمعنى والسياق (أو عبر صورة ورقة حضور) للعثور على الجلسات، الطلبة، والمستندات الأكثر تشابهاً وتطابقاً.
        </p>
      </div>

      {/* Search Form Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch();
          }}
          className="flex flex-col sm:flex-row gap-3"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="ابحث بالمعنى... مثلاً: الطلبة الغائبون في مادة الحاسوب أو محاضرات فيها ملاحظات"
              className="w-full pr-10 pl-4 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
            />
          </div>

          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void handleImagePick(e.target.files?.[0])}
          />

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <ImagePlus className="w-4 h-4 text-teal-700" />
              بحث بصورة
            </button>

            <button
              type="submit"
              disabled={searching}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {searching ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  جاري المطابقة...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  بحث ومطابقة
                </>
              )}
            </button>
          </div>
        </form>

        {queryImage && (
          <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="flex items-center gap-3">
              <img
                src={queryImage.previewUrl}
                alt="معاينة صورة البحث"
                className="w-12 h-12 object-cover rounded border border-slate-200"
              />
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  صورة مرفقة للبحث بالتشابه
                </div>
                <div className="text-xs text-slate-500 truncate max-w-xs">
                  {queryImage.name}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setQueryImage(null)}
              className="p-1.5 text-slate-500 hover:text-red-700"
              aria-label="إزالة الصورة"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Scope Filter & Quick Queries */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'جميع البيانات' },
                { id: 'session', label: 'الجلسات' },
                { id: 'student', label: 'الطلبة' },
                { id: 'document', label: 'الملفات المحللة' },
              ] as { id: SearchScope; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setScope(tab.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                  scope === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="text-xs text-slate-500 font-mono-nums">
            العناصر الجاهزة للمطابقة: {filteredCandidates.length}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {QUICK_QUERIES.map((q) => (
            <button
              key={q}
              type="button"
              disabled={searching}
              onClick={() => void executeSearch(q)}
              className="px-3 py-1.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:border-teal-600 hover:text-teal-800 transition-colors"
            >
              {q}
            </button>
          ))}
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-900 rounded-lg px-4 py-3 text-xs font-medium">
            {error}
          </div>
        )}
      </div>

      {/* Results List */}
      {hasSearched && !searching && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">
              نتائج التطابق الدلالي
            </h2>
            <span className="text-xs text-slate-500 font-mono-nums">
              {matches.length} نتيجة مرتبة حسب درجة التشابه
            </span>
          </div>

          {matches.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              لم يتم العثور على نتائج مطابقة في النطاق الحالي.
            </div>
          ) : (
            <div className="space-y-3">
              {matches.map((item) => (
                <div
                  key={item.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      {renderKindIcon(item.kind)}
                      <span className="font-semibold text-teal-800">
                        {kindLabel(item.kind)}
                      </span>
                      {item.date && (
                        <>
                          <span>·</span>
                          <span className="font-mono-nums">{item.date}</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-sm font-bold text-slate-900">
                      {item.title}
                    </h3>
                    <p className="text-xs text-slate-600">{item.subtitle}</p>
                    <p className="text-xs text-slate-700 leading-relaxed pt-1">
                      {item.contentText}
                    </p>
                  </div>

                  <div className="sm:text-left shrink-0 flex sm:flex-col items-center sm:items-end justify-between gap-2">
                    <div className="px-3 py-1.5 bg-teal-50 border border-teal-200 rounded-lg text-center">
                      <div className="text-sm font-bold font-mono-nums text-teal-800">
                        {item.similarityPercent}%
                      </div>
                      <div className="text-[11px] text-teal-700">تطابق</div>
                    </div>

                    {item.kind === 'document' ? (
                      <button
                        type="button"
                        onClick={onNavigateToDocs}
                        className="text-xs font-semibold text-slate-700 hover:text-teal-700 underline underline-offset-4"
                      >
                        عرض في محلل الملفات
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onNavigateToHistory}
                        className="text-xs font-semibold text-slate-700 hover:text-teal-700 underline underline-offset-4"
                      >
                        فتح السجلات
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
