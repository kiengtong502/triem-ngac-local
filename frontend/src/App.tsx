import HomePage from './features/home/HomePage';
import ExamAnalytics from './features/analytics/ExamAnalytics';
import { MotionConfig } from 'motion/react';
import { useEffect, useState } from 'react';
import { MemoryRouter, Navigate, Outlet, Route, Routes, useInRouterContext, useLocation } from 'react-router';
import AppShell, { Brand, CompactShell, FocusLayout, StandaloneLayout } from './components/AppShell';
import { AuthProvider, useAuth } from './features/auth/AuthContext';
import AuthPage from './features/auth/AuthPage';
import SharedExamEntry from './features/sharing/SharedExamEntry';
import MyAttempts from './features/sharing/MyAttempts';
import { api, ApiError } from './api/client';
import { apiUrl } from './api/baseUrl';
import type { components } from './api/types';
import ImportForm from './features/imports/ImportForm';
import JobStatus from './features/imports/JobStatus';
import BankList from './features/library/BankList';
import ReviewWorkspace from './features/library/ReviewWorkspace';
import ExamList from './features/exams/ExamList';
import ExamBuilder from './features/exams/ExamBuilder';
import AttemptRunner from './features/attempts/AttemptRunner';
import AttemptResult from './features/attempts/AttemptResult';

type BankSummary = components['schemas']['BankSummary'];
type HealthResponse = components['schemas']['HealthResponse'];
type RuntimeHealthResponse = HealthResponse & { auto_shutdown?: boolean };

function ImportPage() {
  const [banks, setBanks] = useState<BankSummary[]>([]);
  useEffect(() => {
    let active = true;
    api<BankSummary[]>('/api/v1/banks').then((data) => { if (active) setBanks(data); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return (
    <div className="page-narrow import-page stack">
      <div className="page-head"><h1>Nhập tài liệu</h1></div>
      <ImportForm banks={banks} />
    </div>
  );
}

function CreatorGuard() {
  const auth = useAuth();
  const location = useLocation();
  if (auth.loading) return <p role="status">Đang kiểm tra tài khoản…</p>;
  if (auth.error) {
    return (
      <div className="alert">
        <p role="alert">{auth.error}</p>
        <button type="button" className="btn" onClick={() => void auth.refresh()}>
          Thử lại
        </button>
      </div>
    );
  }
  if (!auth.user) return <Navigate to={`/login?returnTo=${encodeURIComponent(location.pathname + location.search + location.hash)}`} replace />;
  return <Outlet />;
}

function AuthRouteGuard() {
  const auth = useAuth();
  if (!auth.loading && auth.authMode === 'local') {
    return <Navigate to="/banks" replace />;
  }
  return (
    <StandaloneLayout>
      <AuthPage />
    </StandaloneLayout>
  );
}

function Routing() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<HomePage />} />
        <Route element={<HealthGate />}>
          <Route element={<CreatorGuard />}>
            <Route path="/my-attempts" element={<MyAttempts />} />
            <Route path="/banks" element={<BankList />} />
            <Route path="/import" element={<ImportPage />} />
            <Route path="/banks/:bankId" element={<ReviewWorkspace />} />
            <Route path="/banks/:bankId/exams" element={<ExamList />} />
            <Route path="/exams/:examId/analytics" element={<ExamAnalytics />} />
            <Route path="/exams/:examId" element={<ExamBuilder />} />
            <Route path="/imports/:jobId" element={<JobStatus />} />
          </Route>
        </Route>
      </Route>
      <Route element={<HealthGate />}>
        <Route path="/login" element={<AuthRouteGuard />} />
        <Route path="/register" element={<AuthRouteGuard />} />
        <Route path="/s/:token" element={<CompactShell><SharedExamEntry /></CompactShell>} />
        <Route path="/attempts/:attemptId" element={<FocusLayout><AttemptRunner /></FocusLayout>} />
        <Route path="/attempts/:attemptId/result" element={<CompactShell><AttemptResult /></CompactShell>} />
      </Route>
    </Routes>
  );
}

let healthVerified = false;

export function resetHealthGateForTests() {
  healthVerified = false;
}

function HealthGate() {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>(() => (healthVerified ? 'ready' : 'loading'));
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (healthVerified) {
      setState('ready');
      return;
    }
    let active = true;
    setState('loading');
    api<HealthResponse>('/api/v1/health')
      .then(() => {
        healthVerified = true;
        if (active) setState('ready');
      })
      .catch((error: unknown) => {
        if (active) {
          setMessage(
            error instanceof ApiError
              ? error.message
              : 'Không thể kết nối máy chủ. Vui lòng thử lại.',
          );
          setState('error');
        }
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  if (state === 'ready') return <Outlet />;
  return (
    <div className="boot-screen">
      <Brand />
      {state === 'loading' && <p role="status">Đang kiểm tra kết nối…</p>}
      {state === 'error' && (
        <div className="alert">
          <p role="alert">{message}</p>
          <button type="button" className="btn" onClick={() => setAttempt((value) => value + 1)}>
            Thử lại
          </button>
        </div>
      )}
    </div>
  );
}

function useRuntimeSession() {
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const controller = new AbortController();
    let eventSource: EventSource | null = null;

    fetch(apiUrl('/api/v1/health'), { credentials: 'include', signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<RuntimeHealthResponse>) : null))
      .then((data) => {
        if (controller.signal.aborted || data?.auto_shutdown !== true) return;
        eventSource = new EventSource(apiUrl('/api/v1/system/session'));
        eventSource.onerror = () => undefined;
      })
      .catch(() => undefined);

    return () => {
      controller.abort();
      eventSource?.close();
    };
  }, []);
}

export default function App() {
  useRuntimeSession();
  const inRouter = useInRouterContext();
  const content = (
    <MotionConfig reducedMotion="user">
      <AuthProvider><Routing /></AuthProvider>
    </MotionConfig>
  );
  if (!inRouter) {
    return <MemoryRouter>{content}</MemoryRouter>;
  }
  return content;
}
