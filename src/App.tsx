import { useCallback, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  BarChart3,
  Bot,
  Camera,
  ClipboardList,
  FileSearch,
  LogIn,
  LogOut,
  Menu,
  Sparkles,
  X,
} from 'lucide-react';
import { auth, googleProvider } from './firebase';
import {
  addStudentToExistingSession,
  deleteAttendanceSession,
  ensureUserProfile,
  fetchUserAttendanceData,
  saveScannedAttendance,
  toggleRecordSignedStatus,
  updateSessionMetadata,
} from './services/attendanceService';
import type {
  AttendanceRecord,
  AttendanceSession,
  DocumentAnalysisResult,
  ScannedAttendanceDraft,
} from './types';
import { ScannerWorkspace } from './components/ScannerWorkspace';
import { SessionsHistory } from './components/SessionsHistory';
import { ReportsDashboard } from './components/ReportsDashboard';
import { AttendanceAssistant } from './components/AttendanceAssistant';
import { DocumentAnalyzer } from './components/DocumentAnalyzer';
import { SmartSearch } from './components/SmartSearch';
import { ErrorBoundary } from './components/ErrorBoundary';

type ActiveSection =
  | 'scan'
  | 'history'
  | 'reports'
  | 'docs'
  | 'search'
  | 'assistant';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [unauthorizedHost, setUnauthorizedHost] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [activeSection, setActiveSection] = useState<ActiveSection>('scan');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [sessions, setSessions] = useState<AttendanceSession[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [analyzedDocs, setAnalyzedDocs] = useState<DocumentAnalysisResult[]>([]);
  const [dataLoading, setDataLoading] = useState(false);

  const loadData = useCallback(async (uid: string) => {
    setDataLoading(true);
    try {
      const result = await fetchUserAttendanceData(uid);
      setSessions(result.sessions);
      setRecords(result.records);
    } finally {
      setDataLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        try {
          await ensureUserProfile(nextUser);
          await loadData(nextUser.uid);
        } catch (err) {
          console.error('Failed loading user data:', err);
        }
      } else {
        setSessions([]);
        setRecords([]);
      }
    });
    return unsubscribe;
  }, [loadData]);

  const handleSignIn = async () => {
    setAuthError(null);
    setUnauthorizedHost(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: string }).code ?? '')
          : '';
      const rawMsg = err instanceof Error ? err.message : '';
      if (
        code === 'auth/unauthorized-domain' ||
        rawMsg.includes('auth/unauthorized-domain')
      ) {
        const host = typeof window !== 'undefined' ? window.location.hostname : '';
        setUnauthorizedHost(host || null);
        setAuthError(
          `النطاق (${host}) غير مصرّح له بتسجيل الدخول عبر Firebase حالياً. لإصلاح ذلك، أضِف هذا النطاق في لوحة تحكم Firebase ضمن Authentication > Settings > Authorized domains ثم أعد المحاولة.`
        );
      } else if (
        code === 'auth/popup-blocked' ||
        rawMsg.includes('auth/popup-blocked')
      ) {
        setAuthError(
          'قام المتصفح بحظر نافذة تسجيل الدخول المنبثقة. يرجى السماح بالنوافذ المنبثقة لهذا الموقع ثم المحاولة مجدداً.'
        );
      } else if (
        code === 'auth/popup-closed-by-user' ||
        rawMsg.includes('auth/popup-closed-by-user')
      ) {
        setAuthError('تم إغلاق نافذة تسجيل الدخول قبل إكمال العملية.');
      } else {
        setAuthError(rawMsg || 'تعذر إتمام تسجيل الدخول بحساب Google.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const handleSaveDraft = async (draft: ScannedAttendanceDraft) => {
    if (!user) {
      await handleSignIn();
      return;
    }
    await saveScannedAttendance(user.uid, draft);
    await loadData(user.uid);
  };

  const handleToggleRecord = async (
    session: AttendanceSession,
    record: AttendanceRecord,
    sessionRecords: AttendanceRecord[]
  ) => {
    if (!user) return;
    await toggleRecordSignedStatus(session, record, sessionRecords);
    await loadData(user.uid);
  };

  const handleAddStudent = async (
    session: AttendanceSession,
    studentName: string,
    signed: boolean,
    sessionRecords: AttendanceRecord[]
  ) => {
    if (!user) return;
    await addStudentToExistingSession(
      user.uid,
      session,
      studentName,
      signed,
      sessionRecords
    );
    await loadData(user.uid);
  };

  const handleUpdateSessionMeta = async (
    session: AttendanceSession,
    sessionRecords: AttendanceRecord[],
    updates: {
      date: string;
      subjectName: string;
      instructorName: string;
      department: string;
      notes: string;
    }
  ) => {
    if (!user) return;
    await updateSessionMetadata(session, sessionRecords, updates);
    await loadData(user.uid);
  };

  const handleDeleteSession = async (
    sessionId: string,
    sessionRecords: AttendanceRecord[]
  ) => {
    if (!user) return;
    await deleteAttendanceSession(sessionId, sessionRecords);
    await loadData(user.uid);
  };

  const navItems: {
    id: ActiveSection;
    label: string;
    icon: typeof Camera;
    count?: number;
  }[] = [
    { id: 'scan', label: 'مسح ورقة الحضور', icon: Camera },
    {
      id: 'history',
      label: 'سجل الجلسات',
      icon: ClipboardList,
      count: sessions.length,
    },
    { id: 'reports', label: 'التقارير الدورية', icon: BarChart3 },
    {
      id: 'docs',
      label: 'تحليل الملفات',
      icon: FileSearch,
      count: analyzedDocs.length,
    },
    { id: 'search', label: 'البحث الذكي', icon: Sparkles },
    { id: 'assistant', label: 'المساعد والصوت', icon: Bot },
  ];

  const sectionTitle =
    navItems.find((i) => i.id === activeSection)?.label ?? 'رصد الحضور';

  return (
    <ErrorBoundary>
      <div
        dir="rtl"
        className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row"
      >
        {/* Sidebar (Desktop) */}
        <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-white border-l border-slate-200 no-print">
          <div className="h-16 px-6 flex items-center border-b border-slate-200">
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              رصد الحضور
            </span>
          </div>

          <nav className="flex-1 p-4 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-teal-50 text-teal-900 font-semibold'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive ? 'text-teal-700' : 'text-slate-400'
                      }`}
                    />
                    <span>{item.label}</span>
                  </span>
                  {typeof item.count === 'number' && item.count > 0 && (
                    <span className="text-xs font-mono-nums text-slate-500">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-slate-200 space-y-3">
            {!authReady ? (
              <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
            ) : user ? (
              <div className="space-y-2.5">
                <div className="text-xs">
                  <div className="font-semibold text-slate-900 truncate">
                    {user.displayName || 'مستخدم'}
                  </div>
                  <div className="text-slate-500 truncate">{user.email}</div>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  تسجيل الخروج
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={signingIn}
                onClick={handleSignIn}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                <LogIn className="w-3.5 h-3.5" />
                {signingIn ? 'جاري الدخول...' : 'دخول بحساب Google'}
              </button>
            )}
          </div>
        </aside>

        {/* Mobile Header & Drawer */}
        <div className="lg:hidden bg-white border-b border-slate-200 px-4 h-14 flex items-center justify-between gap-4 no-print">
          <span className="text-base font-bold text-slate-900 whitespace-nowrap">
            رصد الحضور
          </span>
          <div className="flex items-center gap-2">
            {authReady && !user && (
              <button
                type="button"
                onClick={handleSignIn}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg whitespace-nowrap shrink-0"
              >
                دخول Google
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileNavOpen((p) => !p)}
              className="p-2 text-slate-700 hover:bg-slate-100 rounded-lg"
              aria-label="القائمة"
            >
              {mobileNavOpen ? (
                <X className="w-5 h-5" />
              ) : (
                <Menu className="w-5 h-5" />
              )}
            </button>
          </div>
        </div>

        {mobileNavOpen && (
          <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-3 space-y-1 no-print">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveSection(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg ${
                    isActive
                      ? 'bg-teal-50 text-teal-900 font-semibold'
                      : 'text-slate-700'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </span>
                  {typeof item.count === 'number' && item.count > 0 && (
                    <span className="text-xs font-mono-nums text-slate-500">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
            {user && (
              <div className="pt-2 mt-2 border-t border-slate-100 flex items-center justify-between">
                <span className="text-xs text-slate-600 truncate">
                  {user.email}
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="text-xs font-semibold text-red-700"
                >
                  خروج
                </button>
              </div>
            )}
          </div>
        )}

        {/* Main Content Viewport */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Desktop Top Bar Contract */}
          <header className="hidden lg:flex h-16 px-8 bg-white border-b border-slate-200 items-center justify-between gap-8 no-print">
            <div className="flex items-center gap-2 text-sm text-slate-500 whitespace-nowrap shrink-0">
              <span>لوحة المتابعة</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900">
                {sectionTitle}
              </span>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              {activeSection !== 'scan' && (
                <button
                  type="button"
                  onClick={() => setActiveSection('scan')}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Camera className="w-4 h-4" />
                  مسح ورقة جديدة
                </button>
              )}
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
            {authError && (
              <div className="mb-5 bg-red-50 border border-red-200 text-red-900 rounded-xl px-4 py-3 text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1.5 leading-relaxed">
                  <div>{authError}</div>
                  {unauthorizedHost && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <code
                        dir="ltr"
                        className="px-2 py-0.5 bg-white border border-red-200 rounded text-[11px] font-mono text-red-950 select-all"
                      >
                        {unauthorizedHost}
                      </code>
                      <a
                        href="https://console.firebase.google.com/project/gen-lang-client-0475713025/authentication/settings"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center px-2.5 py-1 bg-red-900 text-white rounded-md text-[11px] font-semibold hover:bg-red-800 transition-colors"
                      >
                        فتح إعدادات Authorized domains في Firebase
                      </a>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAuthError(null);
                    setUnauthorizedHost(null);
                  }}
                  className="p-1 self-start sm:self-center shrink-0"
                  aria-label="إغلاق التنبيه"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {authReady && !user && activeSection !== 'scan' && activeSection !== 'docs' ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
                <h2 className="text-lg font-bold text-slate-900">
                  يرجى تسجيل الدخول لعرض السجلات والتقارير
                </h2>
                <p className="text-sm text-slate-600 max-w-md mx-auto">
                  يتم حفظ سجلات الحضور والتقارير اليومية والأسبوعية والشهرية بشكل آمن وخاص بحسابك عبر Google.
                </p>
                <div className="pt-1 flex items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={signingIn}
                    onClick={handleSignIn}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
                  >
                    <LogIn className="w-4 h-4" />
                    تسجيل الدخول بحساب Google
                  </button>
                </div>
              </div>
            ) : activeSection === 'scan' ? (
              <ScannerWorkspace
                user={user}
                onRequestSignIn={handleSignIn}
                onSaveDraft={handleSaveDraft}
              />
            ) : activeSection === 'history' ? (
              <SessionsHistory
                sessions={sessions}
                records={records}
                loading={dataLoading}
                onToggleRecord={handleToggleRecord}
                onAddStudent={handleAddStudent}
                onUpdateSessionMeta={handleUpdateSessionMeta}
                onDeleteSession={handleDeleteSession}
                onNavigateToScan={() => setActiveSection('scan')}
              />
            ) : activeSection === 'reports' ? (
              <ReportsDashboard
                sessions={sessions}
                records={records}
                loading={dataLoading}
                onNavigateToScan={() => setActiveSection('scan')}
              />
            ) : activeSection === 'docs' ? (
              <DocumentAnalyzer
                user={user}
                onRequestSignIn={handleSignIn}
                onSaveDraft={handleSaveDraft}
                analyzedDocs={analyzedDocs}
                onAddAnalyzedDoc={(doc) =>
                  setAnalyzedDocs((prev) => [
                    doc,
                    ...prev.filter((d) => d.fileName !== doc.fileName),
                  ])
                }
              />
            ) : activeSection === 'search' ? (
              <SmartSearch
                sessions={sessions}
                records={records}
                analyzedDocs={analyzedDocs}
                onNavigateToHistory={() => setActiveSection('history')}
                onNavigateToDocs={() => setActiveSection('docs')}
              />
            ) : (
              <AttendanceAssistant
                sessions={sessions}
                records={records}
                loading={dataLoading}
                onNavigateToScan={() => setActiveSection('scan')}
              />
            )}
          </main>
        </div>
      </div>
    </ErrorBoundary>
  );
}
