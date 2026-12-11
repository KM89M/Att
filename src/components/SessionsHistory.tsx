import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  Edit3,
  Loader2,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { AttendanceRecord, AttendanceSession } from '../types';

interface SessionsHistoryProps {
  sessions: AttendanceSession[];
  records: AttendanceRecord[];
  loading: boolean;
  onToggleRecord: (
    session: AttendanceSession,
    record: AttendanceRecord,
    sessionRecords: AttendanceRecord[]
  ) => Promise<void>;
  onAddStudent: (
    session: AttendanceSession,
    studentName: string,
    signed: boolean,
    sessionRecords: AttendanceRecord[]
  ) => Promise<void>;
  onUpdateSessionMeta: (
    session: AttendanceSession,
    sessionRecords: AttendanceRecord[],
    updates: {
      date: string;
      subjectName: string;
      instructorName: string;
      department: string;
      notes: string;
    }
  ) => Promise<void>;
  onDeleteSession: (
    sessionId: string,
    sessionRecords: AttendanceRecord[]
  ) => Promise<void>;
  onNavigateToScan: () => void;
}

export const SessionsHistory: React.FC<SessionsHistoryProps> = ({
  sessions,
  records,
  loading,
  onToggleRecord,
  onAddStudent,
  onUpdateSessionMeta,
  onDeleteSession,
  onNavigateToScan,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editingMeta, setEditingMeta] = useState(false);
  const [metaForm, setMetaForm] = useState({
    date: '',
    subjectName: '',
    instructorName: '',
    department: '',
    notes: '',
  });

  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentSigned, setNewStudentSigned] = useState(true);

  const subjects = useMemo(() => {
    const set = new Set<string>();
    sessions.forEach((s) => {
      if (s.subjectName) set.add(s.subjectName);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [sessions]);

  const recordsBySession = useMemo(() => {
    const map = new Map<string, AttendanceRecord[]>();
    records.forEach((r) => {
      const list = map.get(r.sessionId) ?? [];
      list.push(r);
      map.set(r.sessionId, list);
    });
    return map;
  }, [records]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (subjectFilter !== 'all' && s.subjectName !== subjectFilter) {
        return false;
      }
      if (!q) return true;
      const sessionRecs = recordsBySession.get(s.id) ?? [];
      const matchesMeta =
        s.subjectName.toLowerCase().includes(q) ||
        s.instructorName.toLowerCase().includes(q) ||
        s.date.includes(q) ||
        s.department.toLowerCase().includes(q);
      const matchesStudent = sessionRecs.some((r) =>
        r.studentName.toLowerCase().includes(q)
      );
      return matchesMeta || matchesStudent;
    });
  }, [sessions, subjectFilter, searchQuery, recordsBySession]);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId]
  );

  const selectedRecords = useMemo(() => {
    if (!selectedSession) return [];
    return (recordsBySession.get(selectedSession.id) ?? []).sort((a, b) =>
      a.studentName.localeCompare(b.studentName, 'ar')
    );
  }, [selectedSession, recordsBySession]);

  const openSession = (session: AttendanceSession) => {
    setSelectedSessionId(session.id);
    setEditingMeta(false);
    setConfirmDeleteId(null);
    setMetaForm({
      date: session.date,
      subjectName: session.subjectName,
      instructorName: session.instructorName,
      department: session.department,
      notes: session.notes,
    });
  };

  const handleSaveMeta = async () => {
    if (!selectedSession) return;
    setBusyId(selectedSession.id);
    try {
      await onUpdateSessionMeta(selectedSession, selectedRecords, metaForm);
      setEditingMeta(false);
    } finally {
      setBusyId(null);
    }
  };

  const handleAddStudentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSession || !newStudentName.trim()) return;
    setBusyId('add_student');
    try {
      await onAddStudent(
        selectedSession,
        newStudentName.trim(),
        newStudentSigned,
        selectedRecords
      );
      setNewStudentName('');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-12 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (selectedSession) {
    const rate =
      selectedSession.totalStudents > 0
        ? Math.round(
            (selectedSession.presentCount / selectedSession.totalStudents) * 100
          )
        : 0;

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setSelectedSessionId(null)}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 hover:text-slate-900"
          >
            <ChevronLeft className="w-4 h-4 rotate-180" />
            العودة إلى سجل الجلسات
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setEditingMeta((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Edit3 className="w-3.5 h-3.5" />
              تعديل بيانات الجلسة
            </button>

            {confirmDeleteId === selectedSession.id ? (
              <div className="inline-flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5">
                <span className="text-xs font-medium text-red-900">
                  تأكيد الحذف؟
                </span>
                <button
                  type="button"
                  disabled={busyId === selectedSession.id}
                  onClick={async () => {
                    setBusyId(selectedSession.id);
                    try {
                      await onDeleteSession(selectedSession.id, selectedRecords);
                      setSelectedSessionId(null);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                  className="text-xs font-bold text-red-700 hover:text-red-900 px-2 py-0.5 bg-white rounded border border-red-200"
                >
                  نعم، احذف
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(null)}
                  className="text-xs text-slate-600 hover:text-slate-900"
                >
                  إلغاء
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteId(selectedSession.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                حذف الجلسة
              </button>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {editingMeta ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    اسم المادة
                  </label>
                  <input
                    type="text"
                    value={metaForm.subjectName}
                    onChange={(e) =>
                      setMetaForm({ ...metaForm, subjectName: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    اسم التدريسي
                  </label>
                  <input
                    type="text"
                    value={metaForm.instructorName}
                    onChange={(e) =>
                      setMetaForm({
                        ...metaForm,
                        instructorName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    التاريخ
                  </label>
                  <input
                    type="date"
                    value={metaForm.date}
                    onChange={(e) =>
                      setMetaForm({ ...metaForm, date: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm font-mono-nums border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    القسم / المرحلة
                  </label>
                  <input
                    type="text"
                    value={metaForm.department}
                    onChange={(e) =>
                      setMetaForm({ ...metaForm, department: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ملاحظات
                </label>
                <input
                  type="text"
                  value={metaForm.notes}
                  onChange={(e) =>
                    setMetaForm({ ...metaForm, notes: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyId === selectedSession.id}
                  onClick={handleSaveMeta}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800"
                >
                  {busyId === selectedSession.id && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  حفظ التعديلات
                </button>
                <button
                  type="button"
                  onClick={() => setEditingMeta(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  إلغاء
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  {selectedSession.subjectName}
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                  <span className="font-mono-nums">{selectedSession.date}</span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedSession.instructorName}</span>
                  {selectedSession.department && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{selectedSession.department}</span>
                    </>
                  )}
                </div>
                {selectedSession.notes && (
                  <p className="text-xs text-slate-600 mt-2">
                    {selectedSession.notes}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-6 text-sm tabular-nums shrink-0">
                <div>
                  <div className="text-xs text-slate-500">الحضور</div>
                  <div className="text-base font-bold text-emerald-700">
                    {selectedSession.presentCount}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">الغياب</div>
                  <div className="text-base font-bold text-red-700">
                    {selectedSession.absentCount}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">النسبة</div>
                  <div className="text-base font-bold text-slate-900">
                    {rate}%
                  </div>
                </div>
              </div>
            </div>
          )}

          <form
            onSubmit={handleAddStudentSubmit}
            className="flex flex-wrap items-center gap-3 pt-1"
          >
            <input
              type="text"
              value={newStudentName}
              onChange={(e) => setNewStudentName(e.target.value)}
              placeholder="إضافة اسم طالب جديد لهذه الجلسة..."
              className="flex-1 min-w-[220px] px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
            />
            <button
              type="button"
              onClick={() => setNewStudentSigned((p) => !p)}
              className={`px-3 py-2 text-xs font-semibold rounded-lg border whitespace-nowrap shrink-0 ${
                newStudentSigned
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-red-50 text-red-800 border-red-200'
              }`}
            >
              {newStudentSigned ? 'حاضر (موقّع)' : 'غائب'}
            </button>
            <button
              type="submit"
              disabled={!newStudentName.trim() || busyId === 'add_student'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              إضافة طالب
            </button>
          </form>

          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-4 w-12 text-center">#</th>
                  <th className="py-2.5 px-4">اسم الطالب</th>
                  <th className="py-2.5 px-4 w-40">الحالة</th>
                  <th className="py-2.5 px-4">ملاحظة التوقيع</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {selectedRecords.map((rec, idx) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 text-center text-xs text-slate-500 font-mono-nums">
                      {idx + 1}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      {rec.studentName}
                    </td>
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        disabled={busyId === rec.id}
                        onClick={async () => {
                          setBusyId(rec.id);
                          try {
                            await onToggleRecord(
                              selectedSession,
                              rec,
                              selectedRecords
                            );
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                          rec.signed
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                            : 'bg-red-50 text-red-800 border-red-200 hover:bg-red-100'
                        }`}
                      >
                        {rec.signed ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            موقّع / حاضر
                          </>
                        ) : (
                          <>
                            <X className="w-3.5 h-3.5" />
                            غائب
                          </>
                        )}
                      </button>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-500">
                      {rec.signatureNote || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            سجل جلسات الحضور المحفوظة
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            استعرض جميع أوراق الحضور التي تم مسحها وتخزينها، أو اضغط على أي جلسة لتعديل حالة الطلبة.
          </p>
        </div>
        <button
          type="button"
          onClick={onNavigateToScan}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          مسح ورقة جديدة
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث باسم المادة، التدريسي، التاريخ، أو اسم الطالب..."
            className="w-full pr-9 pl-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
          />
        </div>
        <select
          value={subjectFilter}
          onChange={(e) => setSubjectFilter(e.target.value)}
          className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
        >
          <option value="all">جميع المواد الدراسية</option>
          {subjects.map((sub) => (
            <option key={sub} value={sub}>
              {sub}
            </option>
          ))}
        </select>
      </div>

      {filteredSessions.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <h2 className="text-base font-bold text-slate-900">
            لا توجد جلسات حضور محفوظة بعد
          </h2>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            التقط صورة لورقة الحضور أو جرّب الورقة النموذجية ليقوم الذكاء الاصطناعي بقراءتها وحفظها هنا.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={onNavigateToScan}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800"
            >
              البدء بمسح أول ورقة
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4">المادة الدراسية</th>
                  <th className="py-3 px-4">التدريسي</th>
                  <th className="py-3 px-4">القسم / المرحلة</th>
                  <th className="py-3 px-4 text-left">الحضور / الإجمالي</th>
                  <th className="py-3 px-4 text-left">النسبة</th>
                  <th className="py-3 px-4 w-24 text-center">التفاصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredSessions.map((session) => {
                  const pct =
                    session.totalStudents > 0
                      ? Math.round(
                          (session.presentCount / session.totalStudents) * 100
                        )
                      : 0;
                  return (
                    <tr
                      key={session.id}
                      onClick={() => openSession(session)}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4 font-mono-nums text-xs text-slate-700 whitespace-nowrap">
                        {session.date}
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {session.subjectName}
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {session.instructorName}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-500">
                        {session.department || '—'}
                      </td>
                      <td className="py-3 px-4 text-left font-mono-nums text-xs">
                        <span className="text-emerald-700 font-semibold">
                          {session.presentCount}
                        </span>
                        <span className="text-slate-400"> / </span>
                        <span className="text-slate-700">
                          {session.totalStudents}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-left font-mono-nums text-xs font-semibold text-slate-900">
                        {pct}%
                      </td>
                      <td className="py-3 px-4 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openSession(session);
                          }}
                          className="text-xs font-semibold text-teal-700 hover:text-teal-900 whitespace-nowrap"
                        >
                          فتح السجل
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
