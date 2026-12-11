import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  Printer,
  Search,
  X,
} from 'lucide-react';
import type {
  AttendanceRecord,
  AttendanceSession,
  ReportPeriod,
  StudentSummaryRow,
} from '../types';

interface ReportsDashboardProps {
  sessions: AttendanceSession[];
  records: AttendanceRecord[];
  loading: boolean;
  onNavigateToScan: () => void;
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCurrentMonthIso(): string {
  return getTodayIso().slice(0, 7);
}

function getWeekBounds(anchorDateStr: string): { start: string; end: string } {
  const [y, m, d] = anchorDateStr.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  // Saturday (6) to Friday (5) week cycle
  const day = date.getDay(); // 0=Sun..6=Sat
  const diffToSaturday = (day + 1) % 7;
  const start = new Date(date);
  start.setDate(date.getDate() - diffToSaturday);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);

  const fmt = (dt: Date) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
      dt.getDate()
    ).padStart(2, '0')}`;

  return { start: fmt(start), end: fmt(end) };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const ReportsDashboard: React.FC<ReportsDashboardProps> = ({
  sessions,
  records,
  loading,
  onNavigateToScan,
}) => {
  const latestDate = sessions[0]?.date || getTodayIso();

  const [period, setPeriod] = useState<ReportPeriod>('monthly');
  const [dailyDate, setDailyDate] = useState<string>(latestDate);
  const [weeklyAnchor, setWeeklyAnchor] = useState<string>(latestDate);
  const [monthlyMonth, setMonthlyMonth] = useState<string>(
    latestDate.slice(0, 7) || getCurrentMonthIso()
  );
  const [customStart, setCustomStart] = useState<string>(
    `${getCurrentMonthIso()}-01`
  );
  const [customEnd, setCustomEnd] = useState<string>(getTodayIso());

  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [instructorFilter, setInstructorFilter] = useState<string>('all');
  const [studentSearch, setStudentSearch] = useState<string>('');
  const [reportTab, setReportTab] = useState<'summary' | 'detailed'>('summary');
  const [absenceScope, setAbsenceScope] = useState<'all_time' | 'period'>('all_time');

  const dateRange = useMemo(() => {
    if (period === 'daily') {
      return { start: dailyDate, end: dailyDate };
    }
    if (period === 'weekly') {
      return getWeekBounds(weeklyAnchor);
    }
    if (period === 'monthly') {
      const monthStr = /^\d{4}-\d{2}$/.test(monthlyMonth)
        ? monthlyMonth
        : getCurrentMonthIso();
      return { start: `${monthStr}-01`, end: `${monthStr}-31` };
    }
    return {
      start: customStart <= customEnd ? customStart : customEnd,
      end: customEnd >= customStart ? customEnd : customStart,
    };
  }, [period, dailyDate, weeklyAnchor, monthlyMonth, customStart, customEnd]);

  const subjects = useMemo(() => {
    const s = new Set<string>();
    sessions.forEach((item) => {
      if (item.subjectName) s.add(item.subjectName);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [sessions]);

  const instructors = useMemo(() => {
    const s = new Set<string>();
    sessions.forEach((item) => {
      if (item.instructorName) s.add(item.instructorName);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (s.date < dateRange.start || s.date > dateRange.end) return false;
      if (subjectFilter !== 'all' && s.subjectName !== subjectFilter) return false;
      if (instructorFilter !== 'all' && s.instructorName !== instructorFilter)
        return false;
      return true;
    });
  }, [sessions, dateRange, subjectFilter, instructorFilter]);

  const filteredRecords = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return records.filter((r) => {
      if (r.date < dateRange.start || r.date > dateRange.end) return false;
      if (subjectFilter !== 'all' && r.subjectName !== subjectFilter) return false;
      if (instructorFilter !== 'all' && r.instructorName !== instructorFilter)
        return false;
      if (q && !r.studentName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [records, dateRange, subjectFilter, instructorFilter, studentSearch]);

  const kpis = useMemo(() => {
    const totalSessions = filteredSessions.length;
    const presentCount = filteredRecords.filter((r) => r.signed).length;
    const totalEntries = filteredRecords.length;
    const absentCount = totalEntries - presentCount;
    const rate =
      totalEntries > 0 ? Math.round((presentCount / totalEntries) * 100) : 0;

    return { totalSessions, presentCount, absentCount, rate };
  }, [filteredSessions, filteredRecords]);

  const studentSummary = useMemo<StudentSummaryRow[]>(() => {
    const map = new Map<string, StudentSummaryRow>();

    filteredRecords.forEach((rec) => {
      const key = `${rec.studentName.trim()}__${rec.subjectName.trim()}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          studentName: rec.studentName,
          subjectName: rec.subjectName,
          totalSessions: 1,
          presentSessions: rec.signed ? 1 : 0,
          absentSessions: rec.signed ? 0 : 1,
          attendanceRate: rec.signed ? 100 : 0,
          lastDate: rec.signed ? rec.date : '—',
        });
      } else {
        existing.totalSessions += 1;
        if (rec.signed) {
          existing.presentSessions += 1;
          if (existing.lastDate === '—' || rec.date > existing.lastDate) {
            existing.lastDate = rec.date;
          }
        } else {
          existing.absentSessions += 1;
        }
        existing.attendanceRate = Math.round(
          (existing.presentSessions / existing.totalSessions) * 100
        );
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (b.attendanceRate !== a.attendanceRate) {
        return a.attendanceRate - b.attendanceRate;
      }
      return a.studentName.localeCompare(b.studentName, 'ar');
    });
  }, [filteredRecords]);

  const frequentAbsentees = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    const sourceRecords =
      absenceScope === 'period'
        ? filteredRecords
        : records.filter((r) => {
            if (subjectFilter !== 'all' && r.subjectName !== subjectFilter) return false;
            if (instructorFilter !== 'all' && r.instructorName !== instructorFilter)
              return false;
            if (q && !r.studentName.toLowerCase().includes(q)) return false;
            return true;
          });

    const map = new Map<
      string,
      {
        studentName: string;
        subjectName: string;
        totalSessions: number;
        absentCount: number;
        absentDates: string[];
      }
    >();

    sourceRecords.forEach((rec) => {
      const key = `${rec.studentName.trim()}__${rec.subjectName.trim()}`;
      const cur = map.get(key) ?? {
        studentName: rec.studentName,
        subjectName: rec.subjectName,
        totalSessions: 0,
        absentCount: 0,
        absentDates: [],
      };
      cur.totalSessions += 1;
      if (!rec.signed) {
        cur.absentCount += 1;
        if (rec.date && !cur.absentDates.includes(rec.date)) {
          cur.absentDates.push(rec.date);
        }
      }
      map.set(key, cur);
    });

    return Array.from(map.values())
      .filter((item) => item.absentCount > 3)
      .map((item) => ({
        ...item,
        absentDates: item.absentDates.sort((a, b) => b.localeCompare(a)),
        absenceRate:
          item.totalSessions > 0
            ? Math.round((item.absentCount / item.totalSessions) * 100)
            : 0,
      }))
      .sort((a, b) => {
        if (b.absentCount !== a.absentCount) return b.absentCount - a.absentCount;
        return a.studentName.localeCompare(b.studentName, 'ar');
      });
  }, [
    absenceScope,
    filteredRecords,
    records,
    subjectFilter,
    instructorFilter,
    studentSearch,
  ]);

  const periodLabel = useMemo(() => {
    if (period === 'daily') return `تقرير يومي (${dateRange.start})`;
    if (period === 'weekly')
      return `تقرير أسبوعي (${dateRange.start} إلى ${dateRange.end})`;
    if (period === 'monthly') return `تقرير شهري (${monthlyMonth})`;
    return `تقرير مخصص (${dateRange.start} إلى ${dateRange.end})`;
  }, [period, dateRange, monthlyMonth]);

  const handleExportCsv = () => {
    const lines: string[] = [];
    if (reportTab === 'summary') {
      lines.push(
        [
          'اسم الطالب',
          'المادة الدراسية',
          'عدد المحاضرات',
          'أيام الحضور',
          'أيام الغياب',
          'نسبة الحضور %',
          'آخر حضور',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
      studentSummary.forEach((row) => {
        lines.push(
          [
            row.studentName,
            row.subjectName,
            row.totalSessions,
            row.presentSessions,
            row.absentSessions,
            `${row.attendanceRate}%`,
            row.lastDate,
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      });
    } else {
      lines.push(
        [
          'التاريخ',
          'المادة الدراسية',
          'التدريسي',
          'اسم الطالب',
          'الحالة',
          'ملاحظة التوقيع',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
      filteredRecords.forEach((rec) => {
        lines.push(
          [
            rec.date,
            rec.subjectName,
            rec.instructorName,
            rec.studentName,
            rec.signed ? 'حاضر (موقّع)' : 'غائب',
            rec.signatureNote,
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      });
    }

    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `attendance-report-${dateRange.start}-${dateRange.end}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleExportFrequentAbsenteesCsv = () => {
    const lines: string[] = [
      [
        'اسم الطالب',
        'المادة الدراسية',
        'عدد مرات الغياب',
        'إجمالي المحاضرات',
        'نسبة الغياب %',
        'تواريخ الغياب',
      ]
        .map(escapeCsvCell)
        .join(','),
    ];
    frequentAbsentees.forEach((row) => {
      lines.push(
        [
          row.studentName,
          row.subjectName,
          row.absentCount,
          row.totalSessions,
          `${row.absenceRate}%`,
          row.absentDates.join(' | '),
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    });
    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `frequent-absentees-over-3-${getTodayIso()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Print-only official report header */}
      <div className="hidden print-only border-b border-slate-300 pb-4 mb-4">
        <h1 className="text-xl font-bold text-slate-900">
          تقرير الحضور والغياب الرسمي
        </h1>
        <div className="flex items-center gap-3 text-sm text-slate-700 mt-1">
          <span>{periodLabel}</span>
          <span>·</span>
          <span>
            المادة: {subjectFilter === 'all' ? 'جميع المواد' : subjectFilter}
          </span>
          <span>·</span>
          <span>
            التدريسي:{' '}
            {instructorFilter === 'all' ? 'الجميع' : instructorFilter}
          </span>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 no-print">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            تقارير الحضور (يومي / أسبوعي / شهري)
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            استخرج تقارير دقيقة لنسب حضور الطلبة بحسب اليوم أو الأسبوع أو الشهر مع التصدير والطباعة.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            تصدير CSV
          </button>
          <button
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Printer className="w-4 h-4" />
            طباعة التقرير
          </button>
        </div>
      </div>

      {/* Filters Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 no-print">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                { id: 'daily', label: 'يومي' },
                { id: 'weekly', label: 'أسبوعي' },
                { id: 'monthly', label: 'شهري' },
                { id: 'custom', label: 'نطاق مخصص' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setPeriod(item.id)}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  period === item.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {period === 'daily' && (
              <input
                type="date"
                value={dailyDate}
                onChange={(e) => setDailyDate(e.target.value)}
                className="px-3 py-1.5 text-sm font-mono-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
              />
            )}

            {period === 'weekly' && (
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={weeklyAnchor}
                  onChange={(e) => setWeeklyAnchor(e.target.value)}
                  className="px-3 py-1.5 text-sm font-mono-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
                />
                <span className="text-xs text-slate-500 font-mono-nums">
                  {dateRange.start} ← {dateRange.end}
                </span>
              </div>
            )}

            {period === 'monthly' && (
              <input
                type="month"
                value={monthlyMonth}
                onChange={(e) => setMonthlyMonth(e.target.value)}
                className="px-3 py-1.5 text-sm font-mono-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
              />
            )}

            {period === 'custom' && (
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="px-3 py-1.5 text-sm font-mono-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
                />
                <span className="text-xs text-slate-400">إلى</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="px-3 py-1.5 text-sm font-mono-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
                />
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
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

          <select
            value={instructorFilter}
            onChange={(e) => setInstructorFilter(e.target.value)}
            className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
          >
            <option value="all">جميع التدريسيين</option>
            {instructors.map((inst) => (
              <option key={inst} value={inst}>
                {inst}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={studentSearch}
              onChange={(e) => setStudentSearch(e.target.value)}
              placeholder="تصفية باسم الطالب..."
              className="w-full pr-9 pl-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
            />
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">
            الجلسات المسجلة
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1 font-mono-nums">
            {kpis.totalSessions}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">
            حالات الحضور (موقّع)
          </div>
          <div className="text-2xl font-bold text-emerald-700 mt-1 font-mono-nums">
            {kpis.presentCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">حالات الغياب</div>
          <div className="text-2xl font-bold text-red-700 mt-1 font-mono-nums">
            {kpis.absentCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">
            نسبة الحضور العامة
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1 font-mono-nums">
            {kpis.rate}%
          </div>
        </div>
      </div>

      {/* Automatic Frequent Absentees (> 3 absences) Section */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden print-clean">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-red-50 text-red-700 border border-red-200 flex items-center justify-center shrink-0 no-print">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                الطلبة المتكرر غيابهم (أكثر من 3 مرات)
              </h2>
              <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5 tabular-nums">
                <span>رصد تلقائي للإنذار</span>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-red-700">
                  {frequentAbsentees.length} طالب
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 no-print">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setAbsenceScope('all_time')}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  absenceScope === 'all_time'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                جميع السجلات
              </button>
              <button
                type="button"
                onClick={() => setAbsenceScope('period')}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  absenceScope === 'period'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                الفترة المحددة
              </button>
            </div>

            {frequentAbsentees.length > 0 && (
              <button
                type="button"
                onClick={handleExportFrequentAbsenteesCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                تصدير القائمة
              </button>
            )}
          </div>
        </div>

        {frequentAbsentees.length === 0 ? (
          <div className="px-5 py-6 text-center text-xs text-slate-500">
            لا يوجد طلبة تكرر غيابهم أكثر من 3 مرات ضمن النطاق المحدد.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-4 w-12 text-center">#</th>
                  <th className="py-2.5 px-4">اسم الطالب</th>
                  <th className="py-2.5 px-4">المادة الدراسية</th>
                  <th className="py-2.5 px-4 text-left">مرات الغياب</th>
                  <th className="py-2.5 px-4 text-left">المحاضرات</th>
                  <th className="py-2.5 px-4 text-left">نسبة الغياب</th>
                  <th className="py-2.5 px-4">تواريخ الغياب</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {frequentAbsentees.map((row, idx) => (
                  <tr
                    key={`freq_${row.studentName}_${row.subjectName}_${idx}`}
                    className="hover:bg-slate-50/70"
                  >
                    <td className="py-2.5 px-4 text-center text-xs text-slate-500 font-mono-nums">
                      {idx + 1}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-900">
                      {row.studentName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      {row.subjectName}
                    </td>
                    <td className="py-2.5 px-4 text-left font-mono-nums text-xs font-bold text-red-700">
                      {row.absentCount}
                    </td>
                    <td className="py-2.5 px-4 text-left font-mono-nums text-xs text-slate-600">
                      {row.totalSessions}
                    </td>
                    <td className="py-2.5 px-4 text-left font-mono-nums text-xs font-semibold text-red-700">
                      {row.absenceRate}%
                    </td>
                    <td className="py-2.5 px-4 font-mono-nums text-xs text-slate-600">
                      {row.absentDates.join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Sub-view switch + Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden print-clean">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 no-print">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setReportTab('summary')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                reportTab === 'summary'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ملخص حضور الطلبة ({studentSummary.length})
            </button>
            <button
              type="button"
              onClick={() => setReportTab('detailed')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                reportTab === 'detailed'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              السجل التفصيلي ({filteredRecords.length})
            </button>
          </div>
          <div className="text-xs text-slate-500">{periodLabel}</div>
        </div>

        {filteredRecords.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <h2 className="text-base font-bold text-slate-900">
              لا توجد بيانات حضور ضمن هذه الفترة
            </h2>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              جرّب تغيير نوع التقرير (يومي / أسبوعي / شهري) أو مسح ورقة حضور جديدة لهذه الفترة.
            </p>
            <div className="pt-2 no-print">
              <button
                type="button"
                onClick={onNavigateToScan}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800"
              >
                مسح ورقة حضور الآن
              </button>
            </div>
          </div>
        ) : reportTab === 'summary' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4 w-12 text-center">#</th>
                  <th className="py-3 px-4">اسم الطالب</th>
                  <th className="py-3 px-4">المادة الدراسية</th>
                  <th className="py-3 px-4 text-left">المحاضرات</th>
                  <th className="py-3 px-4 text-left">الحضور</th>
                  <th className="py-3 px-4 text-left">الغياب</th>
                  <th className="py-3 px-4 text-left">نسبة الحضور</th>
                  <th className="py-3 px-4">آخر حضور</th>
                  <th className="py-3 px-4">التقييم</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {studentSummary.map((row, idx) => {
                  const statusText =
                    row.attendanceRate >= 75
                      ? 'منتظم'
                      : row.attendanceRate >= 50
                      ? 'متابعة'
                      : 'إنذار غياب';
                  const statusClass =
                    row.attendanceRate >= 75
                      ? 'text-emerald-700'
                      : row.attendanceRate >= 50
                      ? 'text-amber-700'
                      : 'text-red-700';

                  return (
                    <tr
                      key={`${row.studentName}_${row.subjectName}_${idx}`}
                      className="hover:bg-slate-50/70"
                    >
                      <td className="py-2.5 px-4 text-center text-xs text-slate-500 font-mono-nums">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-4 font-semibold text-slate-900">
                        {row.studentName}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {row.subjectName}
                      </td>
                      <td className="py-2.5 px-4 text-left font-mono-nums text-xs">
                        {row.totalSessions}
                      </td>
                      <td className="py-2.5 px-4 text-left font-mono-nums text-xs font-semibold text-emerald-700">
                        {row.presentSessions}
                      </td>
                      <td className="py-2.5 px-4 text-left font-mono-nums text-xs font-semibold text-red-700">
                        {row.absentSessions}
                      </td>
                      <td className="py-2.5 px-4 text-left font-mono-nums text-xs font-bold text-slate-900">
                        {row.attendanceRate}%
                      </td>
                      <td className="py-2.5 px-4 font-mono-nums text-xs text-slate-500">
                        {row.lastDate}
                      </td>
                      <td className={`py-2.5 px-4 text-xs font-semibold ${statusClass}`}>
                        {statusText}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4">المادة الدراسية</th>
                  <th className="py-3 px-4">التدريسي</th>
                  <th className="py-3 px-4">اسم الطالب</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4">ملاحظة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredRecords.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono-nums text-xs text-slate-600 whitespace-nowrap">
                      {rec.date}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      {rec.subjectName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      {rec.instructorName}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-900">
                      {rec.studentName}
                    </td>
                    <td className="py-2.5 px-4">
                      {rec.signed ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                          <Check className="w-3.5 h-3.5" />
                          حاضر (موقّع)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
                          <X className="w-3.5 h-3.5" />
                          غائب
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-500">
                      {rec.signatureNote || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
