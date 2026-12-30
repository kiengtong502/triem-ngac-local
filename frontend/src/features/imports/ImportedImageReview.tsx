import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Crop, RefreshCw } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { apiUrl } from '../../api/baseUrl';
import { api, ApiError, createRequestId } from '../../api/client';
import type { components } from '../../api/types';
import ImageLightboxModal from '../../components/ImageLightboxModal';
import Select from '../../components/Select';
import { useHorizontalPaginationPill } from '../../lib/useHorizontalPaginationPill';
import { usePaginationAnchor } from '../../lib/usePaginationAnchor';
import { useReloadFeedback } from '../../lib/useReloadFeedback';
import { buildPageSlots } from '../library/BankList';
import { formatImportErrorCode } from '../library/issueLabels';
import PdfRegionPicker, { type PdfRegionTarget } from './PdfRegionPicker';

type Page = components['schemas']['ImageCandidatePage'];
type Candidate = components['schemas']['ImageCandidateView'];
type Question = components['schemas']['QuestionDraft'];
type Target = components['schemas']['ImageResolutionTarget'];
type Action = components['schemas']['ImageResolution'];

const IMAGE_PAGE_SIZE = 10;
const QUESTION_PAGE_SIZE = 50;

const labels: Record<string, string> = {
  pending: 'Chờ kiểm tra',
  blocked: 'Không đọc được',
  applied: 'Đã gắn',
  ignored: 'Đã bỏ qua',
};

function stateBadge(state: string): string {
  if (state === 'applied') return 'badge badge-ok';
  if (state === 'blocked') return 'badge badge-err';
  if (state === 'pending') return 'badge badge-warn';
  return 'badge';
}

export default function ImportedImageReview({
  bankId,
  importId,
  dirty = false,
  initialRegionTarget = null,
  hideHeading = false,
  externalEpoch = 0,
  hideReloadButton = false,
  onReloadComplete,
}: {
  bankId: string;
  importId: string;
  dirty?: boolean;
  initialRegionTarget?: PdfRegionTarget | null;
  hideHeading?: boolean;
  externalEpoch?: number;
  hideReloadButton?: boolean;
  onReloadComplete?: (succeeded: boolean) => void;
}) {
  const prefersReduced = useReducedMotion();
  const reloadFeedback = useReloadFeedback();
  const onReloadCompleteRef = useRef(onReloadComplete);
  onReloadCompleteRef.current = onReloadComplete;
  const [page, setPage] = useState<Page | null>(null);
  const [state, setState] = useState('');
  const [offset, setOffset] = useState(0);
  const [loadedImageOffset, setLoadedImageOffset] = useState(0);
  const [loadedImageState, setLoadedImageState] = useState('');
  const [imagePageLoading, setImagePageLoading] = useState(false);
  const [questionOffset, setQuestionOffset] = useState(0);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [epoch, setEpoch] = useState(0);
  const [pending, setPending] = useState(false);
  const [regionTarget, setRegionTarget] = useState<PdfRegionTarget | null>(initialRegionTarget);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const paginationBarRef = useRef<HTMLDivElement>(null);
  const imagePaginationNavRef = useRef<HTMLElement>(null);
  const questionPaginationNavRef = useRef<HTMLElement>(null);

  const loadedImagePageKey = `${importId}:${loadedImageState}:${loadedImageOffset}`;
  const isImagePagePending =
    imagePageLoading &&
    page !== null &&
    loadedImagePageKey !== `${importId}:${state}:${offset}`;

  const { captureAnchor: captureImageAnchor } = usePaginationAnchor({
    navRef: paginationBarRef,
    dataKey: loadedImagePageKey,
    resetKey: `${importId}:${state}`,
  });

  useEffect(() => {
    if (initialRegionTarget) {
      setRegionTarget(initialRegionTarget);
    }
  }, [initialRegionTarget]);

  const load = useCallback(async () => {
    return api<Page>(
      `/api/v1/imports/${importId}/images?offset=${offset}&limit=10${state ? `&state=${state}` : ''}`,
    );
  }, [importId, offset, state]);

  useEffect(() => {
    let active = true;
    let succeeded = false;
    setImagePageLoading(true);
    void load()
      .then((data) => {
        succeeded = true;
        if (active) {
          setPage(data);
          setLoadedImageOffset(offset);
          setLoadedImageState(state);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Không thể tải ảnh từ tài liệu.');
      })
      .finally(() => {
        if (active) {
          setImagePageLoading(false);
          reloadFeedback.finish(succeeded);
          onReloadCompleteRef.current?.(succeeded);
        }
      });
    return () => {
      active = false;
    };
  }, [load, epoch, externalEpoch, offset, state, reloadFeedback.finish]);

  useEffect(() => {
    let active = true;
    void api<components['schemas']['QuestionPage']>(
      `/api/v1/banks/${bankId}/questions?offset=${questionOffset}&limit=50`,
    )
      .then((data) => {
        if (active) {
          setQuestions(data.items);
          setTotal(data.total);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Không thể tải câu hỏi đích.');
      });
    return () => {
      active = false;
    };
  }, [bankId, questionOffset, epoch, externalEpoch]);

  async function resolve(action: Action) {
    if (!page || inFlight.current || dirty) return;
    inFlight.current = true;
    const body = { bank_revision: page.bank_revision, actions: [action] };
    const payload = JSON.stringify(body);
    if (request.current?.payload !== payload) {
      request.current = { payload, id: createRequestId() };
    }
    setPending(true);
    setError('');
    try {
      const result = await api<components['schemas']['ImageResolutionResult']>(
        `/api/v1/imports/${importId}/image-resolutions`,
        {
          method: 'POST',
          body: JSON.stringify({ ...body, request_id: request.current.id }),
        },
      );
      const oldState = page.items.find((c) => c.id === action.candidate_id)?.state ?? 'pending';
      const newState = action.action === 'apply' ? 'applied' : 'ignored';
      setPage(
        (prev) =>
          prev && {
            ...prev,
            bank_revision: result.bank_revision,
            counts: {
              ...prev.counts,
              [oldState]: Math.max(0, (prev.counts[oldState] ?? 0) - 1),
              [newState]: (prev.counts[newState] ?? 0) + 1,
            },
            items: prev.items.map((c) =>
              c.id === action.candidate_id
                ? {
                    ...c,
                    state: action.action === 'apply' ? 'applied' : 'ignored',
                    revision: c.revision + 1,
                  }
                : c,
            ),
          },
      );
      setQuestions((prev) =>
        prev.map((q) => ({
          ...q,
          revision: result.question_revisions[q.id] ?? q.revision,
        })),
      );
      request.current = null;
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Không thể xác nhận ảnh. Hãy thử lại.',
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  const totalImagePages = page ? Math.max(1, Math.ceil(page.total / IMAGE_PAGE_SIZE)) : 1;
  const currentImagePage = Math.floor(offset / IMAGE_PAGE_SIZE) + 1;
  const imagePageSlots = buildPageSlots(currentImagePage, totalImagePages);
  const imageStart = page && page.total > 0 ? offset + 1 : 0;
  const imageEnd = page ? Math.min(offset + IMAGE_PAGE_SIZE, page.total) : 0;

  const totalQuestionPages = Math.max(1, Math.ceil(total / QUESTION_PAGE_SIZE));
  const currentQuestionPage = Math.floor(questionOffset / QUESTION_PAGE_SIZE) + 1;
  const questionPageSlots = buildPageSlots(currentQuestionPage, totalQuestionPages);
  const questionStart = total > 0 ? questionOffset + 1 : 0;
  const questionEnd = Math.min(questionOffset + QUESTION_PAGE_SIZE, total);

  useHorizontalPaginationPill(imagePaginationNavRef, currentImagePage, Boolean(prefersReduced));
  useHorizontalPaginationPill(
    questionPaginationNavRef,
    currentQuestionPage,
    Boolean(prefersReduced),
  );

  const reloadButton = (
    <button
      type="button"
      className="btn"
      disabled={pending}
      aria-busy={reloadFeedback.isReloading || undefined}
      title="Tải lại trạng thái và phiên bản"
      style={hideHeading ? { marginLeft: 'auto' } : undefined}
      onClick={() => {
        reloadFeedback.start();
        setEpoch((e) => e + 1);
      }}
    >
      <RefreshCw
        size={15}
        strokeWidth={1.75}
        aria-hidden="true"
        className={reloadFeedback.isReloading ? 'reload-icon-spin' : undefined}
      />
      {reloadFeedback.label}
    </button>
  );

  return (
    <section className="stack" aria-label="Ảnh từ tài liệu">
      {!hideHeading && (
        <div className="section-head" style={{ margin: 0 }}>
          <div>
            <h2>Ảnh từ tài liệu</h2>
          </div>
          {!hideReloadButton && reloadButton}
        </div>
      )}

      {dirty && (
        <p role="status" className="notice warn" style={{ margin: 0 }}>
          Lưu hoặc hủy bản nháp câu hỏi trước khi xác nhận ảnh.
        </p>
      )}
      {error && (
        <p role="alert" className="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}

      <div className="row image-review-toolbar" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ minWidth: 180 }}>
          Trạng thái
          <Select
            className="select"
            value={state}
            onChange={(value) => {
              setState(value);
              setOffset(0);
            }}
            options={[
              { value: '', label: 'Tất cả' },
              ...Object.entries(labels).map(([key, label]) => ({
                value: key,
                label,
              })),
            ]}
          />
        </label>
        {hideHeading && !hideReloadButton && reloadButton}
      </div>

      {page && (
        <>
          {page.source_kind === 'pdf' && (
            <PdfRegionPicker
              importId={importId}
              documentId={page.document_id}
              pages={
                (page.discovery.pages ?? []) as {
                  page: number;
                  width: number;
                  height: number;
                }[]
              }
              disabled={dirty || pending}
              target={regionTarget}
              onCreated={() => setEpoch((e) => e + 1)}
            />
          )}

          <p className="field-hint" style={{ margin: 0 }}>
            {page.discovery.state === 'partial'
              ? 'Quét một phần: còn hình cần kiểm tra trong nguồn.'
              : page.discovery.state === 'not_processed'
                ? 'Nguồn cũ chưa được quét ảnh.'
                : 'Đã quét nguồn ảnh.'}{' '}
            ·{' '}
            <span className="tabular">
              {Object.entries(page.counts)
                .map(([key, count]) => `${count} ${labels[key] ?? key}`)
                .join(' / ')}
            </span>
          </p>

          <DiscoveryIssues
            discovery={page.discovery}
            canPickPdfRegion={page.source_kind === 'pdf'}
            onPickRegion={(targetPage, targetBbox) =>
              setRegionTarget({ page: targetPage, bbox: targetBbox ?? null, nonce: Date.now() })
            }
          />

          <div className="image-review-list">
            {page.items.length > 0 ? (
              <motion.div
                key={loadedImagePageKey}
                className="surface"
                initial={prefersReduced ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: isImagePagePending ? 0.65 : 1, y: 0 }}
                transition={
                  prefersReduced
                    ? { duration: 0 }
                    : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                }
              >
                {page.items.map((candidate) => (
                  <CandidateCard
                    key={candidate.id}
                    candidate={candidate}
                    questions={questions}
                    disabled={pending || dirty}
                    onResolve={resolve}
                  />
                ))}
              </motion.div>
            ) : (
              <motion.div
                key={loadedImagePageKey}
                className="surface"
                initial={prefersReduced ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: isImagePagePending ? 0.65 : 1, y: 0 }}
                transition={
                  prefersReduced
                    ? { duration: 0 }
                    : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                }
              >
                <p className="muted" style={{ margin: 0 }}>
                  Không có ảnh ở trạng thái này.
                </p>
              </motion.div>
            )}
          </div>

          <div ref={paginationBarRef} className="image-review-pagination-bar">
            <div className="image-review-pagination-row">
              <span className="tabular field-hint">
                Ảnh {imageStart}–{imageEnd} / {page.total}
              </span>
              {totalImagePages > 1 && (
                <nav
                  ref={imagePaginationNavRef}
                  className="pagination image-review-pagination"
                  aria-label="Phân trang ảnh tài liệu"
                >
                  <button
                    type="button"
                    disabled={pending || currentImagePage <= 1}
                    aria-label="Ảnh trước"
                    onClick={() => {
                      if (currentImagePage > 1) {
                        captureImageAnchor();
                        setOffset((n) => Math.max(0, n - IMAGE_PAGE_SIZE));
                      }
                    }}
                  >
                    <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  {imagePageSlots.map((slot, idx) =>
                    slot === '…' ? (
                      <span key={`img-dots-${idx}`} className="dots" aria-hidden="true">
                        …
                      </span>
                    ) : (
                      <button
                        key={slot}
                        type="button"
                        disabled={pending}
                        aria-current={slot === currentImagePage ? 'page' : undefined}
                        aria-label={`Trang ảnh ${slot}`}
                        onClick={() => {
                          const nextOffset = (slot - 1) * IMAGE_PAGE_SIZE;
                          if (nextOffset !== offset) {
                            captureImageAnchor();
                            setOffset(nextOffset);
                          }
                        }}
                      >
                        {slot === currentImagePage && (
                          <span className="pagination-active-bg" aria-hidden="true" />
                        )}
                        <span className="pagination-label">{slot}</span>
                      </button>
                    ),
                  )}
                  <button
                    type="button"
                    disabled={pending || currentImagePage >= totalImagePages}
                    aria-label="Ảnh tiếp"
                    onClick={() => {
                      if (currentImagePage < totalImagePages) {
                        captureImageAnchor();
                        setOffset((n) => n + IMAGE_PAGE_SIZE);
                      }
                    }}
                  >
                    <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </nav>
              )}
            </div>

            <div className="image-review-pagination-row">
              <span className="tabular field-hint">
                Câu hỏi đích: {questionStart}–{questionEnd} / {total}
              </span>
              {totalQuestionPages > 1 && (
                <nav
                  ref={questionPaginationNavRef}
                  className="pagination image-review-pagination"
                  aria-label="Phân trang câu hỏi đích"
                >
                  <button
                    type="button"
                    disabled={currentQuestionPage <= 1}
                    aria-label="Câu trước"
                    onClick={() => setQuestionOffset((n) => Math.max(0, n - QUESTION_PAGE_SIZE))}
                  >
                    <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  {questionPageSlots.map((slot, idx) =>
                    slot === '…' ? (
                      <span key={`q-dots-${idx}`} className="dots" aria-hidden="true">
                        …
                      </span>
                    ) : (
                      <button
                        key={slot}
                        type="button"
                        aria-current={slot === currentQuestionPage ? 'page' : undefined}
                        aria-label={`Trang câu hỏi ${slot}`}
                        onClick={() => setQuestionOffset((slot - 1) * QUESTION_PAGE_SIZE)}
                      >
                        {slot === currentQuestionPage && (
                          <span className="pagination-active-bg" aria-hidden="true" />
                        )}
                        <span className="pagination-label">{slot}</span>
                      </button>
                    ),
                  )}
                  <button
                    type="button"
                    disabled={currentQuestionPage >= totalQuestionPages}
                    aria-label="Câu tiếp"
                    onClick={() => setQuestionOffset((n) => n + QUESTION_PAGE_SIZE)}
                  >
                    <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </nav>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function DiscoveryIssues({
  discovery,
  canPickPdfRegion = false,
  onPickRegion,
}: {
  discovery: Record<string, unknown>;
  canPickPdfRegion?: boolean;
  onPickRegion?: (page: number, bbox?: [number, number, number, number] | null) => void;
}) {
  const issues = Array.isArray(discovery.issues)
    ? discovery.issues.filter(
        (i): i is Record<string, unknown> => Boolean(i) && typeof i === 'object',
      )
    : [];
  const additional =
    typeof discovery.additional_issues === 'number' ? discovery.additional_issues : 0;
  if (!issues.length && !additional) return null;
  return (
    <div className="notice warn stack-sm" aria-label="Chi tiết cảnh báo quét ảnh">
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {issues.map((issue, index) => {
          const code = String(issue.code ?? 'image_discovery_error');
          const isMathWarning = code === 'pdf_complex_math_suspected';
          const locator =
            issue.locator && typeof issue.locator === 'object'
              ? (issue.locator as Record<string, unknown>)
              : {};
          const rawPage = locator.page ?? issue.page;
          const pageNum =
            typeof rawPage === 'number' && Number.isFinite(rawPage) && rawPage >= 1
              ? rawPage
              : null;
          const bbox = Array.isArray(locator.bbox) ? locator.bbox : [];
          const validBbox =
            bbox.length === 4 && bbox.every((n) => typeof n === 'number' && Number.isFinite(n))
              ? (bbox as [number, number, number, number])
              : null;
          const blocks = Array.isArray(locator.block_ids) ? locator.block_ids : [];
          const formatted = formatImportErrorCode(
            code,
            issue.message ? String(issue.message) : undefined,
          );
          return (
            <li key={index}>
              <strong>{formatted.label}</strong>
              {formatted.detail && <p style={{ margin: '4px 0 0' }}>{formatted.detail}</p>}
              {rawPage != null && <p style={{ margin: '2px 0 0' }}>Trang {String(rawPage)}</p>}
              {!isMathWarning && bbox.length > 0 && (
                <p style={{ margin: '2px 0 0' }}>Vùng {bbox.map(String).join(', ')}</p>
              )}
              {!isMathWarning && blocks.length > 0 && (
                <p style={{ margin: '2px 0 0' }}>Khối nguồn {blocks.map(String).join(', ')}</p>
              )}
              {!isMathWarning && Boolean(locator.source_key) && (
                <p style={{ margin: '2px 0 0' }}>Vị trí nguồn {String(locator.source_key)}</p>
              )}
              {canPickPdfRegion && onPickRegion && pageNum != null && (
                <div className="actions" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onPickRegion(pageNum, validBbox)}
                  >
                    <Crop size={14} strokeWidth={1.75} aria-hidden="true" />
                    Mở cắt vùng ảnh trang {pageNum}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {additional > 0 && (
        <p style={{ margin: 0 }}>Còn {additional} cảnh báo khác chưa hiển thị.</p>
      )}
    </div>
  );
}

function CandidateCard({
  candidate: c,
  questions,
  disabled,
  onResolve,
}: {
  candidate: Candidate;
  questions: Question[];
  disabled: boolean;
  onResolve: (action: Action) => Promise<void>;
}) {
  const [alt, setAlt] = useState('');
  const [questionId, setQuestionId] = useState('');
  const [choiceId, setChoiceId] = useState('');
  const [position, setPosition] = useState('');
  const [targets, setTargets] = useState<Target[]>([]);
  const [large, setLarge] = useState(false);

  const selected = questions.find((q) => q.id === questionId);
  const resolved = c.state === 'applied' || c.state === 'ignored';
  const suggestion = c.suggestions[0];
  const proposed = (suggestion?.targets ?? []) as {
    question_id: string;
    choice_id?: string | null;
  }[];

  function addTarget() {
    if (!selected) return;
    if (targets.some((t) => t.question_id === questionId && t.choice_id === (choiceId || null))) {
      return;
    }
    setTargets((prev) => [
      ...prev,
      {
        question_id: questionId,
        choice_id: choiceId || null,
        question_revision: selected.revision,
        position: position === '' ? null : Number(position),
      },
    ]);
  }

  const currentTargets = targets.map((t) => ({
    ...t,
    question_revision:
      questions.find((q) => q.id === t.question_id)?.revision ?? t.question_revision,
  }));

  return (
    <article
      className="review-row import-image-card"
      aria-label={`Ảnh nguồn ${c.source_key}`}
    >
      <div className="stack-sm">
        {c.asset_id ? (
          <>
            <button
              type="button"
              className="import-image-thumb-btn"
              aria-label={`Xem lớn: Ảnh chờ kiểm tra ${c.source_key}`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.focus();
                setLarge(true);
              }}
            >
              <img
                className="import-image-thumb"
                src={apiUrl(`/api/v1/images/${c.asset_id}`)}
                alt={`Ảnh chờ kiểm tra ${c.source_key}`}
              />
            </button>
            {large &&
              createPortal(
                <ImageLightboxModal
                  title={String(c.locator.alt_hint || `Ảnh nguồn ${c.source_key}`)}
                  src={apiUrl(`/api/v1/images/${c.asset_id}`)}
                  alt={`Ảnh chờ kiểm tra ${c.source_key}`}
                  onClose={() => setLarge(false)}
                />,
                document.body,
              )}
          </>
        ) : (
          <div className="notice" style={{ padding: 12 }}>
            Chưa có ảnh xem trước
          </div>
        )}
      </div>

      <div className="stack-sm">
        <div className="row">
          <strong className="mono">{c.source_key}</strong>
          <span className={stateBadge(c.state)}>{labels[c.state]}</span>
          {Boolean(c.locator.page) && (
            <span className="field-hint">Trang {String(c.locator.page)}</span>
          )}
          {Boolean(c.locator.cell_path) && (
            <span className="field-hint">Ô bảng {String(c.locator.cell_path)}</span>
          )}
        </div>

        {c.error_code && (
          <p className="alert" style={{ margin: 0 }}>
            {formatImportErrorCode(c.error_code).label}
          </p>
        )}

        {suggestion && (
          <p className="muted" style={{ margin: 0 }}>
            Đề xuất:{' '}
            {proposed.length
              ? proposed
                  .map((t) => {
                    const qIndex = questions.findIndex((item) => item.id === t.question_id);
                    const q = qIndex >= 0 ? questions[qIndex] : undefined;
                    const index = q?.choices.findIndex((ch) => ch.id === t.choice_id) ?? -1;
                    const qLabel = q?.source_number ?? (qIndex >= 0 ? `${qIndex + 1}` : '?');
                    const targetLabel =
                      suggestion.reason === 'math_expression_explanation'
                        ? 'Lời giải'
                        : index < 0
                          ? 'Đề bài'
                          : `Lựa chọn ${String.fromCharCode(65 + index)}`;
                    return `Câu ${qLabel} → ${targetLabel}`;
                  })
                  .join('; ') +
                (suggestion.reason === 'math_expression_stem'
                  ? ' (công thức trong đề bài)'
                  : suggestion.reason === 'math_expression_choice'
                    ? ' (công thức trong lựa chọn)'
                    : suggestion.reason === 'math_expression_explanation'
                      ? ' (công thức trong lời giải)'
                      : '')
              : suggestion.reason === 'decorative'
                ? 'Hình trang trí, có thể bỏ qua'
                : 'Cần chọn vị trí'}
            .
          </p>
        )}

        {Boolean(c.locator.alt_hint) && (
          <p className="field-hint" style={{ margin: 0 }}>
            Mô tả từ nguồn: {String(c.locator.alt_hint)}
          </p>
        )}

        {!resolved && (
          <fieldset disabled={disabled} className="stack-sm">
            <legend className="sr-only">Kiểm tra ảnh</legend>
            {c.state !== 'blocked' && (
              <>
                <label className="field">
                  Mô tả ảnh
                  <textarea
                    className="textarea"
                    value={alt}
                    maxLength={500}
                    placeholder="Không bắt buộc — bỏ trống sẽ dùng mô tả mặc định"
                    onChange={(e) => setAlt(e.target.value)}
                  />
                </label>

                <div className="target-fields">
                  <label className="field">
                    Câu hỏi đích
                    <Select
                      className="select"
                      aria-label="Câu hỏi đích"
                      value={questionId}
                      onChange={(value) => {
                        setQuestionId(value);
                        setChoiceId('');
                      }}
                      options={[
                        { value: '', label: 'Chọn câu hỏi' },
                        ...questions.map((q, qIdx) => ({
                          value: q.id,
                          label: `Câu ${q.source_number ?? qIdx + 1}`,
                        })),
                      ]}
                    />
                  </label>

                  <label className="field">
                    Vị trí gắn
                    <Select
                      className="select"
                      aria-label="Vị trí gắn"
                      value={choiceId}
                      onChange={(value) => setChoiceId(value)}
                      options={[
                        { value: '', label: 'Đề bài' },
                        ...(selected?.choices.map((ch, i) => ({
                          value: ch.id,
                          label: `Lựa chọn ${String.fromCharCode(65 + i)}`,
                        })) ?? []),
                      ]}
                    />
                  </label>
                </div>

                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <label className="field" style={{ flex: 1 }}>
                    Thứ tự chèn (bỏ trống để thêm cuối)
                    <input
                      type="number"
                      min="0"
                      className="input"
                      value={position}
                      onChange={(e) => setPosition(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    disabled={!selected}
                    onClick={addTarget}
                  >
                    Thêm đích
                  </button>
                </div>

                {targets.length > 0 && (
                  <ul className="stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
                    {targets.map((t, i) => {
                      const targetIndex = questions.findIndex((q) => q.id === t.question_id);
                      const targetQuestion = targetIndex >= 0 ? questions[targetIndex] : undefined;
                      const targetLabel =
                        targetQuestion?.source_number ?? (targetIndex >= 0 ? `${targetIndex + 1}` : '?');
                      return (
                        <li key={`${t.question_id}/${t.choice_id}`}>
                          Câu {targetLabel}{' '}
                          · {t.choice_id ? 'Lựa chọn' : 'Đề bài'}{' '}
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              setTargets((prev) => prev.filter((_, j) => j !== i))
                            }
                          >
                            Gỡ đích {i + 1}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}

            <div className="actions">
              {c.state !== 'blocked' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!targets.length}
                  onClick={() =>
                    void onResolve({
                      candidate_id: c.id,
                      revision: c.revision,
                      action: 'apply',
                      alt: alt.trim(),
                      targets: currentTargets,
                    })
                  }
                >
                  Xác nhận gắn ảnh
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void onResolve({
                    candidate_id: c.id,
                    revision: c.revision,
                    action: 'ignore',
                    alt: '',
                    targets: [],
                  })
                }
              >
                Bỏ qua
              </button>
            </div>
          </fieldset>
        )}
      </div>
    </article>
  );
}
