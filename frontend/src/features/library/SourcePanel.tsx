import { ChevronLeft, ChevronRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl } from '../../api/baseUrl';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import Select from '../../components/Select';
import { useHorizontalPaginationPill } from '../../lib/useHorizontalPaginationPill';
import { buildPageSlots } from './BankList';
import { formatBlockKind } from './issueLabels';
import { TextRuns } from './TextRuns';

type SourceBlock = components['schemas']['SourceBlock'];
type SourceBlockPage = components['schemas']['SourceBlockPage'];
type SourceDocumentSummary = components['schemas']['SourceDocumentSummary'];
type SourceRef = components['schemas']['SourceRef'];

interface SourcePageLinks {
  page_to_answer: Record<string, SourceRef>;
  answer_pages: string[];
}

interface SourcePanelProps {
  sources: SourceDocumentSummary[];
  activeSourceRefs?: SourceRef[];
  answerSourceRefs?: SourceRef[];
  bankId?: string;
  bankRevision?: number;
  onCloseMobile?: () => void;
}

function sourceRefsKey(refs: SourceRef[]): string {
  return refs
    .map((ref) => `${ref.document_id}:${ref.page ?? ''}:${ref.block_ids.join(',')}`)
    .join('|');
}

const DEFAULT_PDF_ASPECT_RATIO = 210 / 297;

export default function SourcePanel({
  sources,
  activeSourceRefs = [],
  answerSourceRefs = [],
  bankId,
  bankRevision,
}: SourcePanelProps) {
  const reducedMotion = useReducedMotion();
  const initialQuestionRef = activeSourceRefs[0];
  const initialAnswerRef = answerSourceRefs[0];
  const preferredDocId = initialQuestionRef?.document_id ?? sources[0]?.id ?? '';
  const [selectedDocId, setSelectedDocId] = useState<string>(preferredDocId);
  const [page, setPage] = useState<number>(initialQuestionRef?.page ?? 1);
  const [focusTarget, setFocusTarget] = useState<'question' | 'answer'>('question');
  const [currentQuestionRef, setCurrentQuestionRef] = useState<SourceRef | undefined>(
    initialQuestionRef,
  );
  const [currentAnswerRef, setCurrentAnswerRef] = useState<SourceRef | undefined>(initialAnswerRef);
  const [pageToAnswer, setPageToAnswer] = useState<Record<string, SourceRef>>({});
  const [answerPages, setAnswerPages] = useState<string[]>([]);
  const [blocks, setBlocks] = useState<SourceBlock[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageAspectRatio, setPageAspectRatio] = useState<number>(DEFAULT_PDF_ASPECT_RATIO);
  const paginationNavRef = useRef<HTMLElement>(null);
  const jumpBarRef = useRef<HTMLDivElement>(null);
  const blockContainerRef = useRef<HTMLDivElement>(null);

  useHorizontalPaginationPill(paginationNavRef, page, Boolean(reducedMotion));

  useEffect(() => {
    if (!bankId) {
      setPageToAnswer({});
      setAnswerPages([]);
      return;
    }

    let cancelled = false;
    api<SourcePageLinks>(`/api/v1/banks/${bankId}/source-page-links`)
      .then((res) => {
        if (cancelled) return;
        const nextMap =
          res &&
          typeof res === 'object' &&
          res.page_to_answer &&
          typeof res.page_to_answer === 'object' &&
          !Array.isArray(res.page_to_answer)
            ? res.page_to_answer
            : {};
        const nextPages =
          res && typeof res === 'object' && Array.isArray(res.answer_pages) ? res.answer_pages : [];
        setPageToAnswer(nextMap);
        setAnswerPages(nextPages);
      })
      .catch(() => {
        // Bỏ qua lỗi im lặng để không bao giờ chặn hiển thị tài liệu nguồn.
      });

    return () => {
      cancelled = true;
    };
  }, [bankId, bankRevision]);

  const answerPagesSet = useMemo(() => new Set(answerPages), [answerPages]);

  const refDocId = initialQuestionRef?.document_id ?? '';
  const refPage = initialQuestionRef?.page ?? null;
  const syncKey = `${sourceRefsKey(activeSourceRefs)}::${sourceRefsKey(answerSourceRefs)}`;
  const prevSyncKeyRef = useRef<string>(syncKey);

  useEffect(() => {
    if (prevSyncKeyRef.current === syncKey) return;
    prevSyncKeyRef.current = syncKey;
    setFocusTarget('question');
    setCurrentQuestionRef(activeSourceRefs[0]);
    setCurrentAnswerRef(answerSourceRefs[0]);
    if (refDocId) {
      setSelectedDocId(refDocId);
      setPage(refPage ?? 1);
    }
  }, [syncKey, refDocId, refPage, activeSourceRefs, answerSourceRefs]);

  useEffect(() => {
    if (sources.length === 0) return;
    setSelectedDocId((prev) =>
      prev && sources.some((s) => s.id === prev) ? prev : sources[0].id,
    );
  }, [sources]);

  const hasDistinctAnswerJump = useMemo(() => {
    if (!currentAnswerRef) return false;
    if (!currentQuestionRef) return true;
    if (currentAnswerRef.document_id !== currentQuestionRef.document_id) return true;
    if (currentAnswerRef.page != null || currentQuestionRef.page != null) {
      return currentAnswerRef.page !== currentQuestionRef.page;
    }
    const qBlocks = new Set(currentQuestionRef.block_ids);
    const aBlocks = currentAnswerRef.block_ids;
    if (aBlocks.length === 0 && qBlocks.size === 0) return false;
    if (aBlocks.length !== qBlocks.size) return true;
    return aBlocks.some((id) => !qBlocks.has(id));
  }, [currentAnswerRef, currentQuestionRef]);

  useHorizontalPaginationPill(
    jumpBarRef,
    `${syncKey}:${hasDistinctAnswerJump ? '1' : '0'}:${focusTarget}`,
    Boolean(reducedMotion),
    {
      activeSelector: "button[aria-pressed='true']",
      pillSelector: '.seg-indicator',
    },
  );

  const displaySourceRefs = useMemo(
    () => (focusTarget === 'answer' && hasDistinctAnswerJump ? answerSourceRefs : activeSourceRefs),
    [focusTarget, hasDistinctAnswerJump, answerSourceRefs, activeSourceRefs],
  );

  const currentSource = useMemo(
    () => sources.find((s) => s.id === selectedDocId) ?? sources[0] ?? null,
    [sources, selectedDocId],
  );

  useEffect(() => {
    setPageAspectRatio(DEFAULT_PDF_ASPECT_RATIO);
  }, [currentSource?.id]);

  const questionSource = useMemo(
    () =>
      currentQuestionRef
        ? sources.find((s) => s.id === currentQuestionRef.document_id) ?? null
        : null,
    [sources, currentQuestionRef],
  );

  const answerSource = useMemo(
    () =>
      currentAnswerRef
        ? sources.find((s) => s.id === currentAnswerRef.document_id) ?? null
        : null,
    [sources, currentAnswerRef],
  );

  const pageCount = currentSource?.page_count ?? null;
  const pageSlots = useMemo(
    () => (pageCount && pageCount > 0 ? buildPageSlots(page, pageCount) : []),
    [page, pageCount],
  );

  const highlightedBlockIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ref of displaySourceRefs) {
      for (const bid of ref.block_ids) {
        ids.add(bid);
      }
    }
    return ids;
  }, [displaySourceRefs]);

  useEffect(() => {
    if (!currentSource || currentSource.kind === 'pdf') {
      setBlocks([]);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    api<SourceBlockPage>(`/api/v1/sources/${currentSource.id}/blocks?offset=0&limit=100`)
      .then((data) => {
        if (active) setBlocks(data.items);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof ApiError ? err.message : 'Không thể tải nội dung nguồn gốc.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [currentSource]);

  useEffect(() => {
    if (!currentSource || currentSource.kind === 'pdf' || highlightedBlockIds.size === 0) return;
    const container = blockContainerRef.current;
    if (!container) return;
    const highlightedEl = container.querySelector<HTMLElement>('.source-block.highlighted');
    if (highlightedEl && typeof highlightedEl.scrollIntoView === 'function') {
      highlightedEl.scrollIntoView({
        block: 'nearest',
        behavior: reducedMotion ? 'auto' : 'smooth',
      });
    }
  }, [blocks, currentSource, highlightedBlockIds, focusTarget, reducedMotion]);

  function handleUserNavigate(targetDocId: string, targetPage: number) {
    setSelectedDocId(targetDocId);
    setPage(targetPage);
    if (!targetDocId) return;

    const targetSource = sources.find((s) => s.id === targetDocId);
    if (targetSource && targetSource.kind !== 'pdf') {
      if (currentAnswerRef?.document_id === targetDocId) {
        setFocusTarget('answer');
      } else if (currentQuestionRef?.document_id === targetDocId) {
        setFocusTarget('question');
      }
      return;
    }

    const key = `${targetDocId}:${targetPage}`;
    if (answerPagesSet.has(key)) {
      setCurrentAnswerRef({ document_id: targetDocId, page: targetPage, block_ids: [] });
      setFocusTarget('answer');
      return;
    }

    setCurrentQuestionRef({ document_id: targetDocId, page: targetPage, block_ids: [] });
    setFocusTarget('question');
    const mapped = pageToAnswer[key];
    if (mapped && (mapped.document_id !== targetDocId || mapped.page !== targetPage)) {
      setCurrentAnswerRef(mapped);
    }
  }

  function handleJumpToQuestion() {
    setFocusTarget('question');
    if (currentQuestionRef) {
      setSelectedDocId(currentQuestionRef.document_id);
      setPage(currentQuestionRef.page ?? 1);
    }
  }

  function handleJumpToAnswer() {
    setFocusTarget('answer');
    if (currentAnswerRef) {
      setSelectedDocId(currentAnswerRef.document_id);
      setPage(currentAnswerRef.page ?? 1);
    }
  }

  const activeDocId = currentSource?.id ?? selectedDocId;

  return (
    <aside className="stack" aria-label="Đối chiếu nguồn gốc">
      {sources.length === 0 && (
        <p className="muted" style={{ margin: 0 }}>
          Bộ câu hỏi chưa có tệp nguồn.
        </p>
      )}

      {sources.length > 0 && (
        <>
          <div className="field">
            <label htmlFor="source-doc-select">Tệp nguồn</label>
            <Select
              id="source-doc-select"
              className="select"
              value={currentSource?.id ?? ''}
              onChange={(value) => handleUserNavigate(value, 1)}
              options={sources.map((src) => ({
                value: src.id,
                label: `${src.filename} (${src.kind.toUpperCase()})`,
              }))}
            />
          </div>

          {hasDistinctAnswerJump && (
            <div
              ref={jumpBarRef}
              className="source-jump-bar"
              role="group"
              aria-label="Chuyển nhanh vị trí nguồn"
            >
              <button
                type="button"
                className="source-jump-btn seg-btn"
                aria-pressed={focusTarget === 'question'}
                title={questionSource?.filename}
                onClick={handleJumpToQuestion}
              >
                {focusTarget === 'question' && (
                  <span className="seg-indicator" aria-hidden="true" />
                )}
                <span className="seg-label">
                  {currentQuestionRef?.page != null
                    ? `Câu hỏi (Trang ${currentQuestionRef.page})`
                    : 'Câu hỏi'}
                </span>
              </button>
              <button
                type="button"
                className="source-jump-btn seg-btn"
                aria-pressed={focusTarget === 'answer'}
                title={answerSource?.filename}
                onClick={handleJumpToAnswer}
              >
                {focusTarget === 'answer' && (
                  <span className="seg-indicator" aria-hidden="true" />
                )}
                <span className="seg-label">
                  {currentAnswerRef?.page != null
                    ? `Đáp án (Trang ${currentAnswerRef.page})`
                    : 'Đáp án'}
                </span>
              </button>
            </div>
          )}

          {currentSource?.kind === 'pdf' ? (
            <div className="stack-sm">
              {pageCount && pageCount > 1 ? (
                <nav
                  ref={paginationNavRef}
                  className="pagination source-pagination"
                  data-long={String(pageCount > 7)}
                  aria-label="Phân trang tài liệu nguồn"
                >
                  <button
                    type="button"
                    disabled={page <= 1}
                    aria-label="Trang trước"
                    onClick={() => handleUserNavigate(activeDocId, Math.max(1, page - 1))}
                  >
                    <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  {pageSlots.map((slot, idx) =>
                    slot === '…' ? (
                      <span key={`dots-${idx}`} className="dots" aria-hidden="true">
                        …
                      </span>
                    ) : (
                      <button
                        key={slot}
                        type="button"
                        aria-current={slot === page ? 'page' : undefined}
                        aria-label={`Trang ${slot}`}
                        onClick={() => handleUserNavigate(activeDocId, slot)}
                      >
                        {slot === page && (
                          <span className="pagination-active-bg" aria-hidden="true" />
                        )}
                        <span className="pagination-label">{slot}</span>
                      </button>
                    ),
                  )}
                  <button
                    type="button"
                    disabled={page >= pageCount}
                    aria-label="Trang sau"
                    onClick={() => handleUserNavigate(activeDocId, Math.min(pageCount, page + 1))}
                  >
                    <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </nav>
              ) : !pageCount ? (
                <div className="row-between">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={page <= 1}
                    aria-label="Trang trước"
                    onClick={() => handleUserNavigate(activeDocId, Math.max(1, page - 1))}
                  >
                    <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
                    Trang trước
                  </button>
                  <span className="tabular muted">Trang {page}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Trang sau"
                    onClick={() => handleUserNavigate(activeDocId, page + 1)}
                  >
                    Trang sau
                    <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
              <div
                className="source-page-frame"
                style={{ aspectRatio: String(pageAspectRatio) }}
              >
                <motion.div
                  key={`${currentSource.id}-${page}`}
                  initial={reducedMotion ? false : { opacity: 0.35 }}
                  animate={{ opacity: 1 }}
                  transition={
                    reducedMotion
                      ? { duration: 0 }
                      : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
                  }
                >
                  <img
                    src={apiUrl(`/api/v1/sources/${currentSource.id}/pages/${page}.png`)}
                    alt={`Trang ${page} của ${currentSource.filename}`}
                    className="source-page-img"
                    onLoad={(event) => {
                      const img = event.currentTarget;
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setPageAspectRatio(img.naturalWidth / img.naturalHeight);
                      }
                    }}
                  />
                </motion.div>
              </div>
            </div>
          ) : (
            <div ref={blockContainerRef} className="stack-sm">
              {loading && <p className="muted">Đang tải khối nguồn...</p>}
              {error && (
                <div role="alert" className="alert">
                  <span>{error}</span>
                </div>
              )}
              {!loading && blocks.length === 0 && !error && (
                <p className="muted">Chưa có khối nội dung cho tệp này.</p>
              )}
              {blocks.map((block) => (
                <div
                  key={block.id}
                  className={`source-block ${highlightedBlockIds.has(block.id) ? 'highlighted' : ''}`}
                >
                  <div className="field-hint mono">
                    #{block.order} · {formatBlockKind(block.kind)}
                  </div>
                  <div>
                    <TextRuns runs={block.runs} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </aside>
  );
}
