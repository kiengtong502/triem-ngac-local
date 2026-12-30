import { BarChart3, ListChecks, Play, Save, Send } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import { setExamBreadcrumb } from '../../components/AppShell';
import Select from '../../components/Select';
import { useHorizontalPaginationPill } from '../../lib/useHorizontalPaginationPill';
import { useOptionalAuth } from '../auth/AuthContext';
import AttemptHistory from '../attempts/AttemptHistory';
import DrawProgress, { RESTART_CONFIRMATION } from '../attempts/DrawProgress';
import ExamValidationPanel, { type ValidationReportDisplay } from './ExamValidationPanel';

type AttemptSessionView = components['schemas']['AttemptSessionView'];
type BankDetail = components['schemas']['BankDetail'];
type ChapterAllocationRule = components['schemas']['ChapterAllocationRule'];
type CreateExamRequest = components['schemas']['CreateExamRequest'];
type ExamDetail = components['schemas']['ExamDetail'];
type ExamSettings = components['schemas']['ExamSettings'];
type ExamValidationIssue = components['schemas']['ExamValidationIssue'];
type ExamValidationReport = components['schemas']['ExamValidationReport'];
type ExamValidationWarning = components['schemas']['ExamValidationWarning'];
type NonRepeatingProgress = components['schemas']['NonRepeatingProgress'];
type UpdateExamRequest = components['schemas']['UpdateExamRequest'];

type AllocationMode = 'count' | 'percentage';
type ExamTab = 'config' | 'history';

const DEFAULT_SETTINGS: ExamSettings = {
  access_mode: 'login_required',
  mode: 'practice',
  show_score: true,
  show_correct_answers: true,
  show_explanation: true,
  max_attempts: null,
  duration_minutes: null,
  shuffle_questions: false,
  shuffle_choices: false,
  repeat_wrong_in_round: true,
};

function serializeExamFormState(params: {
  title: string;
  scopeKind: CreateExamRequest['scope_kind'];
  scopeChapterId: string;
  totalQuestions: string;
  allocationMode: AllocationMode;
  allocationValues: Record<string, string>;
  drawMode: CreateExamRequest['draw_mode'];
  settings: ExamSettings;
  repeatWrongInRound: boolean;
  maxAttemptsInput: string;
  durationMinutesInput: string;
}): string {
  const sortedAllocations =
    params.scopeKind === 'mixed'
      ? Object.keys(params.allocationValues)
          .sort()
          .map((key) => [key, params.allocationValues[key] ?? '0'])
      : [];
  return JSON.stringify({
    title: params.title,
    scopeKind: params.scopeKind,
    scopeChapterId: params.scopeKind === 'chapter' ? params.scopeChapterId : '',
    totalQuestions: params.scopeKind === 'mixed' ? params.totalQuestions : '',
    allocationMode: params.scopeKind === 'mixed' ? params.allocationMode : 'count',
    allocations: sortedAllocations,
    drawMode: params.drawMode,
    accessMode: params.settings.access_mode,
    mode: params.settings.mode,
    showScore: params.settings.show_score,
    showCorrectAnswers: params.settings.show_correct_answers,
    showExplanation: params.settings.show_explanation,
    shuffleQuestions: params.settings.shuffle_questions,
    shuffleChoices: params.settings.shuffle_choices,
    repeatWrongInRound: params.drawMode === 'non_repeating' ? params.repeatWrongInRound : false,
    maxAttemptsInput: params.maxAttemptsInput,
    durationMinutesInput: params.durationMinutesInput,
  });
}

const DEFAULT_CREATE_SNAPSHOT = serializeExamFormState({
  title: '',
  scopeKind: 'whole_bank',
  scopeChapterId: '',
  totalQuestions: '',
  allocationMode: 'count',
  allocationValues: {},
  drawMode: 'non_repeating',
  settings: DEFAULT_SETTINGS,
  repeatWrongInRound: true,
  maxAttemptsInput: '',
  durationMinutesInput: '',
});

function resolvePercentagePreview(
  totalQuestions: number,
  entries: { chapterId: string; percentage: number }[],
): Record<string, number> | null {
  if (!Number.isInteger(totalQuestions) || totalQuestions < 1 || entries.length === 0) return null;
  if (entries.some((e) => !Number.isFinite(e.percentage) || e.percentage < 0)) return null;
  const sum = entries.reduce((acc, e) => acc + e.percentage, 0);
  if (Math.abs(sum - 100) > 1e-6) return null;

  const exact = entries.map((e) => (totalQuestions * e.percentage) / sum);
  const counts = exact.map((x) => Math.floor(x));
  const remainder = totalQuestions - counts.reduce((acc, c) => acc + c, 0);
  const order = entries
    .map((_, i) => i)
    .sort((a, b) => {
      const remA = exact[a] - counts[a];
      const remB = exact[b] - counts[b];
      if (Math.abs(remA - remB) > 1e-12) return remB - remA;
      return a - b;
    });
  for (let i = 0; i < remainder; i += 1) {
    counts[order[i]] += 1;
  }

  const map: Record<string, number> = {};
  entries.forEach((e, idx) => {
    map[e.chapterId] = counts[idx];
  });
  return map;
}

function extractValidationDetails(details: unknown): ValidationReportDisplay | null {
  if (!details || typeof details !== 'object') return null;
  const record = details as Record<string, unknown>;
  const blocking = Array.isArray(record.blocking_issues)
    ? (record.blocking_issues as ExamValidationIssue[])
    : [];
  const warnings = Array.isArray(record.warnings)
    ? (record.warnings as ExamValidationWarning[])
    : [];
  if (blocking.length === 0 && warnings.length === 0) return null;
  return { valid: false, blocking_issues: blocking, warnings };
}

export default function ExamBuilder({
  bankId: propBankId,
  examId: propExamId,
  bank: propBank,
  inDrawer = false,
  externalActions = false,
  onSavingChange,
  onReadyChange,
  onDirtyChange,
  onCreated,
  onUpdated,
  onCancel,
}: {
  bankId?: string;
  examId?: string;
  bank?: BankDetail | null;
  inDrawer?: boolean;
  externalActions?: boolean;
  onSavingChange?: (saving: boolean) => void;
  onReadyChange?: (ready: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onCreated?: (exam: ExamDetail) => void;
  onUpdated?: (exam: ExamDetail) => void;
  onCancel?: () => void;
}) {
  const params = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const revalidatedExamRef = useRef<string | null>(null);
  const auth = useOptionalAuth();
  const isLocalMode = auth?.authMode === 'local';
  const reducedMotion = useReducedMotion();
  const tabsNavRef = useRef<HTMLElement | null>(null);
  const examId = propBankId ? undefined : (propExamId ?? params.examId);
  const isCreateMode = !examId;

  const [exam, setExam] = useState<ExamDetail | null>(null);
  const [bank, setBank] = useState<BankDetail | null>(propBank ?? null);
  const [loading, setLoading] = useState(!isCreateMode);
  const [saving, setSaving] = useState(false);
  const [validating, setValidating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [progress, setProgress] = useState<NonRepeatingProgress | null>(null);
  const [progressLoading, setProgressLoading] = useState(false);
  const [progressError, setProgressError] = useState('');
  const [progressRefresh, setProgressRefresh] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [examTab, setExamTab] = useState<ExamTab>('config');
  useHorizontalPaginationPill(tabsNavRef, examTab, Boolean(reducedMotion), {
    activeSelector: "button[aria-selected='true']",
    pillSelector: '.seg-indicator',
  });
  const [validationReport, setValidationReport] = useState<ValidationReportDisplay | null>(null);

  // Form state — default preset: "Tự ôn tập"
  const [title, setTitle] = useState('');
  const [scopeKind, setScopeKind] = useState<CreateExamRequest['scope_kind']>('whole_bank');
  const [scopeChapterId, setScopeChapterId] = useState('');
  const [totalQuestions, setTotalQuestions] = useState('');
  const [allocationMode, setAllocationMode] = useState<AllocationMode>('count');
  const [allocationValues, setAllocationValues] = useState<Record<string, string>>({});
  const [drawMode, setDrawMode] = useState<CreateExamRequest['draw_mode']>('non_repeating');
  const [settings, setSettings] = useState<ExamSettings>(DEFAULT_SETTINGS);
  const [repeatWrongInRound, setRepeatWrongInRound] = useState(true);
  const [maxAttemptsInput, setMaxAttemptsInput] = useState('');
  const [durationMinutesInput, setDurationMinutesInput] = useState('');
  const [savedSnapshot, setSavedSnapshot] = useState(DEFAULT_CREATE_SNAPSHOT);

  const currentSnapshot = useMemo(
    () =>
      serializeExamFormState({
        title,
        scopeKind,
        scopeChapterId,
        totalQuestions,
        allocationMode,
        allocationValues,
        drawMode,
        settings,
        repeatWrongInRound,
        maxAttemptsInput,
        durationMinutesInput,
      }),
    [
      title,
      scopeKind,
      scopeChapterId,
      totalQuestions,
      allocationMode,
      allocationValues,
      drawMode,
      settings,
      repeatWrongInRound,
      maxAttemptsInput,
      durationMinutesInput,
    ],
  );

  const isDirty = !loading && currentSnapshot !== savedSnapshot;

  useEffect(() => {
    onSavingChange?.(saving);
  }, [onSavingChange, saving]);

  useEffect(() => {
    onReadyChange?.(!loading);
  }, [onReadyChange, loading]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [onDirtyChange, isDirty]);

  useEffect(() => {
    if (inDrawer || !exam?.id || !exam.title || !exam.bank_id) return;
    const bankTitle = bank && bank.id === exam.bank_id ? bank.title : '';
    setExamBreadcrumb(exam.id, {
      title: exam.title,
      bankId: exam.bank_id,
      bankTitle,
    });
    return () => {
      setExamBreadcrumb(exam.id, null);
    };
  }, [inDrawer, exam?.id, exam?.title, exam?.bank_id, bank?.id, bank?.title]);

  useEffect(() => {
    let active = true;
    setProgress(null);
    setProgressError('');
    if (!exam?.published_version || inDrawer) return;
    setProgressLoading(true);
    api<NonRepeatingProgress | null>(`/api/v1/exams/${exam.id}/draw-progress`)
      .then((value) => {
        if (active) setProgress(value);
      })
      .catch(() => {
        if (active && exam.draw_mode === 'non_repeating') {
          setProgressError('Không thể tải tiến độ ôn. Vui lòng thử lại.');
        }
      })
      .finally(() => {
        if (active) setProgressLoading(false);
      });
    return () => {
      active = false;
    };
  }, [exam?.id, exam?.published_version, exam?.draw_mode, inDrawer, progressRefresh]);

  const hydrateFormFromExam = useCallback((loadedExam: ExamDetail, loadedBank: BankDetail | null) => {
    const nextScopeChapterId = loadedExam.scope_chapter_id ?? loadedBank?.chapters[0]?.id ?? '';
    const nextTotalQuestions =
      loadedExam.total_questions != null ? String(loadedExam.total_questions) : '';
    const repeatWrong = Boolean(loadedExam.settings.repeat_wrong_in_round);
    const nextSettings: ExamSettings = {
      ...loadedExam.settings,
      repeat_wrong_in_round: repeatWrong,
    };
    const nextMaxAttemptsInput =
      loadedExam.settings.max_attempts != null ? String(loadedExam.settings.max_attempts) : '';
    const nextDurationMinutesInput =
      loadedExam.settings.duration_minutes != null
        ? String(loadedExam.settings.duration_minutes)
        : '';

    const hasPercentage = loadedExam.allocations.some((a) => a.percentage != null);
    const nextAllocationMode: AllocationMode = hasPercentage ? 'percentage' : 'count';
    const values: Record<string, string> = {};
    for (const rule of loadedExam.allocations) {
      values[rule.chapter_id] = hasPercentage
        ? String(rule.percentage ?? 0)
        : String(rule.count ?? 0);
    }

    setTitle(loadedExam.title);
    setScopeKind(loadedExam.scope_kind);
    setScopeChapterId(nextScopeChapterId);
    setTotalQuestions(nextTotalQuestions);
    setDrawMode(loadedExam.draw_mode);
    setRepeatWrongInRound(repeatWrong);
    setSettings(nextSettings);
    setMaxAttemptsInput(nextMaxAttemptsInput);
    setDurationMinutesInput(nextDurationMinutesInput);
    setAllocationMode(nextAllocationMode);
    setAllocationValues(values);
    setSavedSnapshot(
      serializeExamFormState({
        title: loadedExam.title,
        scopeKind: loadedExam.scope_kind,
        scopeChapterId: nextScopeChapterId,
        totalQuestions: nextTotalQuestions,
        allocationMode: nextAllocationMode,
        allocationValues: values,
        drawMode: loadedExam.draw_mode,
        settings: nextSettings,
        repeatWrongInRound: repeatWrong,
        maxAttemptsInput: nextMaxAttemptsInput,
        durationMinutesInput: nextDurationMinutesInput,
      }),
    );
    if (loadedExam.latest_validation) {
      setValidationReport(loadedExam.latest_validation);
    }
  }, []);

  useEffect(() => {
    if (propBank) {
      setBank(propBank);
      if (isCreateMode && !scopeChapterId && propBank.chapters[0]) {
        setScopeChapterId(propBank.chapters[0].id);
      }
    }
  }, [propBank, isCreateMode, scopeChapterId]);

  useEffect(() => {
    if (!isCreateMode && examId) {
      let active = true;
      setLoading(true);
      setError(null);
      api<ExamDetail>(`/api/v1/exams/${examId}`)
        .then(async (loadedExam) => {
          if (!active) return;
          setExam(loadedExam);
          const loadedBank = await api<BankDetail>(`/api/v1/banks/${loadedExam.bank_id}`);
          if (!active) return;
          setBank(loadedBank);
          hydrateFormFromExam(loadedExam, loadedBank);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setError(err instanceof ApiError ? err.message : 'Không thể tải thông tin đề.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
      };
    }
    if (isCreateMode && propBankId && !propBank) {
      api<BankDetail>(`/api/v1/banks/${propBankId}`)
        .then((loadedBank) => {
          setBank(loadedBank);
          if (loadedBank.chapters[0]) setScopeChapterId(loadedBank.chapters[0].id);
        })
        .catch((err: unknown) => {
          setError(err instanceof ApiError ? err.message : 'Không thể tải thông tin bộ câu hỏi.');
        });
    }
  }, [isCreateMode, examId, propBankId, propBank, hydrateFormFromExam]);

  const chapters = bank?.chapters ?? [];
  const soleChapterId = chapters.length === 1 ? chapters[0].id : null;
  useEffect(() => {
    if (scopeKind !== 'mixed' || !soleChapterId) return;
    const value = allocationMode === 'percentage' ? '100' : totalQuestions;
    setAllocationValues((previous) =>
      previous[soleChapterId] === value ? previous : { ...previous, [soleChapterId]: value },
    );
  }, [scopeKind, soleChapterId, allocationMode, totalQuestions]);

  const parsedTotal = Number(totalQuestions);

  const resolvedCounts = useMemo<Record<string, number> | null>(() => {
    if (scopeKind !== 'mixed' || chapters.length === 0) return null;
    if (allocationMode === 'count') {
      const map: Record<string, number> = {};
      for (const ch of chapters) {
        const val = Number(allocationValues[ch.id] ?? '0');
        map[ch.id] = Number.isFinite(val) && val >= 0 ? Math.floor(val) : 0;
      }
      return map;
    }
    const entries = chapters.map((ch) => ({
      chapterId: ch.id,
      percentage: Number(allocationValues[ch.id] ?? '0'),
    }));
    return resolvePercentagePreview(parsedTotal, entries);
  }, [scopeKind, chapters, allocationMode, allocationValues, parsedTotal]);

  const allocationSum = useMemo(() => {
    return chapters.reduce((acc, ch) => {
      const val = Number(allocationValues[ch.id] ?? '0');
      return acc + (Number.isFinite(val) ? val : 0);
    }, 0);
  }, [chapters, allocationValues]);

  function buildPayload(): CreateExamRequest | null {
    const parsedMax = maxAttemptsInput.trim() ? Number(maxAttemptsInput.trim()) : null;
    if (parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax < 1)) {
      setError('Giới hạn số lượt phải là số nguyên dương hoặc để trống.');
      return null;
    }
    const parsedDuration = durationMinutesInput.trim() ? Number(durationMinutesInput.trim()) : null;
    if (parsedDuration !== null && (!Number.isInteger(parsedDuration) || parsedDuration < 1)) {
      setError('Thời lượng (phút) phải là số nguyên dương hoặc để trống.');
      return null;
    }

    let allocations: ChapterAllocationRule[] = [];
    let resolvedTotal: number | null = null;
    let resolvedChapter: string | null = null;

    if (scopeKind === 'chapter') {
      resolvedChapter = scopeChapterId || chapters[0]?.id || null;
      if (!resolvedChapter) {
        setError('Vui lòng chọn chương cho đề theo chương.');
        return null;
      }
    } else if (scopeKind === 'mixed') {
      if (!Number.isInteger(parsedTotal) || parsedTotal < 1) {
        setError('Tổng số câu cho đề trộn phải là số nguyên dương.');
        return null;
      }
      resolvedTotal = parsedTotal;
      allocations = chapters.map((ch) => {
        const raw = Number(allocationValues[ch.id] ?? '0');
        return allocationMode === 'percentage'
          ? { chapter_id: ch.id, count: null, percentage: Number.isFinite(raw) ? raw : 0 }
          : { chapter_id: ch.id, count: Number.isFinite(raw) ? Math.floor(raw) : 0, percentage: null };
      });
    }

    return {
      title: title.trim() || null,
      scope_kind: scopeKind,
      scope_chapter_id: resolvedChapter,
      total_questions: resolvedTotal,
      allocations,
      draw_mode: drawMode,
      settings: {
        ...settings,
        repeat_wrong_in_round: drawMode === 'non_repeating' ? repeatWrongInRound : false,
        max_attempts: parsedMax,
        duration_minutes: parsedDuration,
      },
    };
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    const basePayload = buildPayload();
    if (!basePayload) return;

    setSaving(true);
    try {
      if (isCreateMode) {
        const targetBankId = propBankId ?? bank?.id;
        if (!targetBankId) return;
        const created = await api<ExamDetail>(`/api/v1/banks/${targetBankId}/exams`, {
          method: 'POST',
          body: JSON.stringify(basePayload),
        });
        if (onCreated) {
          onCreated(created);
        } else {
          navigate(`/exams/${created.id}`);
        }
      } else if (exam) {
        const updatePayload: UpdateExamRequest = {
          revision: exam.revision,
          ...basePayload,
        };
        const updated = await api<ExamDetail>(`/api/v1/exams/${exam.id}`, {
          method: 'PATCH',
          body: JSON.stringify(updatePayload),
        });
        setExam(updated);
        hydrateFormFromExam(updated, bank);
        setNotice('Đã lưu bản nháp đề.');
        onUpdated?.(updated);
      }
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể lưu đề.');
    } finally {
      setSaving(false);
    }
  }

  const shouldRevalidate = searchParams.get('revalidate') === '1';

  useEffect(() => {
    if (!exam?.id || !shouldRevalidate) return;
    const targetExamId = exam.id;
    const targetRevision = exam.revision;
    if (revalidatedExamRef.current === targetExamId) return;
    revalidatedExamRef.current = targetExamId;

    setValidating(true);
    const next = new URLSearchParams(searchParams);
    next.delete('revalidate');
    setSearchParams(next, { replace: true });

    void api<ExamValidationReport>(`/api/v1/exams/${targetExamId}/validate`, {
      method: 'POST',
      body: JSON.stringify({ revision: targetRevision }),
    })
      .then((report) => {
        setValidationReport(report);
      })
      .catch((err: unknown) => {
        setError(err instanceof ApiError ? err.message : 'Không thể kiểm tra đề.');
      })
      .finally(() => {
        setValidating(false);
      });
  }, [exam?.id, exam?.revision, shouldRevalidate, searchParams, setSearchParams]);

  async function saveBeforeAction() {
    if (isCreateMode || !exam) return null;
    const payload = buildPayload();
    if (!payload) return null;
    const updated = await api<ExamDetail>(`/api/v1/exams/${exam.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ ...payload, revision: exam.revision } satisfies UpdateExamRequest),
    });
    setExam(updated);
    return updated;
  }

  async function handleValidate() {
    if (!exam) return;
    setError(null);
    setNotice(null);
    setValidating(true);
    try {
      const updated = await saveBeforeAction();
      if (!updated) return;
      const report = await api<ExamValidationReport>(`/api/v1/exams/${exam.id}/validate`, {
        method: 'POST',
        body: JSON.stringify({ revision: updated.revision }),
      });
      setValidationReport(report);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể kiểm tra đề.');
    } finally {
      setValidating(false);
    }
  }

  async function handlePublish() {
    if (!exam) return;
    setError(null);
    setNotice(null);
    setPublishing(true);
    try {
      const updated = await saveBeforeAction();
      if (!updated) return;
      const published = await api<ExamDetail>(`/api/v1/exams/${exam.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({ revision: updated.revision }),
      });
      setExam(published);
      hydrateFormFromExam(published, bank);
      setNotice(`Đã công bố đề thành công (phiên bản v${published.published_version ?? 1}).`);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
        const extracted = extractValidationDetails(err.details);
        if (extracted) {
          setValidationReport(extracted);
        }
      } else {
        setError('Không thể công bố đề.');
      }
    } finally {
      setPublishing(false);
    }
  }

  async function handleStartAttempt() {
    if (!exam || starting) return;
    const restart = progress?.remaining_count === 0 && !progress.has_active_attempt;
    if (restart && (!progress.can_start_new_round || !window.confirm(RESTART_CONFIRMATION))) return;
    setError(null);
    setStarting(true);
    try {
      const session = await api<AttemptSessionView>(`/api/v1/exams/${exam.id}/attempts`, {
        method: 'POST',
        ...(restart
          ? {
              body: JSON.stringify({
                restart_after_round: progress.round_number,
              } satisfies components['schemas']['StartAttemptRequest']),
            }
          : {}),
      });
      navigate(`/attempts/${session.id}`, {
        state: { initialSession: session, returnTo: `/exams/${exam.id}` },
      });
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể bắt đầu lượt làm bài.');
      setProgressRefresh((value) => value + 1);
    } finally {
      setStarting(false);
    }
  }

  if (loading) {
    return (
      <div className="surface" role="status" aria-label="Đang tải thông tin đề">
        <div className="loading-line" />
        <div className="loading-line" />
        <p className="muted" style={{ margin: 0 }}>
          Đang tải thông tin đề…
        </p>
      </div>
    );
  }

  const effectiveBankId = exam?.bank_id ?? propBankId ?? bank?.id ?? '';
  const lockActions = saving || validating || publishing;
  const hasActiveAttempt = Boolean(progress?.has_active_attempt || exam?.has_active_attempt);
  const tabs: { id: ExamTab; label: string }[] = [
    { id: 'config', label: 'Cấu hình đề' },
    { id: 'history', label: 'Lịch sử & Thống kê' },
  ];

  const SectionHeading = inDrawer ? 'h3' : 'h2';

  const formContent = (
    <form id="exam-config-form" className="stack exam-config-form" onSubmit={handleSubmit}>
      <section className="exam-config-section">
        <SectionHeading className="heading-sm">Thông tin &amp; Nguồn câu</SectionHeading>
        {bank && (
          <p className="field-hint tabular" style={{ margin: 0 }}>
            Kho nguồn: {bank.question_count} câu hỏi · {chapters.length} chương
          </p>
        )}
        <div className="field">
          <label htmlFor="exam-title">Tiêu đề đề</label>
          <input
            id="exam-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Để trống nếu muốn tự đặt theo phạm vi"
          />
        </div>

        <div className="exam-form-grid">
          <div className="field">
            <label htmlFor="exam-scope-kind">Phạm vi đề</label>
            <Select
              id="exam-scope-kind"
              className="select"
              value={scopeKind}
              onChange={(value) => setScopeKind(value as CreateExamRequest['scope_kind'])}
              options={[
                {
                  value: 'whole_bank',
                  label: bank ? `Cả bộ câu hỏi (${bank.question_count} câu)` : 'Cả bộ câu hỏi',
                },
                { value: 'chapter', label: 'Theo chương' },
                { value: 'mixed', label: 'Đề trộn' },
              ]}
            />
          </div>

          {scopeKind === 'chapter' && (
            <div className="field">
              <label htmlFor="exam-scope-chapter">Chọn chương</label>
              <Select
                id="exam-scope-chapter"
                className="select"
                value={scopeChapterId}
                onChange={(value) => setScopeChapterId(value)}
                options={chapters.map((ch) => ({
                  value: ch.id,
                  label: `${ch.order}. ${ch.title} (${ch.question_count ?? 0} câu)`,
                }))}
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="exam-draw-mode">Cách bốc câu</label>
            <Select
              id="exam-draw-mode"
              className="select"
              value={drawMode}
              onChange={(value) => setDrawMode(value as CreateExamRequest['draw_mode'])}
              options={[
                { value: 'fixed', label: 'Cố định 1 bộ' },
                { value: 'per_attempt', label: 'Bốc mới mỗi lượt' },
                { value: 'non_repeating', label: 'Không lặp câu giữa các lượt' },
              ]}
            />
          </div>
        </div>

        {drawMode === 'non_repeating' && (
          <label className="checkbox">
            <input
              type="checkbox"
              checked={repeatWrongInRound}
              onChange={(e) => {
                const checked = e.target.checked;
                setRepeatWrongInRound(checked);
                setSettings((prev) => ({ ...prev, repeat_wrong_in_round: checked }));
              }}
            />
            <span>
              Giữ lại câu sai/bỏ trống trong vòng ôn (chỉ đánh dấu đã học khi làm đúng)
            </span>
          </label>
        )}

        {scopeKind === 'mixed' && (
          <div className="surface stack-sm">
            <SectionHeading className="heading-sm">Phân bổ đề trộn</SectionHeading>
            <div className="exam-form-grid">
              <div className="field">
                <label htmlFor="exam-total-questions">Tổng số câu</label>
                <input
                  id="exam-total-questions"
                  className="input tabular"
                  type="number"
                  min={1}
                  max={bank && bank.question_count > 0 ? bank.question_count : undefined}
                  placeholder="Nhập tổng số câu"
                  value={totalQuestions}
                  onChange={(e) => setTotalQuestions(e.target.value)}
                />
                {bank && (
                  <span className="field-hint tabular">
                    Tối đa {bank.question_count} câu trong kho
                  </span>
                )}
                {bank && Number.isFinite(parsedTotal) && parsedTotal > bank.question_count && (
                  <span
                    className="field-error tabular"
                    style={{ marginTop: 2, color: 'var(--danger)' }}
                  >
                    Vượt quá số câu hiện có trong kho ({bank.question_count} câu).
                  </span>
                )}
              </div>
              <div className="field">
                <label htmlFor="exam-allocation-mode">Cách phân bổ</label>
                <Select
                  id="exam-allocation-mode"
                  className="select"
                  value={allocationMode}
                  onChange={(value) => setAllocationMode(value as AllocationMode)}
                  options={[
                    { value: 'count', label: 'Số câu' },
                    { value: 'percentage', label: 'Tỷ lệ %' },
                  ]}
                />
              </div>
            </div>

            {chapters.length === 0 ? (
              <p className="muted">Bộ câu hỏi chưa có chương nào.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Chương</th>
                      <th>{allocationMode === 'percentage' ? 'Tỷ lệ (%)' : 'Số câu'}</th>
                      <th>Số câu thực tế sau làm tròn</th>
                    </tr>
                  </thead>
                  <tbody>
                    {chapters.map((ch) => {
                      const available = ch.question_count ?? 0;
                      const resolved = resolvedCounts ? (resolvedCounts[ch.id] ?? 0) : null;
                      const exceeds = resolved !== null && resolved > available;
                      return (
                        <tr key={ch.id}>
                          <td>
                            <div>
                              {ch.order}. {ch.title}
                            </div>
                            <div className="field-hint tabular">Hiện có {available} câu</div>
                          </td>
                          <td>
                            <input
                              aria-label={
                                allocationMode === 'percentage'
                                  ? `Tỷ lệ ${ch.title}`
                                  : `Số câu ${ch.title}`
                              }
                              className="input tabular"
                              type="number"
                              min={0}
                              max={allocationMode === 'count' ? available : undefined}
                              step={allocationMode === 'percentage' ? '0.01' : '1'}
                              value={allocationValues[ch.id] ?? '0'}
                              onChange={(e) =>
                                setAllocationValues((prev) => ({
                                  ...prev,
                                  [ch.id]: e.target.value,
                                }))
                              }
                            />
                          </td>
                          <td
                            className="tabular"
                            data-testid={`resolved-count-${ch.id}`}
                            style={exceeds ? { color: 'var(--danger)' } : undefined}
                          >
                            {resolved !== null ? (
                              <>
                                <div>{`${resolved} / ${available} câu`}</div>
                                {exceeds && (
                                  <div style={{ fontSize: '12px', color: 'var(--danger)' }}>
                                    vượt quá số câu hiện có
                                  </div>
                                )}
                              </>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <p className="field-hint tabular">
              {allocationMode === 'percentage'
                ? `Tổng tỷ lệ hiện tại: ${Math.round(allocationSum * 100) / 100}% (cần bằng 100%)`
                : `Tổng số câu đã phân bổ: ${allocationSum} / ${Number.isFinite(parsedTotal) ? parsedTotal : 0}`}
            </p>
          </div>
        )}
      </section>

      <section className="exam-config-section">
        <SectionHeading className="heading-sm">Chế độ &amp; Thời gian</SectionHeading>
        <div className={isLocalMode ? 'exam-form-grid exam-form-grid-3' : 'exam-form-grid'}>
          <div className="field">
            <label htmlFor="exam-mode">Chế độ làm bài</label>
            <Select
              id="exam-mode"
              className="select"
              value={settings.mode}
              onChange={(value) =>
                setSettings((prev) => ({
                  ...prev,
                  mode: value as ExamSettings['mode'],
                }))
              }
              options={[
                { value: 'practice', label: 'Kiểm tra từng câu' },
                { value: 'exam', label: 'Chấm sau khi nộp' },
              ]}
            />
          </div>

          {!isLocalMode && (
            <div className="field">
              <label htmlFor="exam-access-mode">Quyền truy cập</label>
              <Select
                id="exam-access-mode"
                className="select"
                value={settings.access_mode}
                onChange={(value) =>
                  setSettings((previous) => ({
                    ...previous,
                    access_mode: value as ExamSettings['access_mode'],
                  }))
                }
                options={[
                  { value: 'login_required', label: 'Yêu cầu đăng nhập' },
                  { value: 'name_required', label: 'Yêu cầu nhập tên' },
                  { value: 'anonymous', label: 'Ẩn danh' },
                ]}
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="exam-max-attempts">Giới hạn số lượt</label>
            <input
              id="exam-max-attempts"
              className="input tabular"
              type="number"
              min={1}
              value={maxAttemptsInput}
              onChange={(e) => setMaxAttemptsInput(e.target.value)}
              placeholder="Không giới hạn"
            />
          </div>

          <div className="field">
            <label htmlFor="exam-duration-minutes">Thời lượng (phút)</label>
            <input
              id="exam-duration-minutes"
              className="input tabular"
              type="number"
              min={1}
              value={durationMinutesInput}
              onChange={(e) => setDurationMinutesInput(e.target.value)}
              placeholder="Không giới hạn"
            />
          </div>
        </div>
      </section>

      <section className="exam-config-section">
        <SectionHeading className="heading-sm">Đảo thứ tự &amp; Hiển thị kết quả</SectionHeading>
        <div className="exam-checkbox-groups">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={settings.shuffle_questions}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, shuffle_questions: e.target.checked }))
              }
            />
            <span>Đảo thứ tự câu hỏi</span>
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={settings.shuffle_choices}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, shuffle_choices: e.target.checked }))
              }
            />
            <span>Đảo thứ tự lựa chọn</span>
          </label>

          <span aria-hidden="true" className="exam-checkbox-spacer" />

          <label className="checkbox">
            <input
              type="checkbox"
              checked={settings.show_score}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, show_score: e.target.checked }))
              }
            />
            <span>Hiện điểm sau nộp</span>
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={settings.show_correct_answers}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, show_correct_answers: e.target.checked }))
              }
            />
            <span>Hiện đáp án đúng</span>
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={settings.show_explanation}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, show_explanation: e.target.checked }))
              }
            />
            <span>Hiện giải thích</span>
          </label>
        </div>

        {settings.show_explanation && !settings.show_correct_answers && (
          <div className="notice warn" role="note">
            <span>
              Đang bật Hiện giải thích nhưng tắt Hiện đáp án đúng; lời giải có thể tiết lộ đáp án cho người làm.
            </span>
          </div>
        )}
      </section>

      {(isCreateMode || inDrawer) && !externalActions && (
        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          {onCancel && (
            <button type="button" className="btn" onClick={onCancel} disabled={lockActions}>
              Hủy
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={lockActions}>
            {saving ? 'Đang lưu…' : 'Lưu nháp'}
          </button>
        </div>
      )}
    </form>
  );

  if (isCreateMode || inDrawer) {
    return (
      <div className="stack">
        {error && (
          <div role="alert" className="notice error">
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div role="status" className="notice success">
            <span>{notice}</span>
          </div>
        )}
        {formContent}
      </div>
    );
  }

  return (
    <div className="stack">
      {exam && (
        <div className="page-head">
          <div className="stack-sm">
            <div className="actions">
              <h1>{exam.title}</h1>
              <span className={`badge ${exam.status === 'published' ? 'badge-ok' : ''}`}>
                {exam.status === 'published'
                  ? `Đã công bố v${exam.published_version ?? 1}`
                  : 'Bản nháp'}
              </span>
              <span className="badge">
                {exam.mode === 'practice' ? 'Tự ôn tập' : 'Thi thử'}
              </span>
            </div>
            <p className="muted tabular">
              Bộ câu hỏi: {bank?.title ?? effectiveBankId} · {exam.attempt_count} lượt đã làm
            </p>
          </div>

          <div className="actions" role="group" aria-label="Thao tác đề">
            <button
              type="submit"
              form="exam-config-form"
              className="btn"
              style={{ minWidth: 124 }}
              disabled={lockActions}
            >
              <Save size={16} strokeWidth={1.75} aria-hidden="true" />
              {saving ? 'Đang lưu…' : 'Lưu nháp'}
            </button>
            <button
              type="button"
              className="btn"
              style={{ minWidth: 152 }}
              disabled={lockActions}
              onClick={() => {
                setExamTab('config');
                void handleValidate();
              }}
            >
              <ListChecks size={16} strokeWidth={1.75} aria-hidden="true" />
              {validating ? 'Đang kiểm tra…' : 'Kiểm tra đề'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ minWidth: 148 }}
              disabled={lockActions}
              onClick={() => {
                setExamTab('config');
                void handlePublish();
              }}
            >
              <Send size={16} strokeWidth={1.75} aria-hidden="true" />
              {publishing ? 'Đang công bố…' : 'Công bố đề'}
            </button>
            {exam.status === 'published' &&
              (!progress ||
                progress.remaining_count > 0 ||
                progress.has_active_attempt ||
                progress.can_start_new_round) && (
                <button
                  type="button"
                  className="btn"
                  disabled={
                    starting ||
                    (exam.draw_mode === 'non_repeating' && (progressLoading || !!progressError))
                  }
                  onClick={() => void handleStartAttempt()}
                >
                  <Play size={16} strokeWidth={1.75} aria-hidden="true" />
                  {starting
                    ? 'Đang mở lượt…'
                    : progress?.remaining_count === 0 && !progress.has_active_attempt
                      ? 'Bắt đầu vòng ôn mới'
                      : hasActiveAttempt
                        ? 'Tiếp tục làm bài'
                        : 'Bắt đầu làm bài'}
                </button>
              )}
          </div>
        </div>
      )}

      {exam && progress && <DrawProgress progress={progress} />}
      {exam && exam.draw_mode === 'non_repeating' && progressLoading && (
        <p role="status" className="muted">
          Đang tải tiến độ ôn…
        </p>
      )}
      {progressError && (
        <div className="notice error actions" style={{ justifyContent: 'space-between' }}>
          <span role="alert">{progressError}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setProgressRefresh((value) => value + 1)}
          >
            Thử lại tiến độ
          </button>
        </div>
      )}
      {progress &&
        progress.remaining_count === 0 &&
        !progress.has_active_attempt &&
        !progress.can_start_new_round && (
          <p role="status" className="notice">
            Bạn đã dùng hết lượt làm bài.
          </p>
        )}

      {error && (
        <div role="alert" className="notice error">
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div role="status" className="notice success">
          <span>{notice}</span>
        </div>
      )}

      {exam && (
        <nav ref={tabsNavRef} className="bank-tabs" role="tablist" aria-label="Các phần của đề">
          {tabs.map((t) => (
            <button
              key={t.id}
              id={`exam-tab-${t.id}`}
              type="button"
              role="tab"
              className="seg-btn"
              aria-selected={examTab === t.id}
              aria-controls={`exam-panel-${t.id}`}
              onClick={() => setExamTab(t.id)}
            >
              {examTab === t.id && (
                <span className="seg-indicator seg-indicator-pill" aria-hidden="true" />
              )}
              <span className="seg-label">{t.label}</span>
            </button>
          ))}
        </nav>
      )}

      <div
        id="exam-panel-config"
        role="tabpanel"
        aria-labelledby="exam-tab-config"
        hidden={examTab !== 'config'}
        className="stack"
      >
        <section className="surface stack">{formContent}</section>

        {effectiveBankId && (
          <ExamValidationPanel
            bankId={effectiveBankId}
            report={validationReport}
            returnTo={exam?.id ? `/exams/${exam.id}?revalidate=1` : undefined}
          />
        )}
      </div>

      {exam && examTab === 'history' && (
        <div
          id="exam-panel-history"
          role="tabpanel"
          aria-labelledby="exam-tab-history"
          className="stack"
        >
          <div className="actions">
            <Link className="btn" to={`/exams/${exam.id}/analytics`}>
              <BarChart3 size={16} strokeWidth={1.75} aria-hidden="true" />
              Xem thống kê
            </Link>
          </div>
          <AttemptHistory examId={exam.id} />
        </div>
      )}
    </div>
  );
}
