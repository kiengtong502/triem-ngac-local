import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { apiUrl } from '../../api/baseUrl';
import { api, createRequestId } from '../../api/client';
import AccordionSection from '../../components/AccordionSection';
import { useHorizontalPaginationPill } from '../../lib/useHorizontalPaginationPill';
import { buildPageSlots } from '../library/BankList';

interface PageSize {
  page: number;
  width: number;
  height: number;
}

export interface PdfRegionTarget {
  page: number;
  bbox?: [number, number, number, number] | null;
  nonce: number;
}

function clampBbox(
  raw: [number, number, number, number] | null | undefined,
  size: PageSize,
): [number, number, number, number] {
  if (!raw || raw.length !== 4 || !raw.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return [0, 0, 0, 0];
  }
  const x0 = Math.round(Math.max(0, Math.min(size.width, raw[0])) * 100) / 100;
  const y0 = Math.round(Math.max(0, Math.min(size.height, raw[1])) * 100) / 100;
  const x1 = Math.round(Math.max(0, Math.min(size.width, raw[2])) * 100) / 100;
  const y1 = Math.round(Math.max(0, Math.min(size.height, raw[3])) * 100) / 100;
  return x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : [0, 0, 0, 0];
}

function calcPointFromEvent(
  e: ReactPointerEvent<HTMLDivElement>,
  size: PageSize,
): [number, number] {
  const r = e.currentTarget.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return [0, 0];
  const x = Math.max(0, Math.min(size.width, ((e.clientX - r.left) / r.width) * size.width));
  const y = Math.max(0, Math.min(size.height, ((e.clientY - r.top) / r.height) * size.height));
  return [x, y];
}

function calcBboxFromEvent(
  e: ReactPointerEvent<HTMLDivElement>,
  origin: [number, number],
  size: PageSize,
): [number, number, number, number] {
  const [x, y] = calcPointFromEvent(e, size);
  return [
    Math.min(origin[0], x),
    Math.min(origin[1], y),
    Math.max(origin[0], x),
    Math.max(origin[1], y),
  ].map((n) => Math.round(n * 100) / 100) as [number, number, number, number];
}

const MIN_ZOOM = 100;
const MAX_ZOOM = 300;
const ZOOM_STEP = 25;

function clampZoom(value: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
}

interface TouchPoint {
  clientX: number;
  clientY: number;
}

function getTouchMetrics(touches: Map<number, TouchPoint>) {
  const iter = touches.values();
  const a = iter.next().value;
  const b = iter.next().value;
  if (!a || !b) return null;
  return {
    dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
    midX: (a.clientX + b.clientX) / 2,
    midY: (a.clientY + b.clientY) / 2,
  };
}

function releaseCapture(el: HTMLDivElement, pointerId: number) {
  if (el.hasPointerCapture?.(pointerId)) {
    el.releasePointerCapture?.(pointerId);
  }
}

export default function PdfRegionPicker({
  importId,
  documentId,
  pages,
  disabled,
  target = null,
  onCreated,
}: {
  importId: string;
  documentId: string;
  pages: PageSize[];
  disabled: boolean;
  target?: PdfRegionTarget | null;
  onCreated: () => void;
}) {
  const [open, setOpen] = useState(Boolean(target));
  const [page, setPage] = useState(target?.page ?? pages[0]?.page ?? 1);
  const [bbox, setBbox] = useState<[number, number, number, number]>(() => {
    if (!target) return [0, 0, 0, 0];
    const matched = pages.find((p) => p.page === target.page);
    return matched ? clampBbox(target.bbox, matched) : [0, 0, 0, 0];
  });
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [panning, setPanning] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const prefersReduced = useReducedMotion();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const pageNavRef = useRef<HTMLElement>(null);
  const start = useRef<[number, number] | null>(null);
  const rightPanRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const activeTouchesRef = useRef<Map<number, TouchPoint>>(new Map());
  const pinchRef = useRef<{
    startDist: number;
    startZoom: number;
    lastMidX: number;
    lastMidY: number;
  } | null>(null);
  const bboxBeforeDragRef = useRef<[number, number, number, number] | null>(null);
  const zoomRef = useRef(zoom);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const lastAppliedNonceRef = useRef<number | null>(null);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  const hasPageSize = pages.some((p) => p.page === page);
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !open || !hasPageSize) return;
    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
      setZoom((z) => clampZoom(z + delta));
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [open, hasPageSize]);

  useEffect(() => {
    if (!target || target.nonce === lastAppliedNonceRef.current) return;
    setOpen(true);
    const matched = pages.find((p) => p.page === target.page);
    if (matched) {
      setPage(matched.page);
      setBbox(clampBbox(target.bbox, matched));
      setError('');
      wrapperRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      lastAppliedNonceRef.current = target.nonce;
    }
  }, [target, pages]);

  useEffect(() => {
    if (pages.length > 0 && !pages.some((p) => p.page === page)) {
      setPage(pages[0].page);
      setBbox([0, 0, 0, 0]);
    }
  }, [pages, page]);

  useHorizontalPaginationPill(pageNavRef, page, Boolean(prefersReduced));

  const size = pages.find((p) => p.page === page);
  const currentPageIndex = Math.max(0, pages.findIndex((p) => p.page === page));
  const pageSlots = pages.length > 1 ? buildPageSlots(currentPageIndex + 1, pages.length) : [];
  const controlsDisabled = pending || disabled;

  function goToPage(nextPage: number) {
    if (nextPage === page || controlsDisabled) return;
    setPage(nextPage);
    setBbox([0, 0, 0, 0]);
  }
  const valid =
    size &&
    bbox.every(Number.isFinite) &&
    bbox[0] >= 0 &&
    bbox[1] >= 0 &&
    bbox[0] < bbox[2] &&
    bbox[1] < bbox[3] &&
    bbox[2] <= size.width &&
    bbox[3] <= size.height;

  async function crop() {
    if (!valid || inFlight.current || disabled) return;
    inFlight.current = true;
    const payload = JSON.stringify({ page, bbox });
    if (request.current?.payload !== payload) {
      request.current = { payload, id: createRequestId() };
    }
    setPending(true);
    setError('');
    try {
      await api(`/api/v1/imports/${importId}/image-crops`, {
        method: 'POST',
        body: JSON.stringify({ page, bbox, request_id: request.current.id }),
      });
      request.current = null;
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể lấy vùng hình.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <div ref={wrapperRef}>
      <AccordionSection
        title="Chọn vùng hình trên PDF"
        variant="card"
        open={open}
        onToggle={setOpen}
        contentClassName="stack"
      >
        <p className="muted" style={{ margin: '0 0 12px' }}>
          Kéo chọn vùng trên trang hoặc nhập tọa độ. Ảnh sẽ vào khay chờ để bạn gắn vào câu.
        </p>

        {!size ? (
          <p className="muted" style={{ margin: 0 }}>
            Tệp này chưa có dữ liệu trang để chọn vùng ảnh.
          </p>
        ) : (
          <fieldset disabled={pending || disabled} className="stack pdf-region-fieldset">
            <legend className="sr-only">Vùng hình</legend>

            <div className="pdf-region-toolbar">
              <div className="pdf-region-zoom" role="group" aria-label="Thu phóng trang PDF">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Phóng to trang PDF"
                  disabled={zoom >= MAX_ZOOM}
                  onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
                >
                  +
                </button>
                <span className="pdf-region-zoom-value tabular" aria-live="polite">
                  {zoom}%
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Thu nhỏ trang PDF"
                  disabled={zoom <= MIN_ZOOM}
                  onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
                >
                  −
                </button>
              </div>

              {pages.length <= 1 ? (
                <span className="muted tabular pdf-region-page-single">Trang 1 / 1</span>
              ) : (
                <nav
                  ref={pageNavRef}
                  className="pagination pdf-region-pagination"
                  aria-label="Trang PDF"
                >
                  <button
                    type="button"
                    disabled={controlsDisabled || currentPageIndex <= 0}
                    aria-label="Trang PDF trước"
                    onClick={() => {
                      const prevPage = pages[currentPageIndex - 1]?.page;
                      if (prevPage !== undefined) goToPage(prevPage);
                    }}
                  >
                    <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  {pageSlots.map((slot, idx) => {
                    if (slot === '…') {
                      return (
                        <span key={`dots-${idx}`} className="dots" aria-hidden="true">
                          …
                        </span>
                      );
                    }
                    const targetPage = pages[slot - 1]?.page ?? slot;
                    const isCurrent = targetPage === page;
                    return (
                      <button
                        key={targetPage}
                        type="button"
                        disabled={controlsDisabled}
                        aria-current={isCurrent ? 'page' : undefined}
                        aria-label={`Trang PDF ${targetPage}`}
                        onClick={() => goToPage(targetPage)}
                      >
                        {isCurrent && <span className="pagination-active-bg" aria-hidden="true" />}
                        <span className="pagination-label">{targetPage}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={controlsDisabled || currentPageIndex >= pages.length - 1}
                    aria-label="Trang PDF sau"
                    onClick={() => {
                      const nextPage = pages[currentPageIndex + 1]?.page;
                      if (nextPage !== undefined) goToPage(nextPage);
                    }}
                  >
                    <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </nav>
              )}

              <button
                type="button"
                className="btn btn-sm pdf-region-fit"
                disabled={zoom === MIN_ZOOM}
                onClick={() => setZoom(MIN_ZOOM)}
              >
                Vừa khung
              </button>
            </div>

            <div ref={viewportRef} className="pdf-region-viewport">
              <div
                className={`pdf-region-page crop-stage${panning ? ' is-panning' : ''}`}
                style={{
                  aspectRatio: `${size.width} / ${size.height}`,
                  ...(zoom > MIN_ZOOM ? { width: `${zoom}%`, maxWidth: 'none' } : undefined),
                }}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (pending || disabled) return;
                  if (e.pointerType === 'touch') {
                    activeTouchesRef.current.set(e.pointerId, {
                      clientX: e.clientX,
                      clientY: e.clientY,
                    });
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    if (activeTouchesRef.current.size === 1) {
                      bboxBeforeDragRef.current = bbox;
                      const point = calcPointFromEvent(e, size);
                      start.current = point;
                      setBbox(calcBboxFromEvent(e, point, size));
                    } else if (activeTouchesRef.current.size === 2) {
                      if (start.current !== null) {
                        start.current = null;
                        if (bboxBeforeDragRef.current) {
                          setBbox(bboxBeforeDragRef.current);
                        }
                      }
                      const metrics = getTouchMetrics(activeTouchesRef.current);
                      if (metrics) {
                        pinchRef.current = {
                          startDist: metrics.dist,
                          startZoom: zoomRef.current,
                          lastMidX: metrics.midX,
                          lastMidY: metrics.midY,
                        };
                        setPanning(true);
                      }
                    }
                    return;
                  }
                  if (e.button === 2) {
                    e.preventDefault();
                    const viewport = viewportRef.current;
                    if (!viewport) return;
                    rightPanRef.current = {
                      pointerId: e.pointerId,
                      clientX: e.clientX,
                      clientY: e.clientY,
                      scrollLeft: viewport.scrollLeft,
                      scrollTop: viewport.scrollTop,
                    };
                    setPanning(true);
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    return;
                  }
                  if (e.button !== 0) return;
                  const point = calcPointFromEvent(e, size);
                  start.current = point;
                  setBbox(calcBboxFromEvent(e, point, size));
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (pending || disabled) return;
                  if (e.pointerType === 'touch') {
                    if (!activeTouchesRef.current.has(e.pointerId)) return;
                    activeTouchesRef.current.set(e.pointerId, {
                      clientX: e.clientX,
                      clientY: e.clientY,
                    });
                    if (pinchRef.current && activeTouchesRef.current.size >= 2) {
                      const metrics = getTouchMetrics(activeTouchesRef.current);
                      if (metrics) {
                        const viewport = viewportRef.current;
                        if (viewport) {
                          viewport.scrollLeft -= metrics.midX - pinchRef.current.lastMidX;
                          viewport.scrollTop -= metrics.midY - pinchRef.current.lastMidY;
                        }
                        pinchRef.current.lastMidX = metrics.midX;
                        pinchRef.current.lastMidY = metrics.midY;
                        if (pinchRef.current.startDist > 0) {
                          const nextZoom = clampZoom(
                            Math.round(
                              pinchRef.current.startZoom *
                                (metrics.dist / pinchRef.current.startDist),
                            ),
                          );
                          zoomRef.current = nextZoom;
                          setZoom(nextZoom);
                        }
                      }
                      return;
                    }
                    if (start.current && activeTouchesRef.current.size === 1) {
                      setBbox(calcBboxFromEvent(e, start.current, size));
                    }
                    return;
                  }
                  if (rightPanRef.current && rightPanRef.current.pointerId === e.pointerId) {
                    const viewport = viewportRef.current;
                    if (viewport) {
                      viewport.scrollLeft =
                        rightPanRef.current.scrollLeft - (e.clientX - rightPanRef.current.clientX);
                      viewport.scrollTop =
                        rightPanRef.current.scrollTop - (e.clientY - rightPanRef.current.clientY);
                    }
                    return;
                  }
                  if (!start.current) return;
                  setBbox(calcBboxFromEvent(e, start.current, size));
                }}
                onPointerUp={(e) => {
                  if (e.pointerType === 'touch') {
                    const wasTracked = activeTouchesRef.current.delete(e.pointerId);
                    releaseCapture(e.currentTarget, e.pointerId);
                    if (!wasTracked) return;
                    if (pinchRef.current) {
                      if (activeTouchesRef.current.size < 2) {
                        pinchRef.current = null;
                        setPanning(false);
                      }
                      if (activeTouchesRef.current.size === 0) {
                        bboxBeforeDragRef.current = null;
                      }
                      return;
                    }
                    if (start.current && activeTouchesRef.current.size === 0) {
                      setBbox(calcBboxFromEvent(e, start.current, size));
                      start.current = null;
                      bboxBeforeDragRef.current = null;
                    }
                    return;
                  }
                  if (rightPanRef.current && rightPanRef.current.pointerId === e.pointerId) {
                    rightPanRef.current = null;
                    setPanning(false);
                    releaseCapture(e.currentTarget, e.pointerId);
                    return;
                  }
                  if (!start.current) return;
                  setBbox(calcBboxFromEvent(e, start.current, size));
                  start.current = null;
                  releaseCapture(e.currentTarget, e.pointerId);
                }}
                onPointerCancel={(e) => {
                  if (e.pointerType === 'touch') {
                    activeTouchesRef.current.delete(e.pointerId);
                    releaseCapture(e.currentTarget, e.pointerId);
                    if (pinchRef.current && activeTouchesRef.current.size < 2) {
                      pinchRef.current = null;
                      setPanning(false);
                    }
                    if (start.current) {
                      start.current = null;
                      if (bboxBeforeDragRef.current) {
                        setBbox(bboxBeforeDragRef.current);
                      }
                    }
                    if (activeTouchesRef.current.size === 0) {
                      bboxBeforeDragRef.current = null;
                    }
                    return;
                  }
                  if (rightPanRef.current && rightPanRef.current.pointerId === e.pointerId) {
                    rightPanRef.current = null;
                    setPanning(false);
                    releaseCapture(e.currentTarget, e.pointerId);
                    return;
                  }
                  start.current = null;
                  releaseCapture(e.currentTarget, e.pointerId);
                }}
              >
                <img
                  draggable={false}
                  src={apiUrl(`/api/v1/sources/${documentId}/pages/${page}.png`)}
                  alt={`Trang PDF ${page} để chọn vùng hình`}
                />
                {valid && (
                  <div
                    aria-hidden="true"
                    className="pdf-region-selection"
                    style={{
                      left: `${(bbox[0] / size.width) * 100}%`,
                      top: `${(bbox[1] / size.height) * 100}%`,
                      width: `${((bbox[2] - bbox[0]) / size.width) * 100}%`,
                      height: `${((bbox[3] - bbox[1]) / size.height) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>

            <div className="crop-coordinate">
              {['Trái', 'Trên', 'Phải', 'Dưới'].map((name, i) => (
                <label key={name} className="field">
                  {name} (pt)
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={i % 2 === 0 ? size.width : size.height}
                    step="0.01"
                    value={bbox[i]}
                    onChange={(e) =>
                      setBbox(
                        (prev) =>
                          prev.map((v, j) => (j === i ? Number(e.target.value) : v)) as [
                            number,
                            number,
                            number,
                            number,
                          ],
                      )
                    }
                  />
                </label>
              ))}
            </div>

            <div className="actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!valid}
                onClick={() => void crop()}
              >
                {pending ? 'Đang lấy vùng...' : 'Đưa vùng hình vào khay'}
              </button>
            </div>
          </fieldset>
        )}

        {error && (
          <p role="alert" className="alert" style={{ margin: '12px 0 0' }}>
            {error}
          </p>
        )}
      </AccordionSection>
    </div>
  );
}
