import {
  ChevronRight,
  Database,
  Download,
  FileUp,
  History,
  House,
  LibraryBig,
  Plus,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { api, ApiError } from '../api/client';
import type { components } from '../api/types';

type BankDetail = components['schemas']['BankDetail'];
type ExamDetail = components['schemas']['ExamDetail'];
import {
  DEFAULT_APP_VERSION,
  downloadDatabaseBackup,
  fetchSystemStorage,
  fetchUpdateCheck,
  formatStorageBytes,
  type SystemStorageStatus,
  type UpdateCheckResponse,
} from '../api/system';
import { useAuth } from '../features/auth/AuthContext';
import { Brand } from './Brand';
import BrandMark from './BrandMark';
import ThemeToggle, { MoonIcon, SunIcon, toggleTheme, useTheme } from './ThemeToggle';
import {
  UpdateNotice,
  clearUpdateDismissedInSession,
  isUpdateDismissedInSession,
  parseUpdateCheckResponse,
} from './UpdateNotice';

export { Brand };

export const RAIL_STORAGE_KEY = 'triem-ngac-rail-collapsed';
export const BANK_BREADCRUMB_TITLE_CHANGED = 'triem-ngac-bank-breadcrumb-title-changed';
export const EXAM_BREADCRUMB_CHANGED = 'triem-ngac-exam-breadcrumb-changed';

export interface ExamBreadcrumbInfo {
  title: string;
  bankId: string;
  bankTitle: string;
}

interface ExamBreadcrumbEntry extends ExamBreadcrumbInfo {
  examId: string;
}

let currentBankBreadcrumb: { bankId: string; title: string } | null = null;
let currentExamBreadcrumb: ExamBreadcrumbEntry | null = null;

export function setBankBreadcrumbTitle(bankId: string, title: string | null) {
  const trimmed = title?.trim() ?? '';
  if (!bankId || !trimmed) {
    if (currentBankBreadcrumb && (!bankId || currentBankBreadcrumb.bankId === bankId)) {
      currentBankBreadcrumb = null;
      window.dispatchEvent(new Event(BANK_BREADCRUMB_TITLE_CHANGED));
    }
    return;
  }
  currentBankBreadcrumb = { bankId, title: trimmed };
  window.dispatchEvent(new Event(BANK_BREADCRUMB_TITLE_CHANGED));
}

function useBankBreadcrumbTitle(): { bankId: string; title: string } | null {
  const [entry, setEntry] = useState<{ bankId: string; title: string } | null>(
    () => currentBankBreadcrumb,
  );
  useEffect(() => {
    const sync = () => setEntry(currentBankBreadcrumb);
    window.addEventListener(BANK_BREADCRUMB_TITLE_CHANGED, sync);
    sync();
    return () => window.removeEventListener(BANK_BREADCRUMB_TITLE_CHANGED, sync);
  }, []);
  return entry;
}

export function setExamBreadcrumb(examId: string, info: ExamBreadcrumbInfo | null) {
  const title = info?.title.trim() ?? '';
  const bankId = info?.bankId.trim() ?? '';
  const bankTitle = info?.bankTitle.trim() ?? '';
  if (!examId || !title || !bankId) {
    if (currentExamBreadcrumb && (!examId || currentExamBreadcrumb.examId === examId)) {
      currentExamBreadcrumb = null;
      window.dispatchEvent(new Event(EXAM_BREADCRUMB_CHANGED));
    }
    return;
  }
  currentExamBreadcrumb = { examId, title, bankId, bankTitle };
  window.dispatchEvent(new Event(EXAM_BREADCRUMB_CHANGED));
}

function useExamBreadcrumb(): ExamBreadcrumbEntry | null {
  const [entry, setEntry] = useState<ExamBreadcrumbEntry | null>(() => currentExamBreadcrumb);
  useEffect(() => {
    const sync = () => setEntry(currentExamBreadcrumb);
    window.addEventListener(EXAM_BREADCRUMB_CHANGED, sync);
    sync();
    return () => window.removeEventListener(EXAM_BREADCRUMB_CHANGED, sync);
  }, []);
  return entry;
}

let lastRailHighlightTop: number | null = null;
let lastBottomBubbleX: number | null = null;

type ShellMode = 'app' | 'compact' | 'focus';
type MenuKind = 'create' | 'settings';
type MenuSource = 'rail' | 'bottom';

interface MenuState {
  kind: MenuKind;
  source: MenuSource;
  trigger: HTMLButtonElement;
}

type CrumbPart = [label: string, to: string | null];

const MOTION_EASE = [0.2, 0.8, 0.2, 1] as const;

function readRailCollapsed(): boolean {
  try {
    return localStorage.getItem(RAIL_STORAGE_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function resolveRouteMotionKey(pathname: string): string {
  const bankMatch = pathname.match(/^\/banks\/([^/]+)(?:\/(?:import|merge|undo|images|unclassified))?\/?$/);
  return bankMatch ? `bank-${bankMatch[1]}` : pathname;
}

function resolveActiveNav(pathname: string): 'home' | 'banks' | 'import' | 'attempts' | null {
  if (pathname === '/') return 'home';
  if (/^\/(banks|exams|imports\/)/.test(pathname) || pathname === '/banks') return 'banks';
  if (pathname === '/import') return 'import';
  if (pathname === '/my-attempts') return 'attempts';
  return null;
}

function buildBreadcrumbs(
  pathname: string,
  bankBreadcrumb?: { bankId: string; title: string } | null,
  examBreadcrumb?: ExamBreadcrumbEntry | null,
): CrumbPart[] {
  if (pathname === '/') return [['Trang chủ', null]];
  if (pathname === '/banks') return [['Trang chủ', '/'], ['Kho câu hỏi', null]];

  const bankExamsMatch = pathname.match(/^\/banks\/([^/]+)\/exams$/);
  if (bankExamsMatch) {
    const bankTitle =
      bankBreadcrumb && bankBreadcrumb.bankId === bankExamsMatch[1]
        ? bankBreadcrumb.title
        : 'Bộ câu hỏi';
    return [
      ['Trang chủ', '/'],
      ['Kho câu hỏi', '/banks'],
      [bankTitle, `/banks/${bankExamsMatch[1]}`],
      ['Đề thi', null],
    ];
  }

  const bankDetailMatch = pathname.match(/^\/banks\/([^/]+)$/);
  if (bankDetailMatch) {
    const bankTitle =
      bankBreadcrumb && bankBreadcrumb.bankId === bankDetailMatch[1]
        ? bankBreadcrumb.title
        : 'Chi tiết bộ câu hỏi';
    return [
      ['Trang chủ', '/'],
      ['Kho câu hỏi', '/banks'],
      [bankTitle, null],
    ];
  }

  const examAnalyticsMatch = pathname.match(/^\/exams\/([^/]+)\/analytics$/);
  if (examAnalyticsMatch) {
    const examId = examAnalyticsMatch[1];
    if (examBreadcrumb && examBreadcrumb.examId === examId) {
      return [
        ['Trang chủ', '/'],
        ['Kho câu hỏi', '/banks'],
        [examBreadcrumb.bankTitle || 'Bộ câu hỏi', `/banks/${examBreadcrumb.bankId}`],
        ['Đề thi', `/banks/${examBreadcrumb.bankId}/exams`],
        [examBreadcrumb.title, `/exams/${examId}`],
        ['Thống kê', null],
      ];
    }
    return [
      ['Trang chủ', '/'],
      ['Kho câu hỏi', '/banks'],
      ['Đề thi', `/exams/${examId}`],
      ['Thống kê', null],
    ];
  }

  const examDetailMatch = pathname.match(/^\/exams\/([^/]+)$/);
  if (examDetailMatch) {
    const examId = examDetailMatch[1];
    if (examBreadcrumb && examBreadcrumb.examId === examId) {
      return [
        ['Trang chủ', '/'],
        ['Kho câu hỏi', '/banks'],
        [examBreadcrumb.bankTitle || 'Bộ câu hỏi', `/banks/${examBreadcrumb.bankId}`],
        ['Đề thi', `/banks/${examBreadcrumb.bankId}/exams`],
        [examBreadcrumb.title, null],
      ];
    }
    return [
      ['Trang chủ', '/'],
      ['Kho câu hỏi', '/banks'],
      ['Đề thi', null],
    ];
  }

  if (pathname === '/import') return [['Trang chủ', '/'], ['Nhập tài liệu', null]];
  if (/^\/imports\/[^/]+$/.test(pathname)) {
    return [
      ['Trang chủ', '/'],
      ['Nhập tài liệu', '/import'],
      ['Tiến trình nhập', null],
    ];
  }

  if (pathname === '/my-attempts') return [['Trang chủ', '/'], ['Lịch sử', null]];
  if (pathname === '/login') return [['Trang chủ', '/'], ['Đăng nhập', null]];
  if (pathname === '/register') return [['Trang chủ', '/'], ['Đăng ký', null]];
  if (/^\/s\/[^/]+$/.test(pathname)) return [['Trang chủ', '/'], ['Mở đề', null]];
  if (/^\/attempts\/[^/]+\/result$/.test(pathname)) return [['Trang chủ', '/'], ['Kết quả', null]];
  if (/^\/attempts\/[^/]+$/.test(pathname)) return [['Trang chủ', '/'], ['Làm bài', null]];

  return [['Trang chủ', '/'], ['Triếm Ngặc', null]];
}

/* Lucian UX/UI Prompt #415 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#415 */
function Breadcrumbs({ pathname }: { pathname: string }) {
  const bankBreadcrumb = useBankBreadcrumbTitle();
  const examBreadcrumb = useExamBreadcrumb();
  const examAnalyticsMatch = pathname.match(/^\/exams\/([^/]+)\/analytics$/);
  const examAnalyticsId = examAnalyticsMatch?.[1] ?? '';

  useEffect(() => {
    if (!examAnalyticsId || currentExamBreadcrumb?.examId === examAnalyticsId) return;
    let active = true;
    api<ExamDetail>(`/api/v1/exams/${examAnalyticsId}`)
      .then(async (loadedExam) => {
        if (!active || !loadedExam?.id || !loadedExam?.title || !loadedExam?.bank_id) return;
        let bankTitle = '';
        try {
          const loadedBank = await api<BankDetail>(`/api/v1/banks/${loadedExam.bank_id}`);
          if (loadedBank?.title) bankTitle = loadedBank.title;
        } catch {
          // Bỏ qua im lặng nếu không tải được tên bộ câu hỏi
        }
        if (!active) return;
        setExamBreadcrumb(loadedExam.id, {
          title: loadedExam.title,
          bankId: loadedExam.bank_id,
          bankTitle,
        });
      })
      .catch(() => {
        // Bỏ qua im lặng để không ảnh hưởng luồng chính
      });
    return () => {
      active = false;
    };
  }, [examAnalyticsId]);

  const parts = useMemo(
    () => buildBreadcrumbs(pathname, bankBreadcrumb, examBreadcrumb),
    [pathname, bankBreadcrumb, examBreadcrumb],
  );
  const [compact, setCompact] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 768 : false));
  const [expanded, setExpanded] = useState(false);
  const [prevPath, setPrevPath] = useState(pathname);
  const firstMiddleLinkRef = useRef<HTMLAnchorElement>(null);

  if (pathname !== prevPath) {
    setPrevPath(pathname);
    setExpanded(false);
  }

  useLayoutEffect(() => {
    const check = () => {
      setCompact(window.innerWidth < 768);
    };
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  const hasMiddle = parts.length > 2;
  const middleParts = hasMiddle ? parts.slice(1, -1) : [];
  const lastPart = parts[parts.length - 1];
  const shouldCollapse = hasMiddle && (parts.length >= 4 || compact);
  const middleShut = shouldCollapse && !expanded;
  const moreShut = !shouldCollapse || expanded;

  function expandMiddle() {
    setExpanded(true);
    requestAnimationFrame(() => {
      firstMiddleLinkRef.current?.focus({ preventScroll: true });
    });
  }

  const sep = (
    <span className="u415-sep" aria-hidden="true">
      <ChevronRight size={10} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );

  return (
    <nav className="u415-bc" aria-label="Đường dẫn">
      <ol className="u415-ol">
        <li className="u415-li">
          <span>
            <span className="u415-in">
              {parts[0][1] ? (
                <Link className="u415-a hm" to={parts[0][1]} aria-label={parts[0][0]} title={parts[0][0]}>
                  <House size={16} strokeWidth={1.75} aria-hidden="true" />
                </Link>
              ) : (
                <span
                  className="u415-a hm is-current"
                  aria-current="page"
                  aria-label={parts[0][0]}
                  title={parts[0][0]}
                >
                  <House size={16} strokeWidth={1.75} aria-hidden="true" />
                </span>
              )}
            </span>
          </span>
        </li>

        {hasMiddle && (
          <li className={`u415-li${moreShut ? ' is-shut' : ''}`} inert={moreShut || undefined}>
            <span>
              <span className="u415-in">
                {sep}
                <button
                  type="button"
                  className="u415-more"
                  aria-expanded={expanded}
                  aria-label={`Hiện ${middleParts.length} bước đã ẩn`}
                  onClick={expandMiddle}
                >
                  …
                </button>
              </span>
            </span>
          </li>
        )}

        {middleParts.map(([label, to], idx) => (
          <li key={`${label}-${idx}`} className={`u415-li${middleShut ? ' is-shut' : ''}`} inert={middleShut || undefined}>
            <span>
              <span className="u415-in">
                {sep}
                {to ? (
                  <Link
                    ref={idx === 0 ? firstMiddleLinkRef : undefined}
                    className="u415-a"
                    to={to}
                    title={label}
                  >
                    {label}
                  </Link>
                ) : (
                  <span className="u415-a" title={label}>
                    {label}
                  </span>
                )}
              </span>
            </span>
          </li>
        ))}

        {parts.length > 1 && (
          <li className="u415-li">
            <span>
              <span className="u415-in">
                {sep}
                {lastPart[1] ? (
                  <Link className="u415-a" to={lastPart[1]} title={lastPart[0]}>
                    {lastPart[0]}
                  </Link>
                ) : (
                  <span className="u415-cur" aria-current="page" title={lastPart[0]}>
                    {lastPart[0]}
                  </span>
                )}
              </span>
            </span>
          </li>
        )}
      </ol>
    </nav>
  );
}

export function AppLayout({
  mode = 'app',
  children,
  footer,
}: {
  mode?: ShellMode;
  children: ReactNode;
  footer?: ReactNode;
}): React.JSX.Element {
  const auth = useAuth();
  const theme = useTheme();
  const location = useLocation();
  const activeNav = resolveActiveNav(location.pathname);

  const [collapsed, setCollapsed] = useState<boolean>(readRailCollapsed);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [storage, setStorage] = useState<SystemStorageStatus | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResponse | null>(null);
  const [updateVersion, setUpdateVersion] = useState<string>(DEFAULT_APP_VERSION);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateStatusMessage, setUpdateStatusMessage] = useState('');
  const [updateStatusTone, setUpdateStatusTone] = useState<'info' | 'ok' | 'warn'>('info');
  const [headerHidden, setHeaderHidden] = useState(false);

  const routeKey = location.pathname + location.search;
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);
  if (routeKey !== prevRouteKey) {
    setPrevRouteKey(routeKey);
    setMenu(null);
    setBackupError('');
    setUpdateStatusMessage('');
    setUpdateStatusTone('info');
    setHeaderHidden(false);
  }

  const headerRef = useRef<HTMLElement>(null);
  const lastScrollYRef = useRef(0);
  const upDeltaRef = useRef(0);

  const railLinksRef = useRef<HTMLElement>(null);
  const railMountedRef = useRef(false);
  const [railHighlightTop, setRailHighlightTop] = useState<number>(() =>
    mode === 'app' && lastRailHighlightTop !== null ? lastRailHighlightTop : 0,
  );

  const bottomNavRef = useRef<HTMLElement>(null);
  const bottomBubbleXRef = useRef<number | null>(mode === 'app' ? lastBottomBubbleX : null);
  const bottomFrameRef = useRef<number>(0);
  const [bubbleX, setBubbleX] = useState<string>(() =>
    mode === 'app' && lastBottomBubbleX !== null ? `${lastBottomBubbleX}px` : '10%',
  );

  const popoverRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLSpanElement>(null);

  const currentBankId = useMemo(() => {
    const match = location.pathname.match(/^\/banks\/([^/]+)/);
    return match ? match[1] : null;
  }, [location.pathname]);

  const closeMenu = useCallback((restoreFocus = true) => {
    setMenu((current) => {
      if (current && restoreFocus && current.trigger.isConnected) {
        requestAnimationFrame(() => {
          current.trigger.focus({ preventScroll: true });
        });
      }
      return null;
    });
  }, []);

  const handleNavLinkClick = useCallback(
    (to: string) => {
      if (location.pathname === to) {
        closeMenu(false);
      }
    },
    [location.pathname, closeMenu],
  );

  function toggleRail() {
    closeMenu(false);
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(RAIL_STORAGE_KEY, next ? 'collapsed' : 'open');
      } catch {
        /* bỏ qua khi storage bị chặn */
      }
      return next;
    });
  }

  function toggleMenu(kind: MenuKind, source: MenuSource, event: ReactMouseEvent<HTMLButtonElement>) {
    const trigger = event.currentTarget;
    setBackupError('');
    setUpdateStatusMessage('');
    setUpdateStatusTone('info');
    setMenu((current) => {
      if (current && current.kind === kind && current.source === source) {
        return null;
      }
      return { kind, source, trigger };
    });
  }

  useEffect(() => {
    if (menu?.kind !== 'settings') return;
    let active = true;
    setStorageLoading(true);
    setStorageError('');
    fetchSystemStorage()
      .then((data) => {
        if (!active) return;
        setStorage(data);
        auth.setAuthMode(data.auth_mode);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setStorageError(
          reason instanceof ApiError ? reason.message : 'Không tải được thông số dữ liệu.',
        );
      })
      .finally(() => {
        if (active) setStorageLoading(false);
      });
    return () => {
      active = false;
    };
  }, [menu?.kind, auth.setAuthMode]);

  useEffect(() => {
    if (mode !== 'app') return;
    let active = true;
    fetchUpdateCheck()
      .then((raw) => {
        if (!active) return;
        const data = parseUpdateCheckResponse(raw);
        if (!data) return;
        setUpdateInfo(data);
        setUpdateVersion(data.current_version);
        if (data.update_available && data.latest_version) {
          setDismissedUpdateVersion(
            isUpdateDismissedInSession(data.latest_version) ? data.latest_version : null,
          );
        }
      })
      .catch(() => {
        /* bỏ qua lỗi kiểm tra cập nhật khi offline hoặc server chưa hỗ trợ */
      });
    return () => {
      active = false;
    };
  }, [mode]);

  async function handleCheckUpdate() {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateStatusMessage('');
    setUpdateStatusTone('info');
    try {
      const raw = await fetchUpdateCheck({ force: true });
      const data = parseUpdateCheckResponse(raw);
      if (!data || data.checked_offline) {
        setUpdateStatusTone('warn');
        setUpdateStatusMessage('Không có kết nối mạng');
        return;
      }
      setUpdateInfo(data);
      setUpdateVersion(data.current_version);
      if (data.update_available && data.latest_version) {
        clearUpdateDismissedInSession(data.latest_version);
        setDismissedUpdateVersion(null);
        setUpdateStatusTone('ok');
        setUpdateStatusMessage(`Có bản mới v${data.latest_version}`);
      } else {
        setUpdateStatusTone('info');
        setUpdateStatusMessage('Đang dùng bản mới nhất');
      }
    } catch {
      setUpdateStatusTone('warn');
      setUpdateStatusMessage('Không có kết nối mạng');
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleDownloadBackup() {
    if (downloadingBackup) return;
    setDownloadingBackup(true);
    setBackupError('');
    try {
      await downloadDatabaseBackup();
    } catch (reason: unknown) {
      setBackupError(
        reason instanceof ApiError ? reason.message : 'Không thể tạo bản sao dữ liệu. Vui lòng thử lại.',
      );
    } finally {
      setDownloadingBackup(false);
    }
  }

  const isRailCreateOpen = menu?.kind === 'create' && menu.source === 'rail';
  const isBottomMenuOpen = menu?.source === 'bottom';
  const hasActiveBottomTab =
    activeNav === 'home' || activeNav === 'banks' || activeNav === 'import' || activeNav === 'attempts';

  // Sync Rail active highlight position (including smooth slide when mounting HomePage '/' <-> AppShell routes or opening rail Create menu)
  useLayoutEffect(() => {
    if (mode !== 'app') {
      lastRailHighlightTop = null;
      lastBottomBubbleX = null;
      railMountedRef.current = false;
      bottomBubbleXRef.current = null;
      return;
    }
    const container = railLinksRef.current;
    if (!container) return;
    const activeEl = isRailCreateOpen
      ? container.querySelector<HTMLElement>('button[aria-haspopup="menu"]')
      : container.querySelector<HTMLElement>('[aria-current="page"]');
    const target = activeEl ? activeEl.offsetTop : 0;

    if (!railMountedRef.current) {
      railMountedRef.current = true;
      if (lastRailHighlightTop === null || prefersReducedMotion() || lastRailHighlightTop === target) {
        lastRailHighlightTop = target;
        setRailHighlightTop(target);
        return;
      }
      const frame = requestAnimationFrame(() => {
        lastRailHighlightTop = target;
        setRailHighlightTop(target);
      });
      return () => cancelAnimationFrame(frame);
    }

    lastRailHighlightTop = target;
    setRailHighlightTop(target);
  }, [activeNav, collapsed, mode, isRailCreateOpen]);

  // Sync Bottom Bar bubble center with active icon or active bottom menu button getBoundingClientRect()
  useLayoutEffect(() => {
    if (mode !== 'app') return;
    const nav = bottomNavRef.current;
    if (!nav) return;

    const updateBubble = (instant: boolean) => {
      cancelAnimationFrame(bottomFrameRef.current);
      const activeEl =
        isBottomMenuOpen && menu
          ? menu.trigger
          : nav.querySelector<HTMLElement>('[aria-current="page"], [data-route-active="true"]');
      if (!activeEl || !nav.contains(activeEl)) return;

      const style = window.getComputedStyle(nav);
      const navRect = nav.getBoundingClientRect();
      const actRect = activeEl.getBoundingClientRect();

      if (style.display === 'none' || navRect.width <= 0 || actRect.width <= 0) {
        const fallbackMap: Record<'home' | 'banks' | 'import' | 'attempts', string> = {
          home: '10%',
          banks: '30%',
          import: '50%',
          attempts: '70%',
        };
        const fallbackX =
          isBottomMenuOpen && menu?.kind === 'create'
            ? '50%'
            : isBottomMenuOpen && menu?.kind === 'settings'
              ? '90%'
              : activeNav
                ? fallbackMap[activeNav]
                : '10%';
        bottomBubbleXRef.current = null;
        lastBottomBubbleX = null;
        setBubbleX(fallbackX);
        return;
      }

      const target = actRect.left - navRect.left + actRect.width / 2;
      const from = bottomBubbleXRef.current ?? target;
      if (instant || prefersReducedMotion() || Math.abs(target - from) < 0.3) {
        bottomBubbleXRef.current = target;
        lastBottomBubbleX = target;
        setBubbleX(`${target}px`);
        return;
      }

      const started = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - started) / 220);
        const eased = 1 - Math.pow(1 - t, 3);
        const current = from + (target - from) * eased;
        bottomBubbleXRef.current = current;
        lastBottomBubbleX = current;
        setBubbleX(`${current}px`);
        if (t < 1) {
          bottomFrameRef.current = requestAnimationFrame(step);
        } else {
          bottomBubbleXRef.current = target;
          lastBottomBubbleX = target;
          setBubbleX(`${target}px`);
        }
      };
      bottomFrameRef.current = requestAnimationFrame(step);
    };

    updateBubble(bottomBubbleXRef.current === null);
    const onResize = () => updateBubble(true);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(bottomFrameRef.current);
      window.removeEventListener('resize', onResize);
    };
  }, [activeNav, mode, isBottomMenuOpen, menu]);

  // Position Popover #408/#413 and focus first menuitem
  const moveHighlight = useCallback((item: HTMLElement | null, immediate = false) => {
    const pop = popoverRef.current;
    const hl = highlightRef.current;
    if (!pop || !hl) return;
    if (!item) {
      hl.style.opacity = '0';
      return;
    }
    const height = `${item.offsetHeight}px`;
    const transform = `translateY(${item.offsetTop - pop.clientTop}px)`;
    if (immediate || hl.style.opacity !== '1') {
      hl.style.transition = 'none';
      hl.style.height = height;
      hl.style.transform = transform;
      hl.style.opacity = '1';
      void hl.offsetHeight;
      hl.style.transition = '';
      return;
    }
    hl.style.opacity = '1';
    hl.style.height = height;
    hl.style.transform = transform;
  }, []);

  const positionPopover = useCallback(() => {
    const pop = popoverRef.current;
    if (!menu || !pop) return;

    const r = menu.trigger.getBoundingClientRect();
    const h = pop.offsetHeight || 180;
    const w = pop.offsetWidth || 280;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    let left = r.right - w;
    let top = r.bottom + 8;
    let origin = '100% 0';

    if (menu.source === 'rail') {
      const rail = menu.trigger.closest('.rail')?.getBoundingClientRect();
      left = (rail ? rail.right : r.right) + 10;
      top = menu.kind === 'settings' ? (rail ? rail.bottom : r.bottom) - h : r.top;
      origin = menu.kind === 'settings' ? '0 100%' : '0 12px';
    } else if (menu.source === 'bottom') {
      const bottomNav = menu.trigger.closest('.bottom-nav')?.getBoundingClientRect();
      left = r.left + r.width / 2 - w / 2;
      top = (bottomNav ? bottomNav.top - 33 : r.top) - h - 10;
      origin = '50% 100%';
    }

    left = Math.max(12, Math.min(left, Math.max(12, vw - w - 12)));
    top = Math.max(12, Math.min(top, Math.max(12, vh - h - 12)));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.transformOrigin = origin;
  }, [menu]);

  useLayoutEffect(() => {
    const pop = popoverRef.current;
    if (!menu || !pop) return;

    positionPopover();

    const items = Array.from(pop.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    items.forEach((node, index) => {
      node.tabIndex = index === 0 ? 0 : -1;
    });
    if (items[0]) {
      items[0].focus();
      moveHighlight(items[0], true);
    }
  }, [menu, positionPopover, moveHighlight]);

  useLayoutEffect(() => {
    if (!menu) return;
    const pop = popoverRef.current;

    const syncPopover = () => {
      positionPopover();
      if (menu.kind !== 'settings' || !pop) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        pop.contains(active) &&
        active.matches('[role="menuitem"]')
      ) {
        moveHighlight(active, true);
      } else {
        moveHighlight(null);
      }
    };

    syncPopover();

    if (!pop || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      syncPopover();
    });
    observer.observe(pop);
    return () => {
      observer.disconnect();
    };
  }, [
    menu,
    positionPopover,
    moveHighlight,
    storage,
    storageLoading,
    downloadingBackup,
    backupError,
    checkingUpdate,
    updateStatusMessage,
  ]);

  // Outside click, scroll, resize, Escape handling for Popover
  useEffect(() => {
    if (!menu) return;

    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        popoverRef.current?.contains(target) ||
        menu.trigger.contains(target) ||
        railLinksRef.current?.contains(target) ||
        bottomNavRef.current?.contains(target)
      ) {
        return;
      }
      closeMenu(false);
    };

    const onScroll = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        popoverRef.current &&
        (target === popoverRef.current || popoverRef.current.contains(target))
      ) {
        return;
      }
      closeMenu(false);
    };

    const onResize = () => closeMenu(false);

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onResize);
    };
  }, [menu, closeMenu]);

  // Smart Sticky Context Header: hide on scroll down past 24px, reveal immediately on upward scroll or route change
  useEffect(() => {
    if (mode === 'focus') return;
    lastScrollYRef.current = window.scrollY || 0;
    upDeltaRef.current = 0;
  }, [location.pathname, mode]);

  useEffect(() => {
    if (mode === 'focus') return;
    const onScroll = () => {
      const y = window.scrollY || 0;
      const deltaY = y - lastScrollYRef.current;
      lastScrollYRef.current = y;

      if (y <= 24) {
        upDeltaRef.current = 0;
        setHeaderHidden(false);
        return;
      }

      if (menu || headerRef.current?.contains(document.activeElement)) {
        upDeltaRef.current = 0;
        setHeaderHidden(false);
        return;
      }

      if (deltaY > 0) {
        upDeltaRef.current = 0;
        setHeaderHidden(true);
      } else if (deltaY < 0) {
        upDeltaRef.current += -deltaY;
        if (upDeltaRef.current > 6) {
          setHeaderHidden(false);
        }
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [mode, menu]);

  function onPopoverKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const pop = popoverRef.current;
    if (!pop) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeMenu(false);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

    const items = Array.from(pop.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    if (!items.length) return;
    event.preventDefault();
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    let nextIndex = 0;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    else if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + items.length) % items.length;
    else nextIndex = (currentIndex - 1 + items.length) % items.length;

    items.forEach((node, idx) => {
      node.tabIndex = idx === nextIndex ? 0 : -1;
    });
    items[nextIndex].focus();
    moveHighlight(items[nextIndex]);
  }

  const shellClass =
    mode === 'compact'
      ? 'shell-root compact-shell'
      : mode === 'focus'
        ? 'shell-root focus-shell'
        : `shell-root${collapsed ? ' rail-collapsed' : ''}`;

  return (
    <div className={shellClass}>
      <a className="skip" href="#noi-dung">
        Đến nội dung chính
      </a>

      {mode === 'app' && (
        <aside className="rail u040" aria-label="Điều hướng chính">
          <div className="rail-top">
            <Link className="rail-brand" to="/" aria-label="Triếm Ngặc · Trang chủ">
              <span className="brand-icon">
                <BrandMark />
              </span>
              <span className="rail-label">
                <strong>TRIẾM NGẶC</strong>
              </span>
            </Link>
          </div>

          <button
            type="button"
            className="rail-toggle"
            aria-label={collapsed ? 'Mở thanh điều hướng' : 'Thu thanh điều hướng'}
            aria-expanded={!collapsed}
            onClick={toggleRail}
          >
            <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <nav
            ref={railLinksRef}
            className="rail-links"
            aria-label="Không gian quản lý"
            data-menu-active={isRailCreateOpen ? 'create' : undefined}
          >
            <span
              className="rail-highlight"
              aria-hidden="true"
              style={{
                transform: `translateY(${railHighlightTop}px)`,
                opacity: activeNav || isRailCreateOpen ? 1 : 0,
              }}
            />
            <Link
              to="/"
              aria-current={activeNav === 'home' ? 'page' : undefined}
              title="Trang chủ"
              onClick={() => handleNavLinkClick('/')}
            >
              <span className="rail-icon-slot">
                <House size={21} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="rail-label">Trang chủ</span>
            </Link>
            <Link
              to="/banks"
              aria-current={activeNav === 'banks' ? 'page' : undefined}
              title="Kho câu hỏi"
              onClick={() => handleNavLinkClick('/banks')}
            >
              <span className="rail-icon-slot">
                <LibraryBig size={21} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="rail-label">Kho câu hỏi</span>
            </Link>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu?.kind === 'create' && menu.source === 'rail'}
              title="Tạo đề"
              onClick={(event) => toggleMenu('create', 'rail', event)}
            >
              <span className="rail-icon-slot">
                <Plus size={21} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="rail-label">Tạo đề</span>
            </button>
            <Link
              to="/import"
              aria-current={activeNav === 'import' ? 'page' : undefined}
              title="Nhập tài liệu"
              onClick={() => handleNavLinkClick('/import')}
            >
              <span className="rail-icon-slot">
                <FileUp size={21} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="rail-label">Nhập tài liệu</span>
            </Link>
            <Link
              to="/my-attempts"
              aria-current={activeNav === 'attempts' ? 'page' : undefined}
              title="Lịch sử"
              onClick={() => handleNavLinkClick('/my-attempts')}
            >
              <span className="rail-icon-slot">
                <History size={21} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="rail-label">Lịch sử</span>
            </Link>
          </nav>

          <div className="rail-bottom">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu?.kind === 'settings' && menu.source === 'rail'}
              title="Dữ liệu & Cài đặt"
              onClick={(event) => toggleMenu('settings', 'rail', event)}
            >
              <span className="settings-badge" aria-hidden="true">
                <Database size={17} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="rail-label">
                Dữ liệu &amp; Cài đặt
                <small className="session-label">
                  {storage?.database_dialect === 'postgresql' ? 'PostgreSQL · Cục bộ' : 'SQLite · Cục bộ'}
                </small>
              </span>
            </button>
          </div>
        </aside>
      )}

      <div className="app-main">
        {mode !== 'focus' && (
          <header
            ref={headerRef}
            id="context-header"
            className="context-header"
            data-hidden={headerHidden ? 'true' : undefined}
            onFocusCapture={() => setHeaderHidden(false)}
          >
            <div id="header-context" className="header-context">
              {mode === 'compact' && <Brand />}
              <Breadcrumbs pathname={location.pathname} />
            </div>
            <div className="header-tools">
              <ThemeToggle id="header-theme" />
            </div>
          </header>
        )}

        <main id="noi-dung" tabIndex={-1} className="page">
          <motion.div
            key={resolveRouteMotionKey(location.pathname)}
            className="page-enter"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: MOTION_EASE }}
          >
            {children}
            {footer}
          </motion.div>
        </main>
      </div>

      {mode === 'app' && (
        <nav
          ref={bottomNavRef}
          className="bottom-nav u041"
          aria-label="Điều hướng chính trên điện thoại"
          data-menu-active={isBottomMenuOpen ? 'true' : undefined}
          style={{ '--x': bubbleX } as CSSProperties}
        >
          <div className="bottom-shadow" aria-hidden="true" />
          <div className="bottom-surface" aria-hidden="true" />
          <div
            className="bottom-bubble"
            aria-hidden="true"
            style={{ visibility: hasActiveBottomTab || isBottomMenuOpen ? 'visible' : 'hidden' }}
          />
          <Link to="/" aria-current={activeNav === 'home' ? 'page' : undefined} onClick={() => handleNavLinkClick('/')}>
            <span>
              <House size={21} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span>Trang chủ</span>
          </Link>
          <Link
            to="/banks"
            aria-current={activeNav === 'banks' ? 'page' : undefined}
            onClick={() => handleNavLinkClick('/banks')}
          >
            <span>
              <LibraryBig size={21} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span>Kho câu hỏi</span>
          </Link>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu?.kind === 'create' && menu.source === 'bottom'}
            data-route-active={activeNav === 'import' ? 'true' : undefined}
            onClick={(event) => toggleMenu('create', 'bottom', event)}
          >
            <span>
              <Plus size={21} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span>Tạo đề</span>
          </button>
          <Link
            to="/my-attempts"
            aria-current={activeNav === 'attempts' ? 'page' : undefined}
            onClick={() => handleNavLinkClick('/my-attempts')}
          >
            <span>
              <History size={21} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span>Lịch sử</span>
          </Link>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu?.kind === 'settings' && menu.source === 'bottom'}
            onClick={(event) => toggleMenu('settings', 'bottom', event)}
          >
            <span>
              <Settings size={21} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span>Cài đặt</span>
          </button>
        </nav>
      )}

      {menu && (
        <motion.div
          ref={popoverRef}
          id="popover"
          className={`u413 u408${menu.kind === 'settings' ? ' settings-popover' : ''}`}
          role="menu"
          aria-label={menu.kind === 'create' ? 'Tạo nội dung' : 'Dữ liệu & Cài đặt'}
          onKeyDown={onPopoverKeyDown}
          onPointerLeave={() => {
            const pop = popoverRef.current;
            if (!pop) return;
            const active = document.activeElement;
            const hasFocusedItem =
              active instanceof HTMLElement &&
              pop.contains(active) &&
              active.matches('[role="menuitem"]');
            if (!hasFocusedItem) {
              moveHighlight(null);
            }
          }}
          initial={{
            opacity: 0,
            y: menu.kind === 'settings' && menu.source === 'rail' ? 6 : -6,
            scale: 0.97,
          }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.16, ease: MOTION_EASE }}
        >
          <span ref={highlightRef} className="moving-highlight" aria-hidden="true" />
          {menu.kind === 'settings' ? (
            <>
              <div className="settings-head">
                <span className="settings-status-row">
                  <span className="status-dot" aria-hidden="true" />
                  <strong>
                    {storage?.database_dialect === 'postgresql'
                      ? 'Lưu trữ · PostgreSQL'
                      : 'Lưu cục bộ · SQLite'}
                  </strong>
                </span>
                {storage?.database_file_name && (
                  <small className="settings-file">{storage.database_file_name}</small>
                )}
              </div>

              <div className="settings-stats-wrap">
                {storageLoading && !storage ? (
                  <p className="settings-note" role="status">
                    Đang tải thông số dữ liệu…
                  </p>
                ) : storage ? (
                  <dl className="settings-stats">
                    <div className="settings-stat">
                      <dt>Dung lượng DB</dt>
                      <dd>{formatStorageBytes(storage.database_size_bytes)}</dd>
                    </div>
                    <div className="settings-stat">
                      <dt>Bộ câu hỏi</dt>
                      <dd>{storage.banks_count}</dd>
                    </div>
                    <div className="settings-stat">
                      <dt>Câu hỏi</dt>
                      <dd>{storage.questions_count}</dd>
                    </div>
                    <div className="settings-stat">
                      <dt>Đề thi</dt>
                      <dd>{storage.exams_count}</dd>
                    </div>
                  </dl>
                ) : storageError ? (
                  <p className="settings-note error-inline" role="alert">
                    {storageError}
                  </p>
                ) : null}
              </div>

              <button
                type="button"
                className="menu-item"
                role="menuitem"
                disabled={downloadingBackup || (storage !== null && storage.database_dialect !== 'sqlite')}
                onClick={handleDownloadBackup}
                onFocus={(event) => moveHighlight(event.currentTarget)}
                onPointerEnter={(event) => moveHighlight(event.currentTarget)}
              >
                <Download size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {downloadingBackup ? 'Đang tạo bản sao…' : 'Tải bản sao dữ liệu (.db)'}
                  <small>
                    {storage && storage.database_dialect !== 'sqlite'
                      ? 'Chỉ hỗ trợ cơ sở dữ liệu SQLite'
                      : 'Lưu tệp sao lưu cơ sở dữ liệu'}
                  </small>
                </span>
              </button>

              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={(event) => toggleTheme(event.currentTarget)}
                onFocus={(event) => moveHighlight(event.currentTarget)}
                onPointerEnter={(event) => moveHighlight(event.currentTarget)}
              >
                {theme === 'dark' ? (
                  <MoonIcon />
                ) : (
                  <SunIcon />
                )}
                <span>
                  Giao diện: {theme === 'dark' ? 'Tối' : 'Sáng'}
                  <small>{theme === 'dark' ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}</small>
                </span>
              </button>

              <button
                type="button"
                className="menu-item"
                role="menuitem"
                disabled={checkingUpdate}
                onClick={handleCheckUpdate}
                onFocus={(event) => moveHighlight(event.currentTarget)}
                onPointerEnter={(event) => moveHighlight(event.currentTarget)}
              >
                <RefreshCw
                  size={18}
                  strokeWidth={1.75}
                  className={checkingUpdate ? 'reload-icon-spin' : undefined}
                  aria-hidden="true"
                />
                <span>
                  {checkingUpdate ? 'Đang kiểm tra cập nhật…' : 'Kiểm tra cập nhật'}
                  <small
                    className={
                      updateStatusTone === 'ok'
                        ? 'settings-update-status is-ok'
                        : updateStatusTone === 'warn'
                          ? 'settings-update-status is-warn'
                          : undefined
                    }
                    aria-live="polite"
                  >
                    {updateStatusMessage || `Phiên bản v${updateVersion}`}
                  </small>
                </span>
              </button>

              {backupError && (
                <p role="alert" className="error-inline settings-error">
                  {backupError}
                </p>
              )}
            </>
          ) : (
            <>
              <Link
                className="menu-item"
                role="menuitem"
                to="/import"
                onClick={() => handleNavLinkClick('/import')}
                onFocus={(event) => moveHighlight(event.currentTarget)}
                onPointerEnter={(event) => moveHighlight(event.currentTarget)}
              >
                <FileUp size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  Nhập tài liệu
                  <small>Tạo bộ câu hỏi từ PDF, DOCX, MD, TXT</small>
                </span>
              </Link>
              <Link
                className="menu-item"
                role="menuitem"
                to="/banks"
                onClick={() => handleNavLinkClick('/banks')}
                onFocus={(event) => moveHighlight(event.currentTarget)}
                onPointerEnter={(event) => moveHighlight(event.currentTarget)}
              >
                <LibraryBig size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  Kho câu hỏi
                  <small>Xem và quản lý các bộ câu hỏi</small>
                </span>
              </Link>
              {currentBankId && (
                <Link
                  className="menu-item"
                  role="menuitem"
                  to={`/banks/${currentBankId}/exams`}
                  onClick={() => handleNavLinkClick(`/banks/${currentBankId}/exams`)}
                  onFocus={(event) => moveHighlight(event.currentTarget)}
                  onPointerEnter={(event) => moveHighlight(event.currentTarget)}
                >
                  <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
                  <span>
                    Tạo đề thi từ bộ này
                    <small>Mở danh sách đề của bộ này</small>
                  </span>
                </Link>
              )}
            </>
          )}
        </motion.div>
      )}

      {mode === 'app' && (
        <UpdateNotice
          info={updateInfo}
          dismissedVersion={dismissedUpdateVersion}
          onDismiss={(version) => setDismissedUpdateVersion(version)}
        />
      )}
    </div>
  );
}

export function CompactShell({ children }: { children: ReactNode }) {
  return <AppLayout mode="compact">{children}</AppLayout>;
}

export function StandaloneLayout({ children }: { children: ReactNode }) {
  return <CompactShell>{children}</CompactShell>;
}

/** Layout cho màn làm bài Focus Mode: không có rail hoặc bottom bar. */
export function FocusLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/** Khung Focus Mode (#focus-actions đồng bộ --shell-max với .page). */
export function FocusShell({
  headerTask,
  focusActions,
  focusActionsClassName,
  children,
}: {
  headerTask?: ReactNode;
  focusActions?: ReactNode;
  focusActionsClassName?: string;
  children: ReactNode;
}) {
  const location = useLocation();
  return (
    <div className="shell-root focus-shell">
      <a className="skip" href="#noi-dung">
        Đến nội dung chính
      </a>
      <div className="app-main">
        <header id="context-header" className="context-header">
          <div id="header-context" className="header-context">
            <div id="header-task">{headerTask}</div>
          </div>
          <div className="header-tools">
            <ThemeToggle id="header-theme" />
          </div>
        </header>

        {focusActions && (
          <div
            id="focus-actions"
            className={
              focusActionsClassName ? `focus-actions ${focusActionsClassName}` : 'focus-actions'
            }
          >
            {focusActions}
          </div>
        )}

        <main id="noi-dung" tabIndex={-1} className="page">
          <motion.div
            key={resolveRouteMotionKey(location.pathname)}
            className="page-enter"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: MOTION_EASE }}
          >
            {children}
          </motion.div>
        </main>
      </div>
    </div>
  );
}

export default function AppShell() {
  return (
    <AppLayout mode="app">
      <Outlet />
    </AppLayout>
  );
}
