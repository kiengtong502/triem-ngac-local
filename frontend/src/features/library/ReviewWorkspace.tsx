import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crop,
  Edit3,
  FileText,
  Image as ImageIcon,
  Layers,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, createRequestId } from '../../api/client';
import type { components } from '../../api/types';
import { setBankBreadcrumbTitle } from '../../components/AppShell';
import Modal from '../../components/Modal';
import QuestionImages, { ownerImageUrl } from '../../components/QuestionImages';
import Select from '../../components/Select';
import ImportForm from '../imports/ImportForm';
import { useHorizontalPaginationPill } from '../../lib/useHorizontalPaginationPill';
import { usePaginationAnchor } from '../../lib/usePaginationAnchor';
import { useReloadFeedback } from '../../lib/useReloadFeedback';
import ImportedImageReview from '../imports/ImportedImageReview';
import type { PdfRegionTarget } from '../imports/PdfRegionPicker';
import MergeReview from '../imports/MergeReview';
import UnclassifiedPanel from '../imports/UnclassifiedPanel';
import UndoReview from '../imports/UndoReview';
import CleanPreview, { CHOICE_LETTERS, choiceContent } from './CleanPreview';
import { buildPageSlots } from './BankList';
import { buildExplanationImages, filterNonInlineImages } from './inlineImages';
import { formatQuestionIssueBadge } from './issueLabels';
import QuestionEditor, { type QuestionEditorSaveState } from './QuestionEditor';
import SourcePanel from './SourcePanel';
import { plainTextToRuns, runsToPlainText, TextRuns } from './TextRuns';

type BankDetail = components['schemas']['BankDetail'];
type ChapterDraft = components['schemas']['ChapterDraft'];
type CreateChapter = components['schemas']['CreateChapter'];
type CreateQuestion = components['schemas']['CreateQuestion'];
type ImportStatus = components['schemas']['ImportStatus'];
type QuestionDraft = components['schemas']['QuestionDraft'];
type QuestionPage = components['schemas']['QuestionPage'];
type QuestionPosition = components['schemas']['QuestionPosition'];
type SourceRef = components['schemas']['SourceRef'];
type UpdateBank = components['schemas']['UpdateBank'];
type UpdateChapter = components['schemas']['UpdateChapter'];
type UpdateQuestion = components['schemas']['UpdateQuestion'];

type WorkspaceTab = 'editor' | 'unclassified' | 'import' | 'merge' | 'undo';

const VALID_TABS: ReadonlySet<WorkspaceTab> = new Set([
  'editor',
  'unclassified',
  'import',
  'merge',
  'undo',
]);

function parseTabParam(raw: string | null): WorkspaceTab | null {
  if (!raw) return null;
  return VALID_TABS.has(raw as WorkspaceTab) ? (raw as WorkspaceTab) : null;
}

const ISSUE_FILTER_OPTIONS = [
  { value: '', label: 'Tất cả câu hỏi' },
  { value: '__any__', label: 'Tất cả câu cần kiểm tra' },
  { value: '__answered__', label: 'Đã có đáp án' },
  { value: 'missing_answer', label: 'Chưa có đáp án' },
  { value: 'format_review', label: 'Cần kiểm tra định dạng' },
  { value: 'choice_count_warning', label: 'Cảnh báo số lựa chọn' },
  { value: 'pdf_complex_math_suspected', label: 'Nghi có công thức toán khó đọc' },
] as const;

const VALID_ISSUE_FILTERS: ReadonlySet<string> = new Set(
  ISSUE_FILTER_OPTIONS.map((option) => option.value).filter(Boolean),
);

function parseIssueParam(raw: string | null): string {
  if (!raw) return '';
  return VALID_ISSUE_FILTERS.has(raw) ? raw : '';
}

const PAGE_SIZE = 50;
const SEARCH_INDEX_PAGE_SIZE = 100;
const MAX_SEARCH_SUGGESTIONS = 8;
const HIGHLIGHT_DURATION_MS = 2000;

export function parseQuestionNumberQuery(raw: string): number | null {
  const match = raw.trim().match(/^(?:câu\s*|#)?(\d+)$/i);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function getSourceNumber(question: QuestionDraft): string | null {
  const raw = question.source_number?.trim();
  return raw ? raw : null;
}

type QuestionSearchIndex = {
  key: string;
  items: QuestionDraft[];
};

type QuestionSearchSuggestion = {
  id: string;
  kind: 'jump' | 'match';
  questionId: string | null;
  position: number;
  listIndex: number;
  targetPage: number;
  targetOffset: number;
  label: string;
  snippet: string;
};

type PendingQuestionJump = {
  questionId: string | null;
  position: number;
  offset: number;
};

function buildQuestionSnippet(question: QuestionDraft, maxLen = 88): string {
  const text = runsToPlainText(question.stem).replace(/\s+/g, ' ').trim();
  if (!text) return '(Chưa có đề bài)';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function renderHighlightedText(text: string, needle: string) {
  if (!needle) return text;
  const lowerText = text.toLocaleLowerCase('vi');
  const lowerNeedle = needle.toLocaleLowerCase('vi');
  const idx = lowerText.indexOf(lowerNeedle);
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + needle.length)}</mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

const BANK_CONTENT_EASE = [0.22, 1, 0.36, 1] as const;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function OperationError({ message }: { message: string }) {
  const alertRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    alertRef.current?.focus();
  }, [message]);
  return (
    <p ref={alertRef} tabIndex={-1} role="alert" className="alert">
      {message}
    </p>
  );
}

function jobHasImageTray(job: ImportStatus): boolean {
  const counts = job.image_counts;
  if (counts) {
    const total =
      (counts.applied ?? 0) +
      (counts.pending ?? 0) +
      (counts.blocked ?? 0) +
      (counts.ignored ?? 0);
    if (total > 0) return true;
  } else if (job.filename && /\.(docx|pdf)$/i.test(job.filename)) {
    return true;
  }

  if (job.filename && /\.pdf$/i.test(job.filename)) return true;

  const discovery = job.image_discovery;
  if (discovery) {
    if (discovery.state === 'partial') return true;
    if (Array.isArray(discovery.issues) && discovery.issues.length > 0) return true;
    if (typeof discovery.additional_issues === 'number' && discovery.additional_issues > 0) {
      return true;
    }
  }
  return false;
}

function parseSafeReturnTo(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return null;
  return raw;
}

export default function ReviewWorkspace({ bankId: propBankId }: { bankId?: string }) {
  const params = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const bankId = propBankId ?? params.bankId ?? '';
  const requestedQuestionId = searchParams.get('questionId');
  const requestedReturnTo = parseSafeReturnTo(searchParams.get('returnTo'));
  const requestedTab = parseTabParam(searchParams.get('tab'));
  const requestedImportId = searchParams.get('importId') ?? '';
  const requestedIssue = parseIssueParam(searchParams.get('issue'));

  const [bank, setBank] = useState<BankDetail | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [bankTitle, setBankTitle] = useState('');
  const [bankTitleSaving, setBankTitleSaving] = useState(false);
  const [bankTitleError, setBankTitleError] = useState<string | null>(null);

  const [deleteBankOpen, setDeleteBankOpen] = useState(false);
  const [deletingBank, setDeletingBank] = useState(false);
  const [deleteBankError, setDeleteBankError] = useState<string | null>(null);

  const [questions, setQuestions] = useState<QuestionDraft[]>([]);
  const [totalQuestions, setTotalQuestions] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loadedQuestionsPageKey, setLoadedQuestionsPageKey] = useState(
    () => `${bankId ?? ''}::${requestedIssue}:0`,
  );
  const [chapterFilter, setChapterFilter] = useState<string>('');
  const [issueFilter, setIssueFilter] = useState<string>(requestedIssue);
  const prevRequestedIssueRef = useRef<string>(requestedIssue);
  const [questionSearch, setQuestionSearch] = useState('');
  const questionSearchInputRef = useRef<HTMLInputElement>(null);
  const questionSearchWrapRef = useRef<HTMLDivElement>(null);
  const [questionSuggestionsOpen, setQuestionSuggestionsOpen] = useState(false);
  const [questionSuggestionIndex, setQuestionSuggestionIndex] = useState(-1);
  const [searchIndex, setSearchIndex] = useState<QuestionSearchIndex | null>(null);
  const [searchIndexLoading, setSearchIndexLoading] = useState(false);
  const [highlightedQuestionId, setHighlightedQuestionId] = useState<string | null>(null);
  const pendingJumpRef = useRef<PendingQuestionJump | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const [jumpNonce, setJumpNonce] = useState(0);

  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(Boolean(requestedQuestionId));
  const [returnToPath, setReturnToPath] = useState<string | null>(requestedReturnTo);
  const [deepLinkedQuestion, setDeepLinkedQuestion] = useState<QuestionDraft | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorSaveState, setEditorSaveState] = useState<{
    saveState: QuestionEditorSaveState;
    imagePending: boolean;
  }>({ saveState: 'clean', imagePending: false });
  const editorSaveRef = useRef<(() => void) | null>(null);
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0);
  const [hasFormatReview, setHasFormatReview] = useState(false);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>(requestedTab ?? 'editor');
  const [sourceOpen, setSourceOpen] = useState(false);
  const [sourceRefsOverride, setSourceRefsOverride] = useState<SourceRef[] | undefined>(undefined);
  const [answerRefsOverride, setAnswerRefsOverride] = useState<SourceRef[] | undefined>(undefined);

  const [imagesOpen, setImagesOpen] = useState(false);
  const [imageJobs, setImageJobs] = useState<ImportStatus[]>([]);
  const [imageImportId, setImageImportId] = useState('');
  const [imageReloadEpoch, setImageReloadEpoch] = useState(0);
  const imageReloadFeedback = useReloadFeedback();
  const [pendingRegionTarget, setPendingRegionTarget] = useState<PdfRegionTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chapterError, setChapterError] = useState<string | null>(null);

  // More menu popover
  const [moreMenuTrigger, setMoreMenuTrigger] = useState<HTMLButtonElement | null>(null);
  const morePopoverRef = useRef<HTMLDivElement>(null);
  const moreHighlightRef = useRef<HTMLSpanElement>(null);

  // enterRegion animation on chapter / issue filter change (page switches animate on loaded data)
  const reducedMotion = useReducedMotion();
  const questionRegionRef = useRef<HTMLDivElement>(null);
  const paginationNavRef = useRef<HTMLElement>(null);
  const mainTabsNavRef = useRef<HTMLElement>(null);
  const subTabsNavRef = useRef<HTMLDivElement>(null);
  const mainTabKey =
    activeTab === 'editor' ? 'questions' : activeTab === 'unclassified' ? 'unclassified' : 'flow';
  const regionAnimRef = useRef<Animation | null>(null);
  const regionTriggerKey = `${chapterFilter}:${issueFilter}`;
  const prevRegionKeyRef = useRef<string>(regionTriggerKey);

  const { captureAnchor: captureQuestionAnchor } = usePaginationAnchor({
    navRef: paginationNavRef,
    dataKey: loadedQuestionsPageKey,
    resetKey: `${bankId ?? ''}:${activeTab}:${chapterFilter}:${issueFilter}`,
  });

  useHorizontalPaginationPill(
    paginationNavRef,
    Math.floor(offset / PAGE_SIZE) + 1,
    Boolean(reducedMotion),
  );
  useHorizontalPaginationPill(mainTabsNavRef, mainTabKey, Boolean(reducedMotion), {
    activeSelector: "button[aria-selected='true']",
    pillSelector: '.seg-indicator',
  });
  useHorizontalPaginationPill(subTabsNavRef, `${mainTabKey}:${activeTab}`, Boolean(reducedMotion), {
    activeSelector: "button[aria-selected='true']",
    pillSelector: '.seg-indicator',
  });

  // Chapter management
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState('');
  const [editingChapter, setEditingChapter] = useState<ChapterDraft | null>(null);
  const [chapterAnchor, setChapterAnchor] = useState<{ before_id?: string; after_id?: string }>({});
  const [structurePending, setStructurePending] = useState(false);
  const [structureError, setStructureError] = useState<string | null>(null);
  const [position, setPosition] = useState<QuestionPosition | null>(null);
  const [editorSession, setEditorSession] = useState(0);
  const [deletingQuestion, setDeletingQuestion] = useState<QuestionDraft | null>(null);
  const [deletingChapter, setDeletingChapter] = useState<{
    chapter: ChapterDraft;
    count: number;
  } | null>(null);
  const [chapterDeleteAction, setChapterDeleteAction] = useState<
    '' | 'empty_only' | 'move_questions' | 'delete_questions'
  >('');
  const [chapterDeleteTarget, setChapterDeleteTarget] = useState('');

  // Last operation id for quick Undo
  const [lastOperationId, setLastOperationId] = useState('');

  const loadBank = useCallback(async () => {
    if (!bankId) return;
    try {
      const data = await api<BankDetail>(`/api/v1/banks/${bankId}`);
      setBank(data);
      setBankTitle(data.title);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải thông tin bộ câu hỏi.');
    }
  }, [bankId]);

  const loadImports = useCallback(async () => {
    if (!bankId) return;
    try {
      const jobs = await api<ImportStatus[]>(`/api/v1/banks/${bankId}/imports`);
      if (Array.isArray(jobs)) {
        setImageJobs(jobs);
        setImageImportId((prev) => prev || jobs[0]?.id || '');
      }
    } catch {
      // Bỏ qua nếu chưa có lịch sử nhập hoặc môi trường test không mock /imports
    }
  }, [bankId]);

  useEffect(() => {
    void loadBank();
    void loadImports();
  }, [loadBank, loadImports]);

  useEffect(() => {
    if (!bankId || !bank || bank.id !== bankId) return;
    setBankBreadcrumbTitle(bankId, bank.title);
  }, [bank, bankId]);

  useEffect(() => {
    if (!bankId) return;
    return () => {
      setBankBreadcrumbTitle(bankId, null);
    };
  }, [bankId]);

  useEffect(() => {
    if (!imagesOpen) return;
    void loadImports();
  }, [imagesOpen, loadImports]);

  const loadQuestions = useCallback(async () => {
    if (!bankId) return;
    try {
      const search = new URLSearchParams();
      search.set('offset', String(offset));
      search.set('limit', String(PAGE_SIZE));
      if (chapterFilter) search.set('chapter_id', chapterFilter);
      if (issueFilter) search.set('issue_code', issueFilter);
      const page = await api<QuestionPage>(`/api/v1/banks/${bankId}/questions?${search.toString()}`);
      if (offset > 0 && offset >= page.total) {
        setOffset(Math.max(0, Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE));
        return;
      }
      setQuestions(page.items);
      setTotalQuestions(page.total);
      setLoadedQuestionsPageKey(`${bankId}:${chapterFilter}:${issueFilter}:${offset}`);
      if (requestedQuestionId) {
        setActiveTab('editor');
        setSelectedQuestionId(requestedQuestionId);
        setDrawerOpen(true);
        if (page.items.some((q) => q.id === requestedQuestionId)) {
          setDeepLinkedQuestion(null);
        } else {
          try {
            const direct = await api<QuestionDraft>(`/api/v1/questions/${requestedQuestionId}`);
            setDeepLinkedQuestion(direct);
          } catch {
            setDeepLinkedQuestion(null);
          }
        }
      } else {
        setDeepLinkedQuestion(null);
        setSelectedQuestionId((prev) => {
          if (prev && page.items.some((q) => q.id === prev)) return prev;
          return page.items[0]?.id ?? null;
        });
      }
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải danh sách câu hỏi.');
    }
  }, [bankId, offset, chapterFilter, issueFilter, requestedQuestionId]);

  useEffect(() => {
    if (requestedTab) {
      setActiveTab(requestedTab);
    }
  }, [requestedTab]);

  useEffect(() => {
    if (requestedReturnTo) {
      setReturnToPath(requestedReturnTo);
    }
  }, [requestedReturnTo]);

  useEffect(() => {
    if (prevRequestedIssueRef.current === requestedIssue) return;
    prevRequestedIssueRef.current = requestedIssue;
    setIssueFilter(requestedIssue);
    setOffset(0);
  }, [requestedIssue]);

  // Ctrl+K / Cmd+K shortcut to focus question search
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (activeTab !== 'editor') return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      const target = event.target as HTMLElement | null;
      if (target && target.matches('input, textarea, select, [contenteditable]')) return;
      if (drawerOpen || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      questionSearchInputRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [activeTab, drawerOpen]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  // enterRegion animation on chapter / issue / page change only
  useLayoutEffect(() => {
    if (prevRegionKeyRef.current === regionTriggerKey) return;
    prevRegionKeyRef.current = regionTriggerKey;
    if (activeTab !== 'editor') return;
    const target = questionRegionRef.current;
    if (!target || prefersReducedMotion() || typeof target.animate !== 'function') return;
    regionAnimRef.current?.cancel();
    const anim = target.animate(
      [
        { opacity: 0, transform: 'translateY(5px)' },
        { opacity: 1, transform: 'translateY(0px)' },
      ],
      { duration: 165, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    regionAnimRef.current = anim;
    anim.finished
      .then(() => {
        if (regionAnimRef.current === anim) regionAnimRef.current = null;
      })
      .catch(() => undefined);
  }, [regionTriggerKey]);

  const selectedQuestion =
    questions.find((q) => q.id === selectedQuestionId) ??
    (deepLinkedQuestion && deepLinkedQuestion.id === selectedQuestionId ? deepLinkedQuestion : null);

  const selectedQuestionListIdx = selectedQuestion
    ? questions.findIndex((q) => q.id === selectedQuestion.id)
    : -1;
  const selectedQuestionFallback =
    selectedQuestionListIdx >= 0
      ? offset + selectedQuestionListIdx + 1
      : position
        ? position.index + 1
        : '';
  const selectedQuestionNumber: number | string = selectedQuestion
    ? (getSourceNumber(selectedQuestion) ??
        selectedQuestion.bank_position ??
        selectedQuestionFallback)
    : '';
  const deletingQuestionListIdx = deletingQuestion
    ? questions.findIndex((q) => q.id === deletingQuestion.id)
    : -1;
  const deletingQuestionFallback =
    deletingQuestionListIdx >= 0
      ? offset + deletingQuestionListIdx + 1
      : position
        ? position.index + 1
        : null;
  const deletingQuestionNumber: number | string | null = deletingQuestion
    ? (getSourceNumber(deletingQuestion) ??
        deletingQuestion.bank_position ??
        deletingQuestionFallback)
    : null;

  useEffect(() => {
    let active = true;
    setPosition(null);
    if (selectedQuestionId) {
      void api<QuestionPosition>(`/api/v1/questions/${selectedQuestionId}/position`)
        .then((data) => {
          if (active) setPosition(data);
        })
        .catch(() => {
          if (active) setPosition(null);
        });
    }
    return () => {
      active = false;
    };
  }, [selectedQuestionId, bank?.revision]);

  const hasImageTray = useMemo(() => {
    if (imageJobs.some(jobHasImageTray)) return true;
    if (questions.some((q) => q.issues?.some((i) => i.code === 'pdf_complex_math_suspected'))) {
      return true;
    }
    if (!bank?.sources) return false;
    return bank.sources.some((src) => {
      if (src.kind === 'pdf') return true;
      const d = src.image_discovery;
      return Boolean(
        d &&
          (d.state === 'partial' ||
            (Array.isArray(d.issues) && d.issues.length > 0) ||
            (typeof d.additional_issues === 'number' && d.additional_issues > 0)),
      );
    });
  }, [imageJobs, bank?.sources, questions]);

  const chapterMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of bank?.chapters ?? []) {
      map.set(ch.id, ch.title);
    }
    return map;
  }, [bank?.chapters]);

  const parsedQuestionNumber = useMemo(
    () => parseQuestionNumberQuery(questionSearch),
    [questionSearch],
  );

  const searchIndexKey = `${bankId}:${chapterFilter}:${issueFilter}:${bank?.revision ?? 0}:${totalQuestions}`;
  const hasFullLocalPage = offset === 0 && totalQuestions <= questions.length;
  const isSearchIndexComplete =
    hasFullLocalPage || searchIndex?.key === searchIndexKey;
  const activeSearchItems = useMemo(() => {
    if (hasFullLocalPage) return questions;
    if (searchIndex?.key === searchIndexKey) return searchIndex.items;
    return questions;
  }, [hasFullLocalPage, questions, searchIndex, searchIndexKey]);

  // Lazy-fetch full list across all pages when user starts searching on multi-page banks
  useEffect(() => {
    if (!bankId || !questionSearch.trim() || totalQuestions === 0) {
      setSearchIndexLoading(false);
      return;
    }
    if (hasFullLocalPage || searchIndex?.key === searchIndexKey) {
      setSearchIndexLoading(false);
      return;
    }
    let cancelled = false;
    setSearchIndexLoading(true);
    void (async () => {
      try {
        const collected: QuestionDraft[] = [];
        let nextOffset = 0;
        let expectedTotal = totalQuestions;
        while (nextOffset < expectedTotal) {
          const search = new URLSearchParams();
          search.set('offset', String(nextOffset));
          search.set('limit', String(SEARCH_INDEX_PAGE_SIZE));
          if (chapterFilter) search.set('chapter_id', chapterFilter);
          if (issueFilter) search.set('issue_code', issueFilter);
          const page = await api<QuestionPage>(
            `/api/v1/banks/${bankId}/questions?${search.toString()}`,
          );
          if (cancelled) return;
          if (page.items.length === 0) break;
          collected.push(...page.items);
          expectedTotal = page.total;
          nextOffset += page.items.length;
        }
        if (!cancelled) {
          setSearchIndex({ key: searchIndexKey, items: collected });
        }
      } catch {
        // Fallback silently to current page items if lazy fetch fails
      } finally {
        if (!cancelled) {
          setSearchIndexLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    bankId,
    questionSearch,
    totalQuestions,
    hasFullLocalPage,
    searchIndex?.key,
    searchIndexKey,
    chapterFilter,
    issueFilter,
  ]);

  // Outside click closes question search suggestions dropdown
  useEffect(() => {
    if (!questionSuggestionsOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!questionSearchWrapRef.current?.contains(event.target as Node)) {
        setQuestionSuggestionsOpen(false);
        setQuestionSuggestionIndex(-1);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [questionSuggestionsOpen]);

  // Clean up highlight timer on unmount
  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // Scroll & highlight jumped question once target page is rendered
  useEffect(() => {
    const pending = pendingJumpRef.current;
    if (!pending || offset !== pending.offset) return;
    const matchedQuestion =
      (pending.questionId
        ? questions.find((q) => q.id === pending.questionId)
        : undefined) ??
      questions.find(
        (q, idx) => (q.bank_position ?? offset + idx + 1) === pending.position,
      );
    if (!matchedQuestion) return;
    pendingJumpRef.current = null;
    const card = questionRegionRef.current?.querySelector<HTMLElement>(
      `[data-question="${matchedQuestion.id}"]`,
    );
    card?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    setHighlightedQuestionId(matchedQuestion.id);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedQuestionId((prev) =>
        prev === matchedQuestion.id ? null : prev,
      );
      highlightTimerRef.current = null;
    }, HIGHLIGHT_DURATION_MS);
  }, [questions, offset, jumpNonce]);

  const searchSuggestions = useMemo<QuestionSearchSuggestion[]>(() => {
    const trimmed = questionSearch.trim();
    if (!trimmed) return [];
    const results: QuestionSearchSuggestion[] = [];
    const seenIds = new Set<string>();
    const hasFilter = Boolean(chapterFilter || issueFilter);
    const listOffsetBase = isSearchIndexComplete ? 0 : offset;
    const isMultiChapterAllView = !chapterFilter && (bank?.chapters.length ?? 0) >= 2;

    const pushSuggestion = (
      item: QuestionDraft,
      itemIndex: number,
      kind: 'jump' | 'match',
    ) => {
      if (seenIds.has(item.id) || results.length >= MAX_SEARCH_SUGGESTIONS) return;
      const listIndex = listOffsetBase + itemIndex;
      const pos = item.bank_position ?? listIndex + 1;
      const targetOffset = Math.floor(listIndex / PAGE_SIZE) * PAGE_SIZE;
      const targetPage = Math.floor(listIndex / PAGE_SIZE) + 1;
      const sourceNum = getSourceNumber(item);
      const displayNum = sourceNum ?? pos;
      const differsFromPos = sourceNum !== null && sourceNum !== String(pos);
      const chTitle =
        isMultiChapterAllView && differsFromPos && item.chapter_id
          ? chapterMap.get(item.chapter_id)
          : undefined;
      const contextParts: string[] = [];
      if (differsFromPos && isMultiChapterAllView) {
        contextParts.push(`#${pos}`);
        if (chTitle) contextParts.push(chTitle);
      }
      const contextSuffix = contextParts.length > 0 ? ` (${contextParts.join(' · ')})` : '';
      const prefix = kind === 'jump' ? 'Đi tới ' : '';
      seenIds.add(item.id);
      results.push({
        id: `${kind}-${item.id}`,
        kind,
        questionId: item.id,
        position: pos,
        listIndex,
        targetPage,
        targetOffset,
        label: `${prefix}Câu ${displayNum}${contextSuffix} · Trang ${targetPage}`,
        snippet: buildQuestionSnippet(item),
      });
    };

    if (parsedQuestionNumber !== null) {
      const n = parsedQuestionNumber;
      const numNeedle = String(n);

      // Priority 1: match source_number (already scoped to active chapter when filtered)
      for (let i = 0; i < activeSearchItems.length && results.length < MAX_SEARCH_SUGGESTIONS; i++) {
        if (getSourceNumber(activeSearchItems[i]) === numNeedle) {
          pushSuggestion(activeSearchItems[i], i, 'jump');
        }
      }

      // Priority 2: match bank_position
      for (let i = 0; i < activeSearchItems.length && results.length < MAX_SEARCH_SUGGESTIONS; i++) {
        if (activeSearchItems[i].bank_position === n) {
          pushSuggestion(activeSearchItems[i], i, 'jump');
        }
      }

      // Fallback positional jump when neither source_number nor bank_position matched
      if (results.length === 0) {
        let directIdx = -1;
        if (isSearchIndexComplete && n <= activeSearchItems.length) {
          directIdx = n - 1;
        } else if (!isSearchIndexComplete) {
          directIdx = activeSearchItems.findIndex(
            (item, i) => (item.bank_position ?? offset + i + 1) === n,
          );
        }

        if (directIdx >= 0) {
          pushSuggestion(activeSearchItems[directIdx], directIdx, 'jump');
        } else if (!hasFilter && n <= totalQuestions) {
          const listIndex = n - 1;
          const targetOffset = Math.floor(listIndex / PAGE_SIZE) * PAGE_SIZE;
          const targetPage = Math.floor(listIndex / PAGE_SIZE) + 1;
          results.push({
            id: `jump-pos-${n}`,
            kind: 'jump',
            questionId: null,
            position: n,
            listIndex,
            targetPage,
            targetOffset,
            label: `Đi tới Câu ${n} · Trang ${targetPage}`,
            snippet: searchIndexLoading ? 'Đang tải nội dung câu hỏi…' : '',
          });
        }
      }

      for (let i = 0; i < activeSearchItems.length && results.length < MAX_SEARCH_SUGGESTIONS; i++) {
        const item = activeSearchItems[i];
        if (seenIds.has(item.id)) continue;
        const stem = runsToPlainText(item.stem).toLocaleLowerCase('vi');
        const choiceMatch = item.choices.some((c) =>
          runsToPlainText(c.content).toLocaleLowerCase('vi').includes(numNeedle),
        );
        if (!stem.includes(numNeedle) && !choiceMatch) continue;
        pushSuggestion(item, i, 'match');
      }
      return results;
    }

    const needle = trimmed.toLocaleLowerCase('vi');
    for (let i = 0; i < activeSearchItems.length && results.length < MAX_SEARCH_SUGGESTIONS; i++) {
      const item = activeSearchItems[i];
      const stem = runsToPlainText(item.stem).toLocaleLowerCase('vi');
      const choiceMatch = item.choices.some((c) =>
        runsToPlainText(c.content).toLocaleLowerCase('vi').includes(needle),
      );
      if (!stem.includes(needle) && !choiceMatch) continue;
      pushSuggestion(item, i, 'match');
    }
    return results;
  }, [
    questionSearch,
    parsedQuestionNumber,
    activeSearchItems,
    isSearchIndexComplete,
    offset,
    chapterFilter,
    issueFilter,
    totalQuestions,
    searchIndexLoading,
    bank?.chapters.length,
    chapterMap,
  ]);

  function jumpToQuestion(target: QuestionSearchSuggestion) {
    if (!mayDiscard() || structurePending) return;
    setQuestionSuggestionsOpen(false);
    setQuestionSuggestionIndex(-1);
    setQuestionSearch('');
    pendingJumpRef.current = {
      questionId: target.questionId,
      position: target.position,
      offset: target.targetOffset,
    };
    setJumpNonce((n) => n + 1);
    if (offset !== target.targetOffset) {
      setOffset(target.targetOffset);
    }
  }

  function handleQuestionSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (
      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
      searchSuggestions.length > 0
    ) {
      event.preventDefault();
      setQuestionSuggestionsOpen(true);
      setQuestionSuggestionIndex((prev) => {
        if (prev < 0) return event.key === 'ArrowDown' ? 0 : searchSuggestions.length - 1;
        return (
          (prev + (event.key === 'ArrowDown' ? 1 : -1) + searchSuggestions.length) %
          searchSuggestions.length
        );
      });
      return;
    }
    if (event.key === 'Enter') {
      const chosen =
        questionSuggestionIndex >= 0 && searchSuggestions[questionSuggestionIndex]
          ? searchSuggestions[questionSuggestionIndex]
          : parsedQuestionNumber !== null && searchSuggestions[0]
            ? searchSuggestions[0]
            : null;
      if (chosen) {
        event.preventDefault();
        jumpToQuestion(chosen);
      }
      return;
    }
    if (event.key === 'Escape') {
      setQuestionSuggestionsOpen(false);
      setQuestionSuggestionIndex(-1);
    }
  }

  const visibleQuestions = useMemo(() => {
    const trimmed = questionSearch.trim();
    if (!trimmed || parsedQuestionNumber !== null) return questions;
    const needle = trimmed.toLocaleLowerCase('vi');
    return questions.filter((q) => {
      const stem = runsToPlainText(q.stem).toLocaleLowerCase('vi');
      const choiceMatch = q.choices.some((c) =>
        runsToPlainText(c.content).toLocaleLowerCase('vi').includes(needle),
      );
      return stem.includes(needle) || choiceMatch;
    });
  }, [questions, questionSearch, parsedQuestionNumber]);

  function mayDiscard(): boolean {
    return (
      !editorDirty ||
      window.confirm('Câu hỏi hiện tại có thay đổi chưa lưu. Bạn có chắc muốn bỏ thay đổi?')
    );
  }

  // More menu positioning & focus management
  const closeMoreMenu = useCallback(
    (restoreFocus = true) => {
      setMoreMenuTrigger((current) => {
        if (current && restoreFocus && current.isConnected) {
          requestAnimationFrame(() => current.focus({ preventScroll: true }));
        }
        return null;
      });
    },
    [],
  );

  const moveHighlight = useCallback((item: HTMLElement | null) => {
    const pop = morePopoverRef.current;
    const hl = moreHighlightRef.current;
    if (!pop || !hl) return;
    if (!item) {
      hl.style.opacity = '0';
      return;
    }
    hl.style.opacity = '1';
    hl.style.height = `${item.offsetHeight}px`;
    hl.style.transform = `translateY(${item.offsetTop - pop.clientTop}px)`;
  }, []);

  useLayoutEffect(() => {
    const pop = morePopoverRef.current;
    if (!moreMenuTrigger || !pop) return;
    const r = moreMenuTrigger.getBoundingClientRect();
    const h = pop.offsetHeight || 240;
    const w = pop.offsetWidth || 260;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    let left = r.right - w;
    let top = r.bottom + 8;
    let origin = '100% 0';
    if (top + h > vh - 12) {
      top = r.top - h - 8;
      origin = '100% 100%';
    }
    left = Math.max(12, Math.min(left, Math.max(12, vw - w - 12)));
    top = Math.max(12, Math.min(top, Math.max(12, vh - h - 12)));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.transformOrigin = origin;

    const items = Array.from(pop.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    items.forEach((node, idx) => {
      node.tabIndex = idx === 0 ? 0 : -1;
    });
    if (items[0]) {
      items[0].focus();
      moveHighlight(items[0]);
    }
  }, [moreMenuTrigger, moveHighlight]);

  useEffect(() => {
    if (!moreMenuTrigger) return;
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (morePopoverRef.current?.contains(target) || moreMenuTrigger.contains(target)) return;
      closeMoreMenu(false);
    };
    const onScroll = () => closeMoreMenu(false);
    const onResize = () => closeMoreMenu(false);
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onResize);
    };
  }, [moreMenuTrigger, closeMoreMenu]);

  function onMoreMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const pop = morePopoverRef.current;
    if (!pop) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMoreMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeMoreMenu(false);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(pop.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    if (!items.length) return;
    event.preventDefault();
    const idx = items.indexOf(document.activeElement as HTMLElement);
    const nextIdx =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (idx + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((node, i) => {
      node.tabIndex = i === nextIdx ? 0 : -1;
    });
    items[nextIdx].focus();
    moveHighlight(items[nextIdx]);
  }

  async function showStructureResult(
    questionId: string | null,
    targetChapterId = chapterFilter,
    savedDraft?: QuestionDraft,
  ) {
    const updated = await api<BankDetail>(`/api/v1/banks/${bankId}`);
    setBank(updated);
    setBankTitle(updated.title);
    let targetChapter = updated.chapters.some((c) => c.id === targetChapterId)
      ? targetChapterId
      : updated.chapters[0]?.id ?? '';
    let nextOffset = 0;
    let direct: QuestionDraft | null = null;
    if (questionId) {
      direct = savedDraft ?? (await api<QuestionDraft>(`/api/v1/questions/${questionId}`));
      const nextPosition = await api<QuestionPosition>(
        `/api/v1/questions/${questionId}/position`,
      );
      targetChapter = direct.chapter_id;
      nextOffset = Math.floor(nextPosition.index / PAGE_SIZE) * PAGE_SIZE;
      setPosition(nextPosition);
    }
    const search = new URLSearchParams({
      offset: String(nextOffset),
      limit: String(PAGE_SIZE),
    });
    if (targetChapter) search.set('chapter_id', targetChapter);
    const page = await api<QuestionPage>(`/api/v1/banks/${bankId}/questions?${search}`);
    const next = new URLSearchParams(searchParams);
    next.delete('questionId');
    setSearchParams(next, { replace: true });
    setChapterFilter(targetChapter);
    setIssueFilter('');
    setOffset(nextOffset);
    setQuestions(page.items);
    setTotalQuestions(page.total);
    setLoadedQuestionsPageKey(`${bankId}:${targetChapter}::${nextOffset}`);
    setDeepLinkedQuestion(direct);
    const resolvedId = questionId ?? page.items[0]?.id ?? null;
    setSelectedQuestionId(resolvedId);
    if (!resolvedId) {
      setDrawerOpen(false);
    }
    setEditorDirty(false);
    if (!savedDraft) setEditorSession((value) => value + 1);
    setPreviewRefreshKey((value) => value + 1);
  }

  async function moveQuestion(direction: 'up' | 'down') {
    if (!bank || !selectedQuestion || !mayDiscard() || structurePending) return;
    setStructurePending(true);
    setStructureError(null);
    try {
      await api(`/api/v1/questions/${selectedQuestion.id}/move`, {
        method: 'POST',
        body: JSON.stringify({ bank_revision: bank.revision, direction }),
      });
      await showStructureResult(selectedQuestion.id);
    } catch (err) {
      setStructureError(
        err instanceof ApiError ? err.message : 'Không thể di chuyển câu hỏi.',
      );
    } finally {
      setStructurePending(false);
    }
  }

  async function refreshQuestionsAfterCardDelete() {
    const updated = await api<BankDetail>(`/api/v1/banks/${bankId}`);
    setBank(updated);
    setBankTitle(updated.title);
    const buildSearch = (targetOffset: number) => {
      const search = new URLSearchParams({
        offset: String(targetOffset),
        limit: String(PAGE_SIZE),
      });
      if (chapterFilter) search.set('chapter_id', chapterFilter);
      if (issueFilter) search.set('issue_code', issueFilter);
      return search;
    };
    let nextOffset = offset;
    let page = await api<QuestionPage>(`/api/v1/banks/${bankId}/questions?${buildSearch(nextOffset)}`);
    if (nextOffset > 0 && nextOffset >= page.total) {
      nextOffset = Math.max(0, Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE);
      page = await api<QuestionPage>(`/api/v1/banks/${bankId}/questions?${buildSearch(nextOffset)}`);
    }
    setOffset(nextOffset);
    setQuestions(page.items);
    setTotalQuestions(page.total);
    setLoadedQuestionsPageKey(`${bankId}:${chapterFilter}:${issueFilter}:${nextOffset}`);
    setDeepLinkedQuestion(null);
    setSelectedQuestionId((prev) => {
      if (prev && page.items.some((q) => q.id === prev)) return prev;
      return page.items[0]?.id ?? null;
    });
    setEditorDirty(false);
    setPreviewRefreshKey((value) => value + 1);
  }

  async function deleteQuestion() {
    if (!bank || !deletingQuestion || structurePending) return;
    setStructurePending(true);
    setStructureError(null);
    try {
      const deletingFromDrawer = drawerOpen;
      const nextId = position?.next_id ?? position?.previous_id ?? null;
      await api(
        `/api/v1/questions/${deletingQuestion.id}?bank_revision=${bank.revision}&revision=${deletingQuestion.revision}`,
        { method: 'DELETE' },
      );
      setDeletingQuestion(null);
      if (deletingFromDrawer) {
        await showStructureResult(nextId, deletingQuestion.chapter_id);
      } else {
        await refreshQuestionsAfterCardDelete();
      }
    } catch (err) {
      setStructureError(err instanceof ApiError ? err.message : 'Không thể xóa câu hỏi.');
    } finally {
      setStructurePending(false);
    }
  }

  async function moveChapter(chapter: ChapterDraft, direction: 'up' | 'down') {
    if (!bank || !mayDiscard() || structurePending) return;
    setStructurePending(true);
    setChapterError(null);
    try {
      const updated = await api<BankDetail>(`/api/v1/chapters/${chapter.id}/move`, {
        method: 'POST',
        body: JSON.stringify({ bank_revision: bank.revision, direction }),
      });
      setBank(updated);
      await showStructureResult(selectedQuestionId);
    } catch (err) {
      setChapterError(err instanceof ApiError ? err.message : 'Không thể di chuyển chương.');
    } finally {
      setStructurePending(false);
    }
  }

  async function prepareChapterDelete(chapter: ChapterDraft) {
    if (!mayDiscard() || structurePending) return;
    setStructurePending(true);
    setChapterError(null);
    try {
      const page = await api<QuestionPage>(
        `/api/v1/banks/${bankId}/questions?chapter_id=${chapter.id}&limit=1`,
      );
      setDeletingChapter({ chapter, count: page.total });
      setChapterDeleteAction(page.total ? '' : 'empty_only');
      setChapterDeleteTarget('');
    } catch (err) {
      setChapterError(err instanceof ApiError ? err.message : 'Không thể tải chương.');
    } finally {
      setStructurePending(false);
    }
  }

  async function deleteChapter() {
    if (!bank || !deletingChapter || !chapterDeleteAction || structurePending) return;
    setStructurePending(true);
    setChapterError(null);
    try {
      const search = new URLSearchParams({
        bank_revision: String(bank.revision),
        action: chapterDeleteAction,
      });
      if (chapterDeleteAction === 'move_questions') {
        search.set('target_chapter_id', chapterDeleteTarget);
      }
      const selectedDeleted =
        selectedQuestion?.chapter_id === deletingChapter.chapter.id &&
        chapterDeleteAction !== 'move_questions';
      await api(`/api/v1/chapters/${deletingChapter.chapter.id}?${search}`, {
        method: 'DELETE',
      });
      setDeletingChapter(null);
      setEditingChapter(null);
      await showStructureResult(
        selectedDeleted ? null : selectedQuestionId,
        chapterDeleteTarget,
      );
    } catch (err) {
      setChapterError(err instanceof ApiError ? err.message : 'Không thể xóa chương.');
    } finally {
      setStructurePending(false);
    }
  }

  function updateIssueFilter(
    nextIssue: string,
    options?: { switchToQuestionsTab?: boolean },
  ) {
    if (!mayDiscard() || structurePending) return;
    const normalized = parseIssueParam(nextIssue);
    const shouldSwitchToQuestions = Boolean(options?.switchToQuestionsTab);
    if (shouldSwitchToQuestions && activeTab !== 'editor') {
      setDrawerOpen(false);
      setActiveTab('editor');
    }
    setIssueFilter(normalized);
    setQuestionSuggestionsOpen(false);
    setQuestionSuggestionIndex(-1);
    pendingJumpRef.current = null;
    setOffset(0);
    prevRequestedIssueRef.current = normalized;

    const next = new URLSearchParams(searchParams);
    if (normalized) {
      next.set('issue', normalized);
    } else {
      next.delete('issue');
    }
    if (shouldSwitchToQuestions) {
      next.delete('tab');
      next.delete('importId');
    }
    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, { replace: true });
    }
  }

  function handleSelectTab(nextTab: WorkspaceTab) {
    if (drawerOpen && !mayDiscard()) return;
    setDrawerOpen(false);
    setActiveTab(nextTab);
    if (nextTab !== 'editor') {
      setReturnToPath(null);
    }
    if (
      searchParams.has('tab') ||
      (nextTab !== 'merge' && searchParams.has('importId')) ||
      (nextTab !== 'editor' && searchParams.has('returnTo'))
    ) {
      const next = new URLSearchParams(searchParams);
      if (nextTab === 'editor') {
        next.delete('tab');
      } else {
        next.set('tab', nextTab);
        next.delete('returnTo');
      }
      if (nextTab !== 'merge') {
        next.delete('importId');
      }
      setSearchParams(next, { replace: true });
    }
  }

  function openQuestionDrawer(questionId: string) {
    if (structurePending) return;
    if (drawerOpen && questionId === selectedQuestionId) return;
    if (drawerOpen && editorDirty && !mayDiscard()) return;
    if (requestedQuestionId) {
      const next = new URLSearchParams(searchParams);
      next.delete('questionId');
      setSearchParams(next, { replace: true });
    }
    setDeepLinkedQuestion(null);
    setSelectedQuestionId(questionId);
    setHasFormatReview(false);
    setStructureError(null);
    setEditorSaveState({ saveState: 'clean', imagePending: false });
    setDrawerOpen(true);
  }

  function handleCloseDrawer() {
    if (structurePending) return;
    if (!mayDiscard()) return;
    setEditorDirty(false);
    setEditorSaveState({ saveState: 'clean', imagePending: false });
    setDrawerOpen(false);
    setReturnToPath(null);
    if (requestedQuestionId || searchParams.has('returnTo')) {
      const next = new URLSearchParams(searchParams);
      next.delete('questionId');
      next.delete('returnTo');
      setSearchParams(next, { replace: true });
    }
  }

  async function handleSaveBankTitle(event: FormEvent) {
    event.preventDefault();
    if (!bank || !bankTitle.trim()) {
      setBankTitleError('Vui lòng nhập tên bộ câu hỏi.');
      return;
    }
    setBankTitleSaving(true);
    setBankTitleError(null);
    try {
      const payload: UpdateBank = {
        title: bankTitle.trim(),
        revision: bank.revision,
      };
      const updated = await api<BankDetail>(`/api/v1/banks/${bank.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setBank(updated);
      setBankTitle(updated.title);
      setRenameOpen(false);
    } catch (err: unknown) {
      setBankTitleError(
        err instanceof ApiError ? err.message : 'Không thể lưu tên bộ câu hỏi.',
      );
    } finally {
      setBankTitleSaving(false);
    }
  }

  async function handleDeleteBank() {
    if (!bank || deletingBank) return;
    setDeletingBank(true);
    setDeleteBankError(null);
    try {
      await api<void>(`/api/v1/banks/${bank.id}`, { method: 'DELETE' });
      setDeleteBankOpen(false);
      navigate('/banks');
    } catch (err: unknown) {
      setDeleteBankError(
        err instanceof ApiError ? err.message : 'Không thể xóa bộ câu hỏi.',
      );
    } finally {
      setDeletingBank(false);
    }
  }

  async function handleCreateChapter(event: FormEvent) {
    event.preventDefault();
    setChapterError(null);
    if (!bank || structurePending) return;
    if (!newChapterTitle.trim()) {
      setChapterError('Vui lòng nhập tên chương.');
      return;
    }
    setStructurePending(true);
    try {
      const payload: CreateChapter = {
        bank_revision: bank.revision,
        title: newChapterTitle.trim(),
        ...chapterAnchor,
      };
      const updated = await api<BankDetail>(`/api/v1/banks/${bank.id}/chapters`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setBank(updated);
      setNewChapterTitle('');
      setChapterAnchor({});
      setChaptersOpen(false);
    } catch (err: unknown) {
      setChapterError(err instanceof ApiError ? err.message : 'Không thể tạo chương mới.');
    } finally {
      setStructurePending(false);
    }
  }

  async function handleSaveChapter(event: FormEvent) {
    event.preventDefault();
    setChapterError(null);
    if (!bank || !editingChapter) return;
    if (!editingChapter.title.trim()) {
      setChapterError('Vui lòng nhập tên chương.');
      return;
    }
    try {
      const payload: UpdateChapter = {
        bank_revision: bank.revision,
        title: editingChapter.title.trim(),
        order: editingChapter.order,
      };
      const updated = await api<BankDetail>(`/api/v1/chapters/${editingChapter.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setBank(updated);
      setEditingChapter(null);
    } catch (err: unknown) {
      setChapterError(err instanceof ApiError ? err.message : 'Không thể cập nhật chương.');
    }
  }

  async function handleCreateQuestion(anchor?: 'before_id' | 'after_id') {
    if (!bank || bank.chapters.length === 0 || structurePending || !mayDiscard()) return;
    setError(null);
    const targetChapter =
      anchor && selectedQuestion
        ? selectedQuestion.chapter_id
        : chapterFilter || bank.chapters[0].id;
    const choiceAId = createRequestId();
    const choiceBId = createRequestId();
    const payload: CreateQuestion = {
      bank_revision: bank.revision,
      ...(anchor && selectedQuestion ? { [anchor]: selectedQuestion.id } : {}),
      question: {
        id: createRequestId(),
        chapter_id: targetChapter,
        source_number: null,
        stem: plainTextToRuns('Câu hỏi mới'),
        choices: [
          { id: choiceAId, content: plainTextToRuns('Lựa chọn A'), source_refs: [] },
          { id: choiceBId, content: plainTextToRuns('Lựa chọn B'), source_refs: [] },
        ],
        choice_format_decisions: {},
        correct_choice_id: null,
        explanation: [],
        source_refs: [],
        answer_evidence: [],
        issues: [],
        revision: 1,
      },
    };
    setStructurePending(true);
    setStructureError(null);
    try {
      const created = await api<QuestionDraft>(`/api/v1/banks/${bank.id}/questions`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await showStructureResult(created.id);
      setDrawerOpen(true);
    } catch (err: unknown) {
      setStructureError(
        err instanceof ApiError ? err.message : 'Không thể tạo câu hỏi thủ công.',
      );
    } finally {
      setStructurePending(false);
    }
  }

  function toggleMoreMenu(event: ReactMouseEvent<HTMLButtonElement>) {
    const trigger = event.currentTarget;
    setMoreMenuTrigger((prev) => (prev ? null : trigger));
  }

  function openSourceForQuestion(q?: QuestionDraft | null) {
    setSourceRefsOverride(q?.source_refs);
    setAnswerRefsOverride(q?.answer_source_refs);
    setSourceOpen(true);
  }

  function getMathWarning(q?: QuestionDraft | null) {
    if (!q?.issues?.length) return null;
    const issue = q.issues.find((i) => i.code === 'pdf_complex_math_suspected');
    if (!issue) return null;
    const ref =
      issue.source_refs?.find((r) => r.page != null) ??
      issue.source_refs?.[0] ??
      q.source_refs?.find((r) => r.page != null) ??
      null;
    const page = typeof ref?.page === 'number' && ref.page >= 1 ? ref.page : null;
    const bbox =
      Array.isArray(ref?.bbox) &&
      ref.bbox.length === 4 &&
      ref.bbox.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? (ref.bbox as [number, number, number, number])
        : null;
    return { issue, page, bbox, documentId: ref?.document_id ?? null };
  }

  function openPdfRegionForQuestion(q: QuestionDraft) {
    const warning = getMathWarning(q);
    if (!warning) return;
    const matchedSource = warning.documentId
      ? bank?.sources?.find((s) => s.id === warning.documentId)
      : undefined;
    const matchedJob =
      (matchedSource &&
        imageJobs.find(
          (j) => j.filename === matchedSource.filename && j.role === matchedSource.role,
        )) ??
      (matchedSource && imageJobs.find((j) => j.filename === matchedSource.filename)) ??
      imageJobs.find((j) => Boolean(j.filename && /\.pdf$/i.test(j.filename))) ??
      imageJobs[0];
    if (matchedJob) {
      setImageImportId(matchedJob.id);
    }
    setPendingRegionTarget({
      page: warning.page ?? 1,
      bbox: warning.bbox,
      nonce: Date.now(),
    });
    setImagesOpen(true);
  }

  const selectedMathWarning = getMathWarning(selectedQuestion);

  function handleQuestionSaved(updated: QuestionDraft) {
    setQuestions((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
    setDeepLinkedQuestion((prev) => (prev && prev.id === updated.id ? updated : prev));
    setPreviewRefreshKey((k) => k + 1);
    if (returnToPath) {
      const target = returnToPath;
      setReturnToPath(null);
      navigate(target);
      return;
    }
    if (selectedQuestion && updated.chapter_id !== selectedQuestion.chapter_id) {
      void showStructureResult(updated.id, updated.chapter_id, updated).catch((err) =>
        setStructureError(
          err instanceof ApiError ? err.message : 'Không thể tải vị trí câu hỏi.',
        ),
      );
    } else {
      void loadBank();
    }
  }

  async function dismissMathWarning() {
    if (!selectedQuestion || editorDirty || structurePending) return;
    setStructurePending(true);
    setStructureError(null);
    try {
      const payload: UpdateQuestion = {
        revision: selectedQuestion.revision,
        question: {
          ...selectedQuestion,
          issues: (selectedQuestion.issues ?? []).filter(
            (i) => i.code !== 'pdf_complex_math_suspected',
          ),
        },
      };
      const updated = await api<QuestionDraft>(`/api/v1/questions/${selectedQuestion.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      handleQuestionSaved(updated);
      if (!returnToPath) {
        setEditorSession((value) => value + 1);
      }
    } catch (err: unknown) {
      setStructureError(
        err instanceof ApiError
          ? err.message
          : 'Không thể cập nhật trạng thái kiểm tra câu hỏi.',
      );
    } finally {
      setStructurePending(false);
    }
  }

  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(totalQuestions / PAGE_SIZE));
  const questionPageSlots = buildPageSlots(currentPage, totalPages);

  const view: 'questions' | 'flow' | 'unclassified' =
    activeTab === 'editor' ? 'questions' : activeTab === 'unclassified' ? 'unclassified' : 'flow';

  const FLOW_STEPS: { id: WorkspaceTab; label: string }[] = [
    { id: 'import', label: 'Nhập thêm tệp' },
    { id: 'merge', label: 'Ghép đáp án' },
    { id: 'undo', label: 'Hoàn tác ghép' },
  ];

  const isFiltered = Boolean(
    (questionSearch.trim() && parsedQuestionNumber === null) || chapterFilter || issueFilter,
  );

  return (
    <div className="stack">
      {/* Header gọn theo prototype */}
      <header className="bank-head">
        <div>
          <h1>{bank ? bank.title : 'Đang tải bộ câu hỏi…'}</h1>
          {bank && (
            <div className="bank-head-meta muted tabular">
              <span>
                {bank.question_count} câu · {bank.chapters.length} chương
              </span>
              {bank.issue_count > 0 && (
                <button
                  type="button"
                  className="badge badge-warn tabular bank-head-issue-pill"
                  aria-pressed={issueFilter === '__any__'}
                  disabled={structurePending}
                  onClick={() =>
                    updateIssueFilter(issueFilter === '__any__' ? '' : '__any__', {
                      switchToQuestionsTab: true,
                    })
                  }
                >
                  <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                  <span>{bank.issue_count} câu cần kiểm tra</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="actions">
          <Link to={`/banks/${bankId}/exams`} className="btn btn-primary">
            Tạo đề thi
          </Link>
          <button
            type="button"
            className="btn"
            aria-haspopup="menu"
            aria-expanded={Boolean(moreMenuTrigger)}
            onClick={toggleMoreMenu}
          >
            Thêm
            <ChevronDown size={15} strokeWidth={1.75} className="chevron" aria-hidden="true" />
          </button>
        </div>
      </header>

      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
        </div>
      )}

      {/* Popover menu "Thêm ▾" */}
      {moreMenuTrigger && (
        <div
          ref={morePopoverRef}
          id="popover"
          className="u413"
          role="menu"
          aria-label="Thao tác bộ câu hỏi"
          onKeyDown={onMoreMenuKeyDown}
        >
          <span ref={moreHighlightRef} className="moving-highlight" aria-hidden="true" />
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              closeMoreMenu(false);
              setBankTitleError(null);
              setBankTitle(bank?.title ?? '');
              setRenameOpen(true);
            }}
            onFocus={(e) => moveHighlight(e.currentTarget)}
            onPointerEnter={(e) => moveHighlight(e.currentTarget)}
          >
            <Edit3 size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Đổi tên bộ</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              closeMoreMenu(false);
              setChapterError(null);
              setChaptersOpen(true);
            }}
            onFocus={(e) => moveHighlight(e.currentTarget)}
            onPointerEnter={(e) => moveHighlight(e.currentTarget)}
          >
            <Layers size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Quản lý chương</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              closeMoreMenu(false);
              openSourceForQuestion(selectedQuestion);
            }}
            onFocus={(e) => moveHighlight(e.currentTarget)}
            onPointerEnter={(e) => moveHighlight(e.currentTarget)}
          >
            <FileText size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Mở tài liệu gốc</span>
          </button>
          <button
            type="button"
            className="menu-item danger"
            role="menuitem"
            onClick={() => {
              closeMoreMenu(false);
              setDeleteBankError(null);
              setDeleteBankOpen(true);
            }}
            onFocus={(e) => moveHighlight(e.currentTarget)}
            onPointerEnter={(e) => moveHighlight(e.currentTarget)}
          >
            <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Xóa bộ câu hỏi</span>
          </button>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="bank-tabs-row">
        <nav ref={mainTabsNavRef} className="bank-tabs" role="tablist" aria-label="Khu vực làm việc">
          <button
            type="button"
            role="tab"
            className="seg-btn"
            aria-selected={view === 'questions'}
            onClick={() => handleSelectTab('editor')}
          >
            {view === 'questions' && (
              <span className="seg-indicator seg-indicator-pill" aria-hidden="true" />
            )}
            <span className="seg-label">Câu hỏi</span>
          </button>
          <button
            type="button"
            role="tab"
            className="seg-btn"
            aria-selected={view === 'flow'}
            onClick={() => handleSelectTab(view === 'flow' ? activeTab : 'import')}
          >
            {view === 'flow' && (
              <span className="seg-indicator seg-indicator-pill" aria-hidden="true" />
            )}
            <span className="seg-label">Nhập &amp; Ghép đáp án</span>
          </button>
          <button
            type="button"
            role="tab"
            className="seg-btn"
            aria-selected={view === 'unclassified'}
            onClick={() => handleSelectTab('unclassified')}
          >
            {view === 'unclassified' && (
              <span className="seg-indicator seg-indicator-pill" aria-hidden="true" />
            )}
            <span className="seg-label">Chưa phân loại</span>
          </button>
        </nav>
        {hasImageTray && (
          <button
            type="button"
            className="btn bank-tabs-action"
            aria-expanded={imagesOpen}
            onClick={() => setImagesOpen((v) => !v)}
          >
            <ImageIcon size={16} strokeWidth={1.75} aria-hidden="true" />
            {imagesOpen ? 'Đóng khay ảnh' : 'Ảnh từ tài liệu'}
          </button>
        )}
      </div>

      {/* Inline image tray when drawer is closed (when drawer is open, tray renders inside drawer so editor never unmounts) */}
      <AnimatePresence initial={false}>
        {imagesOpen && !drawerOpen && (
          <motion.div
            key="inline-image-tray"
            initial={reducedMotion ? false : { opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
            transition={{ duration: reducedMotion ? 0 : 0.2, ease: BANK_CONTENT_EASE }}
          >
            <aside className="surface stack" aria-label="Khay kiểm tra ảnh">
              <div className="section-head" style={{ margin: 0 }}>
                <div>
                  <h2>Ảnh từ tài liệu</h2>
                </div>
                {imageJobs.length > 0 && imageImportId && (
                  <button
                    type="button"
                    className="btn"
                    aria-busy={imageReloadFeedback.isReloading || undefined}
                    title="Tải lại trạng thái và phiên bản"
                    onClick={() => {
                      imageReloadFeedback.start();
                      setImageReloadEpoch((n) => n + 1);
                    }}
                  >
                    <RefreshCw
                      size={15}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className={imageReloadFeedback.isReloading ? 'reload-icon-spin' : undefined}
                    />
                    {imageReloadFeedback.label}
                  </button>
                )}
              </div>
              {imageJobs.length > 0 ? (
                <>
                  <label className="field" style={{ maxWidth: 360 }}>
                    Nguồn nhập
                    <Select
                      className="select"
                      value={imageImportId}
                      onChange={(value) => setImageImportId(value)}
                      options={imageJobs.map((j) => ({
                        value: j.id,
                        label: j.filename ?? 'Tệp đã nhập',
                      }))}
                    />
                  </label>
                  {imageImportId && (
                    <ImportedImageReview
                      key={imageImportId}
                      bankId={bankId}
                      importId={imageImportId}
                      dirty={editorDirty}
                      initialRegionTarget={pendingRegionTarget}
                      hideHeading
                      externalEpoch={imageReloadEpoch}
                      hideReloadButton
                      onReloadComplete={imageReloadFeedback.finish}
                    />
                  )}
                </>
              ) : (
                <p className="muted" style={{ margin: 0 }}>
                  Chưa có tài liệu nào được nhập vào bộ này.
                </p>
              )}
            </aside>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Region content */}
      <section id="bank-pane" aria-label="Nội dung bộ câu hỏi">
        {view === 'questions' && (
          <motion.div
            key="editor"
            className="stack"
            initial={reducedMotion ? false : { opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reducedMotion ? 0 : 0.18, ease: BANK_CONTENT_EASE }}
          >
            <div className="question-tools">
              <div className="actions question-tools-filters">
                <div ref={questionSearchWrapRef} className="question-search-wrap">
                  <div className="search-box">
                    <Search size={16} strokeWidth={1.75} aria-hidden="true" />
                    <input
                      ref={questionSearchInputRef}
                      id="question-search"
                      role="combobox"
                      aria-expanded={questionSuggestionsOpen && Boolean(questionSearch.trim())}
                      aria-controls="question-search-suggestions"
                      aria-autocomplete="list"
                      aria-activedescendant={
                        questionSuggestionsOpen &&
                        questionSuggestionIndex >= 0 &&
                        searchSuggestions[questionSuggestionIndex]
                          ? `q-suggestion-${searchSuggestions[questionSuggestionIndex].id}`
                          : undefined
                      }
                      autoComplete="off"
                      aria-label="Tìm câu hỏi trong bộ"
                      placeholder="Tìm nội dung hoặc số câu…"
                      value={questionSearch}
                      onFocus={() => {
                        if (questionSearch.trim()) setQuestionSuggestionsOpen(true);
                      }}
                      onChange={(e) => {
                        const nextValue = e.target.value;
                        setQuestionSearch(nextValue);
                        const hasText = Boolean(nextValue.trim());
                        setQuestionSuggestionsOpen(hasText);
                        setQuestionSuggestionIndex(
                          hasText && parseQuestionNumberQuery(nextValue) !== null ? 0 : -1,
                        );
                      }}
                      onKeyDown={handleQuestionSearchKeyDown}
                    />
                    {questionSearch ? (
                      <button
                        type="button"
                        className="search-clear"
                        aria-label="Xóa tìm kiếm câu hỏi"
                        onClick={() => {
                          setQuestionSearch('');
                          setQuestionSuggestionsOpen(false);
                          setQuestionSuggestionIndex(-1);
                          questionSearchInputRef.current?.focus();
                        }}
                      >
                        <X size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    ) : (
                      <kbd className="kbd">Ctrl K</kbd>
                    )}
                  </div>

                  {questionSuggestionsOpen && questionSearch.trim() && (
                    <div
                      id="question-search-suggestions"
                      className="search-results question-search-results"
                      role="listbox"
                      aria-label="Gợi ý câu hỏi"
                    >
                      {searchSuggestions.length > 0 ? (
                        searchSuggestions.map((item, idx) => {
                          const highlightNeedle =
                            parsedQuestionNumber !== null
                              ? item.kind === 'match'
                                ? String(parsedQuestionNumber)
                                : ''
                              : questionSearch.trim();
                          return (
                            <div
                              key={item.id}
                              id={`q-suggestion-${item.id}`}
                              role="option"
                              className="search-option q-search-option"
                              aria-selected={idx === questionSuggestionIndex}
                              onPointerEnter={() => setQuestionSuggestionIndex(idx)}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => jumpToQuestion(item)}
                            >
                              <div className="q-search-option-body">
                                <span className="q-search-option-title tabular">
                                  {item.label}
                                </span>
                                {item.snippet && (
                                  <span className="q-search-option-snippet">
                                    {renderHighlightedText(item.snippet, highlightNeedle)}
                                  </span>
                                )}
                              </div>
                              <kbd>↵</kbd>
                            </div>
                          );
                        })
                      ) : (
                        <div className="q-search-empty">
                          {searchIndexLoading
                            ? 'Đang tải danh sách câu hỏi…'
                            : 'Không tìm thấy câu hỏi phù hợp.'}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <Select
                  id="question-chapter"
                  className="select question-chapter-select"
                  aria-label="Lọc theo chương"
                  value={chapterFilter}
                  onChange={(value) => {
                    if (!mayDiscard() || structurePending) return;
                    setChapterFilter(value);
                    setQuestionSuggestionsOpen(false);
                    setQuestionSuggestionIndex(-1);
                    pendingJumpRef.current = null;
                    setOffset(0);
                  }}
                  options={[
                    { value: '', label: 'Tất cả chương' },
                    ...(bank?.chapters.map((chapter) => ({
                      value: chapter.id,
                      label: `${chapter.order}. ${chapter.title}`,
                    })) ?? []),
                  ]}
                />

                <Select
                  id="issue-filter"
                  className="select question-issue-select"
                  aria-label="Lọc theo lỗi cần kiểm tra"
                  value={issueFilter}
                  onChange={(value) => updateIssueFilter(value)}
                  options={[...ISSUE_FILTER_OPTIONS]}
                />
              </div>

              <div className="actions question-tools-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!bank || bank.chapters.length === 0 || structurePending}
                  onClick={() => void handleCreateQuestion()}
                >
                  <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                  Thêm câu hỏi mới
                </button>
              </div>
            </div>

            <div ref={questionRegionRef} className="stack">
            {structureError && !drawerOpen && !deletingQuestion && (
              <OperationError message={structureError} />
            )}

            <p className="field-hint tabular" style={{ margin: 0 }}>
              {visibleQuestions.length === totalQuestions
                ? `${totalQuestions} câu`
                : `${visibleQuestions.length} / ${totalQuestions} câu`}
              {questionSearch.trim() && totalQuestions > questions.length
                ? searchIndexLoading
                  ? ' · đang tải toàn bộ câu để tìm…'
                  : isSearchIndexComplete
                    ? ` · đã quét ${activeSearchItems.length} câu ở mọi trang`
                    : ` · đang tìm trên ${questions.length} câu của trang hiện tại`
                : ''}
            </p>

            {bank && !bank.chapters.length && totalQuestions === 0 ? (
              <div className="surface empty">
                <h2>Bộ câu hỏi chưa có chương</h2>
                <p className="muted">
                  Mở Quản lý chương để thêm chương đầu tiên trước khi thêm câu hỏi.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setChapterError(null);
                    setChaptersOpen(true);
                  }}
                >
                  Quản lý chương
                </button>
              </div>
            ) : visibleQuestions.length === 0 ? (
              <div className="surface empty">
                <h2>
                  {isFiltered ? 'Không có câu phù hợp' : 'Chưa có câu hỏi nào'}
                </h2>
                <p className="muted">
                  {isFiltered
                    ? 'Thử bỏ bớt bộ lọc chương, mã lỗi hoặc từ khóa tìm kiếm.'
                    : 'Thêm câu đầu tiên hoặc nhập tài liệu vào bộ này.'}
                </p>
                <div className="actions" style={{ justifyContent: 'center' }}>
                  {isFiltered ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        if (!mayDiscard() || structurePending) return;
                        setQuestionSearch('');
                        setChapterFilter('');
                        setIssueFilter('');
                        setOffset(0);
                      }}
                    >
                      Bỏ lọc câu hỏi
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!bank || bank.chapters.length === 0 || structurePending}
                        onClick={() => void handleCreateQuestion()}
                      >
                        Thêm câu đầu tiên
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => handleSelectTab('import')}
                      >
                        Nhập vào bộ
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <motion.div
                key={loadedQuestionsPageKey}
                className="q-stream"
                initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={
                  reducedMotion
                    ? { duration: 0 }
                    : { duration: 0.22, ease: BANK_CONTENT_EASE }
                }
              >
                {visibleQuestions.map((q, idx) => {
                  const listIdx = questions.indexOf(q);
                  const fallbackPosition = q.bank_position ?? offset + (listIdx >= 0 ? listIdx : idx) + 1;
                  const sourceNum = getSourceNumber(q);
                  const displayNumber = sourceNum ?? fallbackPosition;
                  const differsFromPosition =
                    sourceNum !== null && sourceNum !== String(fallbackPosition);
                  const chapterLabel =
                    !chapterFilter &&
                    (bank?.chapters.length ?? 0) >= 2 &&
                    q.chapter_id
                      ? chapterMap.get(q.chapter_id)
                      : undefined;
                  const docId = q.source_refs?.[0]?.document_id;
                  const sourceFilename =
                    (docId ? bank?.sources?.find((s) => s.id === docId)?.filename : undefined) ??
                    bank?.sources?.[0]?.filename;
                  return (
                  <article
                    key={q.id}
                    className={`q-doc-card${highlightedQuestionId === q.id ? ' q-doc-card-highlight' : ''}`}
                    data-question={q.id}
                  >
                    <div className="q-doc-top">
                      <div className="q-doc-stem">
                        <span className="q-num tabular">
                          Câu {displayNumber}
                          {chapterLabel && (
                            <span
                              className="q-num-chapter"
                              title={differsFromPosition ? `#${fallbackPosition}` : chapterLabel}
                            >
                              {chapterLabel}
                            </span>
                          )}
                        </span>
                        <TextRuns
                          runs={q.stem}
                          images={q.stem_images}
                          imageUrl={ownerImageUrl}
                          emptyText={
                            q.stem_images?.length ? undefined : '(Chưa có đề bài)'
                          }
                        />
                      </div>
                      <div className="q-doc-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          title={sourceFilename}
                          onClick={() => openSourceForQuestion(q)}
                        >
                          Đối chiếu nguồn
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={`Sửa Câu ${displayNumber}`}
                          onClick={() => openQuestionDrawer(q.id)}
                        >
                          Sửa
                        </button>
                        <button
                          type="button"
                          className="q-doc-delete"
                          disabled={structurePending}
                          aria-label={`Xóa Câu ${displayNumber}`}
                          title={`Xóa Câu ${displayNumber}`}
                          onClick={() => {
                            if (mayDiscard()) {
                              setStructureError(null);
                              setDeletingQuestion(q);
                            }
                          }}
                        >
                          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {q.issues && q.issues.length > 0 && (() => {
                      const mathWarning = getMathWarning(q);
                      return (
                        <div className="actions">
                          {q.issues.map((issue, iIdx) => (
                            <span key={`${issue.code}-${iIdx}`} className="badge badge-warn">
                              {formatQuestionIssueBadge(issue)}
                            </span>
                          ))}
                          {mathWarning && (hasImageTray || imageJobs.length > 0) && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => openPdfRegionForQuestion(q)}
                            >
                              <Crop size={14} strokeWidth={1.75} aria-hidden="true" />
                              {mathWarning.page != null
                                ? `Cắt vùng ảnh trang ${mathWarning.page}`
                                : 'Cắt vùng ảnh PDF'}
                            </button>
                          )}
                        </div>
                      );
                    })()}

                    <QuestionImages
                      images={filterNonInlineImages(q.stem_images, q.stem)}
                      imageUrl={ownerImageUrl}
                    />

                    <div className="q-choices-grid">
                      {q.choices.map((choice, cIdx) => {
                        const isCorrect = q.correct_choice_id === choice.id;
                        const renderedChoiceRuns = choiceContent(choice.content, cIdx);
                        return (
                          <div
                            key={choice.id}
                            className={`q-choice-pill${isCorrect ? ' correct' : ''}`}
                          >
                            <span className="choice-key">
                              {CHOICE_LETTERS[cIdx] ?? cIdx + 1}
                            </span>
                            <div className="clean-choice-content" style={{ flex: 1 }}>
                              <TextRuns
                                runs={renderedChoiceRuns}
                                images={choice.images}
                                imageUrl={ownerImageUrl}
                                emptyText={choice.images?.length ? undefined : '(Trống)'}
                              />
                              <QuestionImages
                                images={filterNonInlineImages(choice.images, renderedChoiceRuns)}
                                imageUrl={ownerImageUrl}
                              />
                            </div>
                            {isCorrect && (
                              <>
                                <Check size={14} strokeWidth={2} aria-hidden="true" />
                                <span className="sr-only"> · Đáp án đúng</span>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {runsToPlainText(q.explanation).trim().length > 0 && (
                      <div className="q-doc-explanation">
                        <strong className="q-doc-explanation-label">Lời giải:</strong>
                        <div className="q-doc-explanation-body">
                          <TextRuns
                            runs={q.explanation}
                            images={buildExplanationImages(q.explanation, q.stem_images, q.choices)}
                            imageUrl={ownerImageUrl}
                          />
                        </div>
                      </div>
                    )}
                  </article>
                  );
                })}
              </motion.div>
            )}
            </div>

            {totalQuestions > PAGE_SIZE && (
              <nav
                ref={paginationNavRef}
                className="pagination"
                aria-label="Phân trang câu hỏi"
              >
                <button
                  type="button"
                  disabled={offset === 0}
                  aria-label="Trang trước"
                  onClick={() => {
                    if (mayDiscard() && !structurePending && offset > 0) {
                      captureQuestionAnchor();
                      setOffset((o) => Math.max(0, o - PAGE_SIZE));
                    }
                  }}
                >
                  <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
                {questionPageSlots.map((slot, idx) => {
                  if (slot === '…') {
                    return (
                      <span key={`q-dots-${idx}`} className="dots" aria-hidden="true">
                        …
                      </span>
                    );
                  }
                  const targetOffset = (slot - 1) * PAGE_SIZE;
                  return (
                    <button
                      key={slot}
                      type="button"
                      aria-current={slot === currentPage ? 'page' : undefined}
                      aria-label={`Trang ${slot}`}
                      onClick={() => {
                        if (mayDiscard() && !structurePending && targetOffset !== offset) {
                          captureQuestionAnchor();
                          setOffset(targetOffset);
                        }
                      }}
                    >
                      {slot === currentPage && (
                        <span className="pagination-active-bg" aria-hidden="true" />
                      )}
                      <span className="pagination-label">{slot}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={offset + PAGE_SIZE >= totalQuestions}
                  aria-label="Trang sau"
                  onClick={() => {
                    if (
                      mayDiscard() &&
                      !structurePending &&
                      offset + PAGE_SIZE < totalQuestions
                    ) {
                      captureQuestionAnchor();
                      setOffset((o) => o + PAGE_SIZE);
                    }
                  }}
                >
                  <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </nav>
            )}
          </motion.div>
        )}

        {view === 'flow' && bank && (
          <div className="stack">
            <div
              ref={subTabsNavRef}
              className="step-tabs"
              role="tablist"
              aria-label="Các bước nhập và ghép đáp án"
            >
              {FLOW_STEPS.map((step) => {
                const selected = activeTab === step.id;
                return (
                  <button
                    key={step.id}
                    type="button"
                    role="tab"
                    className="step-tab seg-btn"
                    aria-selected={selected}
                    onClick={() => handleSelectTab(step.id)}
                  >
                    {selected && <span className="seg-indicator" aria-hidden="true" />}
                    <span className="seg-label">{step.label}</span>
                  </button>
                );
              })}
            </div>

            <motion.div
              key={activeTab}
              initial={reducedMotion ? false : { opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: reducedMotion ? 0 : 0.18, ease: BANK_CONTENT_EASE }}
            >
              {activeTab === 'import' && (
                <ImportForm
                  defaultBankId={bank.id}
                  banks={[
                    {
                      id: bank.id,
                      title: bank.title,
                      revision: bank.revision,
                      question_count: bank.question_count,
                      issue_count: bank.issue_count,
                      created_at: bank.created_at,
                    },
                  ]}
                />
              )}

              {activeTab === 'merge' && (
                <MergeReview
                  bankId={bank.id}
                  bankRevision={bank.revision}
                  chapters={bank.chapters}
                  initialImportId={requestedImportId}
                  onMerged={(res) => {
                    setLastOperationId(res.operation_id);
                    void loadBank();
                    void loadQuestions();
                  }}
                />
              )}

              {activeTab === 'undo' && (
                <UndoReview
                  bankId={bank.id}
                  bankRevision={bank.revision}
                  initialOperationId={lastOperationId}
                  onUndone={() => {
                    setLastOperationId('');
                    void loadBank();
                    void loadQuestions();
                  }}
                />
              )}
            </motion.div>
          </div>
        )}

        {view === 'unclassified' && bank && (
          <motion.div
            key="unclassified"
            initial={reducedMotion ? false : { opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reducedMotion ? 0 : 0.18, ease: BANK_CONTENT_EASE }}
          >
            <UnclassifiedPanel
              bankId={bank.id}
              bankRevision={bank.revision}
              chapters={bank.chapters}
              onRestructured={() => {
                void loadBank();
                void loadQuestions();
              }}
            />
          </motion.div>
        )}
      </section>

      {/* Centered Modal for QuestionEditor + CleanPreview */}
      {drawerOpen && selectedQuestion && bank && (
        <Modal
          variant="dialog"
          className="modal-editor"
          title={selectedQuestionNumber !== '' ? `Chỉnh sửa Câu ${selectedQuestionNumber}` : 'Chỉnh sửa câu hỏi'}
          onClose={handleCloseDrawer}
          footer={
            <div className="modal-editor-foot">
              <div className="modal-editor-status">
                {editorSaveState.saveState === 'dirty' && <span className="badge badge-warn">Chưa lưu</span>}
                {editorSaveState.saveState === 'saving' && <span className="badge badge-warn">Đang lưu</span>}
                {editorSaveState.saveState === 'saved' && <span className="badge badge-ok">Đã lưu</span>}
                {editorSaveState.saveState === 'error' && <span className="badge badge-err">Lỗi</span>}
              </div>
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  disabled={structurePending}
                  onClick={handleCloseDrawer}
                >
                  Hủy
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={
                    editorSaveState.saveState === 'saving' ||
                    editorSaveState.imagePending ||
                    structurePending
                  }
                  onClick={() => editorSaveRef.current?.()}
                >
                  Lưu nháp
                </button>
              </div>
            </div>
          }
        >
          <div className="actions position-actions" style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
            {returnToPath && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={structurePending}
                onClick={() => {
                  if (!mayDiscard()) return;
                  const target = returnToPath;
                  setReturnToPath(null);
                  navigate(target);
                }}
              >
                <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                Quay lại đề thi
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={structurePending}
              onClick={() => void handleCreateQuestion('before_id')}
            >
              Chèn câu trước
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={structurePending}
              onClick={() => void handleCreateQuestion('after_id')}
            >
              Chèn câu sau
            </button>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Đưa câu lên"
              disabled={structurePending || !position || position.index === 0}
              onClick={() => void moveQuestion('up')}
            >
              <ArrowUp size={16} strokeWidth={1.75} aria-hidden="true" />
              Lên
            </button>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Đưa câu xuống"
              disabled={
                structurePending || !position || position.index + 1 >= position.total
              }
              onClick={() => void moveQuestion('down')}
            >
              <ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />
              Xuống
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={structurePending || !position}
              onClick={() => {
                if (mayDiscard()) {
                  setStructureError(null);
                  setDeletingQuestion(selectedQuestion);
                }
              }}
            >
              <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
              Xóa câu
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => openSourceForQuestion(selectedQuestion)}
            >
              <PanelRight size={16} strokeWidth={1.75} aria-hidden="true" />
              Đối chiếu nguồn
            </button>
            {hasImageTray && (
              <button
                type="button"
                className="btn btn-sm"
                aria-expanded={imagesOpen}
                onClick={() => setImagesOpen((v) => !v)}
              >
                <ImageIcon size={16} strokeWidth={1.75} aria-hidden="true" />
                {imagesOpen ? 'Đóng khay ảnh' : 'Ảnh từ tài liệu'}
              </button>
            )}
          </div>

          {structurePending && <p role="status">Đang cập nhật cấu trúc…</p>}
          {structureError && !deletingQuestion && <OperationError message={structureError} />}

          {selectedMathWarning && (
            <div className="notice warn row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
              <span>
                Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.
                {selectedMathWarning.page != null ? ` (Trang ${selectedMathWarning.page})` : ''}
              </span>
              <div className="actions">
                {(hasImageTray || imageJobs.length > 0) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => openPdfRegionForQuestion(selectedQuestion)}
                  >
                    <Crop size={14} strokeWidth={1.75} aria-hidden="true" />
                    {selectedMathWarning.page != null
                      ? `Mở cắt vùng ảnh trang ${selectedMathWarning.page}`
                      : 'Mở cắt vùng ảnh'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={editorDirty || structurePending}
                  title={
                    editorDirty
                      ? 'Hãy lưu thay đổi nháp trước khi đánh dấu đã kiểm tra'
                      : undefined
                  }
                  onClick={() => void dismissMathWarning()}
                >
                  <Check size={14} strokeWidth={1.75} aria-hidden="true" />
                  Đã kiểm tra
                </button>
              </div>
            </div>
          )}

          <AnimatePresence initial={false}>
            {imagesOpen && (
              <motion.div
                key="drawer-image-tray"
                initial={reducedMotion ? false : { opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
                transition={{ duration: reducedMotion ? 0 : 0.2, ease: BANK_CONTENT_EASE }}
              >
                <aside className="surface stack" aria-label="Khay kiểm tra ảnh">
                  <div className="section-head" style={{ margin: 0 }}>
                    <div>
                      <h2>Ảnh từ tài liệu</h2>
                    </div>
                  </div>
                  {imageJobs.length > 0 ? (
                    <>
                      <label className="field">
                        Nguồn nhập
                        <Select
                          className="select"
                          value={imageImportId}
                          onChange={(value) => setImageImportId(value)}
                          options={imageJobs.map((j) => ({
                            value: j.id,
                            label: j.filename ?? 'Tệp đã nhập',
                          }))}
                        />
                      </label>
                      {imageImportId && (
                        <ImportedImageReview
                          key={imageImportId}
                          bankId={bankId}
                          importId={imageImportId}
                          dirty={editorDirty}
                          initialRegionTarget={pendingRegionTarget}
                          hideHeading
                        />
                      )}
                    </>
                  ) : (
                    <p className="muted" style={{ margin: 0 }}>
                      Chưa có tài liệu nào được nhập vào bộ này.
                    </p>
                  )}
                </aside>
              </motion.div>
            )}
          </AnimatePresence>

          <fieldset className="structure-editor" disabled={structurePending}>
            <QuestionEditor
              key={`${selectedQuestion.id}-${editorSession}`}
              bankId={bank.id}
              question={selectedQuestion}
              chapters={bank.chapters}
              displayNumber={selectedQuestionNumber}
              hasFormatReview={hasFormatReview}
              hideSaveAction
              saveTriggerRef={editorSaveRef}
              onSaveStateChange={setEditorSaveState}
              onDirtyChange={setEditorDirty}
              onSaved={handleQuestionSaved}
            />
          </fieldset>

          <CleanPreview
            questionId={selectedQuestion.id}
            refreshKey={previewRefreshKey}
            onFormatReviewDetected={setHasFormatReview}
          />
        </Modal>
      )}

      {/* Slide-Over Drawer for SourcePanel */}
      {sourceOpen && (
        <Modal
          variant="drawer"
          title="Đối chiếu nguồn gốc"
          onClose={() => setSourceOpen(false)}
        >
          <SourcePanel
            sources={bank?.sources ?? []}
            activeSourceRefs={sourceRefsOverride ?? selectedQuestion?.source_refs}
            answerSourceRefs={sourceRefsOverride ? answerRefsOverride : selectedQuestion?.answer_source_refs}
            bankId={bank?.id}
            bankRevision={bank?.revision}
            onCloseMobile={() => setSourceOpen(false)}
          />
        </Modal>
      )}

      {/* Rename Bank Modal */}
      {renameOpen && bank && (
        <Modal
          title="Đổi tên bộ câu hỏi"
          onClose={() => {
            if (!bankTitleSaving) setRenameOpen(false);
          }}
        >
          <form className="stack" onSubmit={handleSaveBankTitle}>
            <div className="field">
              <label htmlFor="bank-title-input">Tên bộ câu hỏi</label>
              <input
                id="bank-title-input"
                className="input"
                value={bankTitle}
                maxLength={200}
                required
                disabled={bankTitleSaving}
                onChange={(e) => {
                  setBankTitle(e.target.value);
                  setBankTitleError(null);
                }}
              />
            </div>
            {bankTitleError && <OperationError message={bankTitleError} />}
            <div className="actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                disabled={bankTitleSaving}
                onClick={() => setRenameOpen(false)}
              >
                Hủy
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={bankTitleSaving}
              >
                {bankTitleSaving ? 'Đang lưu...' : 'Lưu tên bộ'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Delete Bank Modal */}
      {deleteBankOpen && bank && (
        <Modal
          title="Xóa bộ câu hỏi?"
          onClose={() => {
            if (!deletingBank) setDeleteBankOpen(false);
          }}
        >
          <div className="stack">
            <p style={{ margin: 0 }}>
              <strong>{bank.title}</strong>
            </p>
            <p className="muted" style={{ margin: 0 }}>
              Xóa bộ sẽ xóa toàn bộ câu hỏi và tệp nguồn bên trong, không thể hoàn tác.
            </p>
            {deleteBankError && <OperationError message={deleteBankError} />}
            <div className="actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                disabled={deletingBank}
                onClick={() => setDeleteBankOpen(false)}
              >
                Hủy
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={deletingBank}
                onClick={() => void handleDeleteBank()}
              >
                {deletingBank ? 'Đang xóa...' : 'Xác nhận xóa'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Chapters Management Modal */}
      {chaptersOpen && bank && (
        <Modal
          title="Quản lý chương"
          onClose={() => {
            if (!structurePending) {
              setChaptersOpen(false);
              setEditingChapter(null);
              setDeletingChapter(null);
              setChapterAnchor({});
            }
          }}
        >
          {chapterError && <OperationError message={chapterError} />}
          {structurePending && <p role="status">Đang cập nhật cấu trúc…</p>}

          <form className="stack-sm" onSubmit={handleCreateChapter}>
            <div className="field">
              <label htmlFor="new-chapter-title">
                {chapterAnchor.before_id
                  ? 'Chèn chương trước'
                  : chapterAnchor.after_id
                    ? 'Chèn chương sau'
                    : 'Thêm chương mới'}
              </label>
              <div className="chapter-add-row">
                <input
                  id="new-chapter-title"
                  className="input"
                  value={newChapterTitle}
                  onChange={(e) => setNewChapterTitle(e.target.value)}
                  placeholder="Nhập tên chương"
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={structurePending}
                >
                  Thêm chương
                </button>
              </div>
            </div>
          </form>

          {bank.chapters.length > 0 && (
            <ul className="chapter-edit-list">
              {bank.chapters.map((chapter, index) => (
                <li key={chapter.id} className="chapter-edit-item">
                  <strong className="chapter-edit-title">
                    {chapter.order}. {chapter.title}
                  </strong>
                  <div className="chapter-edit-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={structurePending}
                      onClick={() => {
                        setChapterError(null);
                        setEditingChapter(chapter);
                      }}
                    >
                      Sửa
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={structurePending}
                      aria-label={`Chèn chương trước ${chapter.title}`}
                      onClick={() => {
                        setChapterAnchor({ before_id: chapter.id });
                        document.getElementById('new-chapter-title')?.focus();
                      }}
                    >
                      Chèn trước
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={structurePending}
                      aria-label={`Chèn chương sau ${chapter.title}`}
                      onClick={() => {
                        setChapterAnchor({ after_id: chapter.id });
                        document.getElementById('new-chapter-title')?.focus();
                      }}
                    >
                      Chèn sau
                    </button>
                    <span className="chapter-edit-move">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={structurePending || index === 0}
                        aria-label={`Đưa chương ${chapter.title} lên`}
                        onClick={() => void moveChapter(chapter, 'up')}
                      >
                        <ArrowUp size={16} strokeWidth={1.75} aria-hidden="true" />
                        Lên
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={structurePending || index + 1 === bank.chapters.length}
                        aria-label={`Đưa chương ${chapter.title} xuống`}
                        onClick={() => void moveChapter(chapter, 'down')}
                      >
                        <ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />
                        Xuống
                      </button>
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger chapter-edit-delete"
                      disabled={structurePending}
                      aria-label={`Xóa chương ${chapter.title}`}
                      onClick={() => void prepareChapterDelete(chapter)}
                    >
                      <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                      Xóa chương
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {deletingChapter && (
            <div className="preview-box stack" role="group" aria-label="Xác nhận xóa chương">
              <strong>
                Chương “{deletingChapter.chapter.title}” có {deletingChapter.count} câu hỏi.
              </strong>
              {deletingChapter.count > 0 ? (
                <>
                  <label className="row">
                    <input
                      type="radio"
                      name="chapter-delete"
                      checked={chapterDeleteAction === 'move_questions'}
                      disabled={bank.chapters.length < 2 || structurePending}
                      onChange={() => setChapterDeleteAction('move_questions')}
                    />
                    Chuyển câu sang chương khác rồi xóa chương
                  </label>
                  {bank.chapters.length < 2 && (
                    <p style={{ margin: 0 }}>Không có chương khác để chuyển câu.</p>
                  )}
                  {chapterDeleteAction === 'move_questions' && (
                    <div className="field">
                      <label htmlFor="chapter-delete-target">Chương nhận câu hỏi</label>
                      <Select
                        id="chapter-delete-target"
                        className="select"
                        value={chapterDeleteTarget}
                        onChange={(value) => setChapterDeleteTarget(value)}
                        options={[
                          { value: '', label: 'Chọn chương' },
                          ...bank.chapters
                            .filter((c) => c.id !== deletingChapter.chapter.id)
                            .map((c) => ({
                              value: c.id,
                              label: c.title,
                            })),
                        ]}
                      />
                    </div>
                  )}
                  <label className="row">
                    <input
                      type="radio"
                      name="chapter-delete"
                      checked={chapterDeleteAction === 'delete_questions'}
                      disabled={structurePending}
                      onChange={() => setChapterDeleteAction('delete_questions')}
                    />
                    Xóa chương và toàn bộ câu trong chương
                  </label>
                </>
              ) : (
                <p style={{ margin: 0 }}>Xóa chương trống này?</p>
              )}
              <p className="muted" style={{ margin: 0 }}>
                Ảnh, tài liệu nguồn và các lượt làm đã tạo được giữ lại. Đề nháp dùng chương này cần kiểm tra lại trước khi công bố.
              </p>
              <div className="actions structure-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={
                    structurePending ||
                    !chapterDeleteAction ||
                    (chapterDeleteAction === 'move_questions' && !chapterDeleteTarget)
                  }
                  onClick={() => void deleteChapter()}
                >
                  Xác nhận xóa chương
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={structurePending}
                  onClick={() => setDeletingChapter(null)}
                >
                  Hủy xóa chương
                </button>
              </div>
            </div>
          )}

          {editingChapter && !deletingChapter && (
            <form className="preview-box stack-sm" onSubmit={handleSaveChapter}>
              <strong>Sửa chương</strong>
              <div className="field">
                <label htmlFor="edit-chapter-title">Tên chương</label>
                <input
                  id="edit-chapter-title"
                  className="input"
                  value={editingChapter.title}
                  onChange={(e) =>
                    setEditingChapter({ ...editingChapter, title: e.target.value })
                  }
                />
              </div>
              <div className="actions">
                <button type="submit" className="btn btn-sm btn-primary">
                  Lưu chương
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setEditingChapter(null)}
                >
                  Hủy
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {/* Delete Question Modal */}
      {deletingQuestion && (
        <Modal
          title="Xóa câu hỏi"
          onClose={() => {
            if (!structurePending) setDeletingQuestion(null);
          }}
        >
          <div className="stack">
            <p style={{ margin: 0 }}>
              Xóa {deletingQuestionNumber != null ? `Câu ${deletingQuestionNumber}` : 'câu hỏi'}:{' '}
              {runsToPlainText(deletingQuestion.stem).slice(0, 120) || 'Câu hỏi bằng hình ảnh'}?
            </p>
            <p className="muted" style={{ margin: 0 }}>
              Ảnh, tài liệu nguồn và các lượt làm đã tạo được giữ lại.
            </p>
            {structureError && <OperationError message={structureError} />}
            {structurePending && <p role="status">Đang xóa câu…</p>}
            <div className="actions structure-actions">
              <button
                type="button"
                className="btn btn-danger"
                disabled={structurePending}
                onClick={() => void deleteQuestion()}
              >
                Xác nhận xóa câu
              </button>
              <button
                type="button"
                className="btn"
                disabled={structurePending}
                onClick={() => setDeletingQuestion(null)}
              >
                Hủy
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
