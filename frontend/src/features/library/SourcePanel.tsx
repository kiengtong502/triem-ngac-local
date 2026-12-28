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

interface SourcePanelProps {
  sources: SourceDocumentSummary[];
  activeSourceRefs?: SourceRef[];
  onCloseMobile?: () => void;
}

export default function SourcePanel({
  sources,
  activeSourceRefs = [],
}: SourcePanelProps) {
  const reducedMotion = useReducedMotion();
  const preferredDocId = activeSourceRefs[0]?.document_id ?? sources[0]?.id ?? '';
  const [selectedDocId, setSelectedDocId] = useState<string>(preferredDocId);
  const [page, setPage] = useState<number>(activeSourceRefs[0]?.page ?? 1);
  const [blocks, setBlocks] = useState<SourceBlock[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paginationNavRef = useRef<HTMLElement>(null);

  useHorizontalPaginationPill(paginationNavRef, page, Boolean(reducedMotion));

  const refDocId = activeSourceRefs[0]?.document_id ?? '';
  const refPage = activeSourceRefs[0]?.page ?? null;

  useEffect(() => {
    if (refDocId) {
      setSelectedDocId(refDocId);
      if (refPage) {
        setPage(refPage);
      }
    }
  }, [refDocId, refPage]);

  useEffect(() => {
    if (sources.length === 0) return;
    setSelectedDocId((prev) =>
      prev && sources.some((s) => s.id === prev) ? prev : sources[0].id,
    );
  }, [sources]);

  const currentSource = useMemo(
    () => sources.find((s) => s.id === selectedDocId) ?? sources[0] ?? null,
    [sources, selectedDocId],
  );

  const pageCount = currentSource?.page_count ?? null;
  const pageSlots = useMemo(
    () => (pageCount && pageCount > 0 ? buildPageSlots(page, pageCount) : []),
    [page, pageCount],
  );

  const highlightedBlockIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ref of activeSourceRefs) {
      for (const bid of ref.block_ids) {
        ids.add(bid);
      }
    }
    return ids;
  }, [activeSourceRefs]);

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
              onChange={(value) => {
                setSelectedDocId(value);
                setPage(1);
              }}
              options={sources.map((src) => ({
                value: src.id,
                label: `${src.filename} (${src.kind.toUpperCase()})`,
              }))}
            />
          </div>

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
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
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
                        onClick={() => setPage(slot)}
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
                    onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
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
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
                    Trang trước
                  </button>
                  <span className="tabular muted">Trang {page}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Trang sau"
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Trang sau
                    <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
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
                />
              </motion.div>
            </div>
          ) : (
            <div className="stack-sm">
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
