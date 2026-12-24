import { BarChart3, ListChecks, Play, Save, Send } from 'lucide-react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import AccordionSection from '../../components/AccordionSection';
import Select from '../../components/Select';
import { useOptionalAuth } from '../auth/AuthContext';
import AttemptHistory from '../attempts/AttemptHistory';
import DrawProgress, { RESTART_CONFIRMATION } from '../attempts/DrawProgress';
import ExamValidationPanel, { type ValidationReportDisplay } from './ExamValidationPanel';

const TAB_EASE = [0.22, 1, 0.36, 1] as const;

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
type ExamPreset = 'practice' | 'exam';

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
  totalQuestions: '10',
  allocationMode: 'count',
  allocationValues: {},
  drawMode: 'non_repeating',
  settings: DEFAULT_SETTINGS,
  repeatWrongInRound: true,
  maxAttemptsInput: '',
  durationMinutesInput: '',
});

function matchesPracticePreset(
  drawMode: CreateExamRequest['draw_mode'],
  settings: ExamSettings,
  scopeKind: CreateExamRequest['scope_kind'],
): boolean {
  return (
    scopeKind === 'whole_bank' &&
    drawMode === 'non_repeating' &&
    settings.mode === 'practice' &&
    settings.access_mode === 'login_required' &&
    settings.duration_minutes == null &&
    settings.max_attempts == null &&
    !settings.shuffle_questions &&
    !settings.shuffle_choices &&
    settings.show_score &&
    settings.show_correct_answers &&
    settings.show_explanation &&
    Boolean(settings.repeat_wrong_in_round)
  );
}

function matchesTimedPreset(
  drawMode: CreateExamRequest['draw_mode'],
  settings: ExamSettings,
  scopeKind: CreateExamRequest['scope_kind'],
): boolean {
  return (
    scopeKind === 'whole_bank' &&
    drawMode === 'per_attempt' &&
    settings.mode === 'exam' &&
    settings.access_mode === 'login_required' &&
    settings.duration_minutes === 30 &&
    settings.max_attempts == null &&
    settings.shuffle_questions &&
    settings.shuffle_choices &&
    settings.show_score &&
    !settings.show_correct_answers &&
    !settings.show_explanation &&
    !settings.repeat_wrong_in_round
  );
}

function hasCustomConfig(exam: ExamDetail): boolean {
  return (
    !matchesPracticePreset(exam.draw_mode, exam.settings, exam.scope_kind) &&
    !matchesTimedPreset(exam.draw_mode, exam.settings, exam.scope_kind)
  );
}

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
  const auth = useOptionalAuth();
  const isLocalMode = auth?.authMode === 'local';
  const reducedMotion = useReducedMotion();
  const segTransition = {
    duration: reducedMotion ? 0 : 0.22,
    ease: TAB_EASE,
  };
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
  const [validationReport, setValidationReport] = useState<ValidationReportDisplay | null>(null);

  // Form state — default preset: "Tự ôn tập"
  const [title, setTitle] = useState('');
  const [scopeKind, setScopeKind] = useState<CreateExamRequest['scope_kind']>('whole_bank');
  const [scopeChapterId, setScopeChapterId] = useState('');
  const [totalQuestions, setTotalQuestions] = useState('10');
  const [allocationMode, setAllocationMode] = useState<AllocationMode>('count');
  const [allocationValues, setAllocationValues] = useState<Record<string, string>>({});
  const [drawMode, setDrawMode] = useState<CreateExamRequest['draw_mode']>('non_repeating');
  const [settings, setSettings] = useState<ExamSettings>(DEFAULT_SETTINGS);
  const [repeatWrongInRound, setRepeatWrongInRound] = useState(true);
  const [maxAttemptsInput, setMaxAttemptsInput] = useState('');
  const [durationMinutesInput, setDurationMinutesInput] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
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
      loadedExam.total_questions != null ? String(loadedExam.total_questions) : '10';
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
    const hasValidationProblems = Boolean(
      loadedExam.latest_validation &&
        (loadedExam.latest_validation.blocking_issues.length > 0 ||
          loadedExam.latest_validation.warnings.length > 0),
    );
    if (hasCustomConfig(loadedExam) || hasValidationProblems) {
      setAdvancedOpen(true);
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

  const activePreset = useMemo<ExamPreset | null>(() => {
    const parsedMax = maxAttemptsInput.trim() ? Number(maxAttemptsInput.trim()) : null;
    const parsedDuration = durationMinutesInput.trim() ? Number(durationMinutesInput.trim()) : null;
    const snapshot: ExamSettings = {
      ...settings,
      repeat_wrong_in_round: drawMode === 'non_repeating' ? repeatWrongInRound : false,
      max_attempts: parsedMax,
      duration_minutes: parsedDuration,
    };
    if (matchesPracticePreset(drawMode, snapshot, scopeKind)) return 'practice';
    if (matchesTimedPreset(drawMode, snapshot, scopeKind)) return 'exam';
    return null;
  }, [drawMode, durationMinutesInput, maxAttemptsInput, repeatWrongInRound, scopeKind, settings]);

  function applyPreset(preset: ExamPreset) {
    setError(null);
    if (preset === 'practice') {
      setScopeKind('whole_bank');
      setDrawMode('non_repeating');
      setDurationMinutesInput('');
      setMaxAttemptsInput('');
      setRepeatWrongInRound(true);
      setSettings((prev) => ({
        ...prev,
        mode: 'practice',
        duration_minutes: null,
        max_attempts: null,
        shuffle_questions: false,
        shuffle_choices: false,
        show_score: true,
        show_correct_answers: true,
        show_explanation: true,
        repeat_wrong_in_round: true,
      }));
      return;
    }
    setScopeKind('whole_bank');
    setDrawMode('per_attempt');
    setDurationMinutesInput('30');
    setMaxAttemptsInput('');
    setRepeatWrongInRound(false);
    setSettings((prev) => ({
      ...prev,
      mode: 'exam',
      duration_minutes: 30,
      max_attempts: null,
      shuffle_questions: true,
      shuffle_choices: true,
      show_score: true,
      show_correct_answers: false,
      show_explanation: false,
      repeat_wrong_in_round: false,
    }));
  }

  function buildPayload(): CreateExamRequest | null {
    const parsedMax = maxAttemptsInput.trim() ? Number(maxAttemptsInput.trim()) : null;
    if (parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax < 1)) {
      setError('Giới hạn số lượt phải là số nguyên dương hoặc để trống.');
      setAdvancedOpen(true);
      return null;
    }
    const parsedDuration = durationMinutesInput.trim() ? Number(durationMinutesInput.trim()) : null;
    if (parsedDuration !== null && (!Number.isInteger(parsedDuration) || parsedDuration < 1)) {
      setError('Thời lượng (phút) phải là số nguyên dương hoặc để trống.');
      setAdvancedOpen(true);
      return null;
    }

    let allocations: ChapterAllocationRule[] = [];
    let resolvedTotal: number | null = null;
    let resolvedChapter: string | null = null;

    if (scopeKind === 'chapter') {
      resolvedChapter = scopeChapterId || chapters[0]?.id || null;
      if (!resolvedChapter) {
        setError('Vui lòng chọn chương cho đề theo chương.');
        setAdvancedOpen(true);
        return null;
      }
    } else if (scopeKind === 'mixed') {
      if (!Number.isInteger(parsedTotal) || parsedTotal < 1) {
        setError('Tổng số câu cho đề trộn phải là số nguyên dương.');
        setAdvancedOpen(true);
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
      setAdvancedOpen(true);
    } finally {
      setSaving(false);
    }
  }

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
      if (report.blocking_issues.length > 0 || report.warnings.length > 0) {
        setAdvancedOpen(true);
      }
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
          setAdvancedOpen(true);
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
      navigate(`/attempts/${session.id}`, { state: { initialSession: session } });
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
  const tabs: { id: ExamTab; label: string }[] = [
    { id: 'config', label: 'Cấu hình đề' },
    { id: 'history', label: 'Lịch sử & Thống kê' },
  ];

  const SectionHeading = inDrawer ? 'h3' : 'h2';

  const formContent = (
    <form id="exam-config-form" className="stack" onSubmit={handleSubmit}>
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

      <div className="stack-sm">
        <SectionHeading className="heading-sm">Chọn nhanh chế độ</SectionHeading>
        <div className="preset-grid" role="group" aria-label="Chế độ chọn nhanh">
          <button
            type="button"
            className="preset-card"
            aria-pressed={activePreset === 'practice'}
            onClick={() => applyPreset('practice')}
          >
            <span className="preset-title">Tự ôn tập</span>
            <span className="preset-desc">
              Không giới hạn giờ · Bốc không lặp · Hiện đáp án và giải thích
            </span>
          </button>
          <button
            type="button"
            className="preset-card"
            aria-pressed={activePreset === 'exam'}
            onClick={() => applyPreset('exam')}
          >
            <span className="preset-title">Thi thử tính giờ</span>
            <span className="preset-desc">
              30 phút · Đảo câu/lựa chọn · Hiện điểm sau nộp
            </span>
          </button>
        </div>
      </div>

      <AccordionSection
        title="Tùy chỉnh nâng cao"
        open={advancedOpen}
        onToggle={setAdvancedOpen}
      >

        <div className="stack">
          <div className="exam-form-grid">
            <div className="field">
              <label htmlFor="exam-scope-kind">Phạm vi đề</label>
              <Select
                id="exam-scope-kind"
                className="select"
                value={scopeKind}
                onChange={(value) => setScopeKind(value as CreateExamRequest['scope_kind'])}
                options={[
                  { value: 'whole_bank', label: 'Cả bộ câu hỏi' },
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
                    label: `${ch.order}. ${ch.title}`,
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
              {drawMode === 'non_repeating' && (
                <p className="field-hint">
                  Mỗi lượt chỉ bốc các câu chưa gặp trong vòng ôn hiện tại; lượt cuối có thể ít câu hơn. Tiến độ tính riêng theo từng phiên bản công bố.
                </p>
              )}
            </div>
          </div>

          {drawMode === 'non_repeating' && (
            <div className="stack-sm">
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
              <p className="field-hint" style={{ margin: 0 }}>
                Câu làm sai hoặc bỏ trống sẽ quay lại ở các lượt sau cho tới khi bạn trả lời đúng.
              </p>
            </div>
          )}

          {scopeKind === 'mixed' && (
            <div className="surface stack-sm">
              <SectionHeading className="heading-sm">Phân bổ đề trộn</SectionHeading>
              {drawMode === 'non_repeating' && (
                <p className="field-hint">
                  Khi chương hết câu mới, đề lấy bù từ chương có phân bổ lớn hơn 0. Phân bổ có thể
                  thay đổi ở các lượt sau.
                </p>
              )}
              <div className="exam-form-grid">
                <div className="field">
                  <label htmlFor="exam-total-questions">Tổng số câu</label>
                  <input
                    id="exam-total-questions"
                    className="input tabular"
                    type="number"
                    min={1}
                    value={totalQuestions}
                    onChange={(e) => setTotalQuestions(e.target.value)}
                  />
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
                      {chapters.map((ch) => (
                        <tr key={ch.id}>
                          <td>
                            {ch.order}. {ch.title}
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
                          <td className="tabular" data-testid={`resolved-count-${ch.id}`}>
                            {resolvedCounts ? `${resolvedCounts[ch.id] ?? 0} câu` : '—'}
                          </td>
                        </tr>
                      ))}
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
                  { value: 'practice', label: 'Luyện tập (kiểm tra từng câu)' },
                  { value: 'exam', label: 'Kiểm tra (chấm sau khi nộp)' },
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

          <div className="stack-sm">
            <SectionHeading className="heading-sm">Đảo thứ tự &amp; Hiển thị kết quả</SectionHeading>
            <div className="checkbox-grid">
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
          </div>
        </div>
      </AccordionSection>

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
              disabled={lockActions}
            >
              <Save size={16} strokeWidth={1.75} aria-hidden="true" />
              {saving ? 'Đang lưu…' : 'Lưu nháp'}
            </button>
            <button
              type="button"
              className="btn"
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
                      : progress?.has_active_attempt
                        ? 'Tiếp tục làm bài'
                        : 'Bắt đầu / Tiếp tục làm bài'}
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
        <LayoutGroup id="exam-builder-tabs">
          <nav className="bank-tabs" role="tablist" aria-label="Các phần của đề">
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
                  <motion.span
                    layoutId="exam-builder-tab-pill"
                    className="seg-indicator seg-indicator-pill"
                    transition={segTransition}
                    aria-hidden="true"
                  />
                )}
                <span className="seg-label">{t.label}</span>
              </button>
            ))}
          </nav>
        </LayoutGroup>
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
          <ExamValidationPanel bankId={effectiveBankId} report={validationReport} />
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
