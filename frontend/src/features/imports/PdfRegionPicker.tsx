import { useEffect, useRef, useState } from 'react';
import { apiUrl } from '../../api/baseUrl';
import { api, createRequestId } from '../../api/client';
import AccordionSection from '../../components/AccordionSection';
import Select from '../../components/Select';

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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const wrapperRef = useRef<HTMLDivElement>(null);
  const start = useRef<number[] | null>(null);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const lastAppliedNonceRef = useRef<number | null>(null);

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

  const size = pages.find((p) => p.page === page);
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
          <fieldset disabled={pending || disabled} className="stack">
            <legend className="sr-only">Vùng hình</legend>

            <label className="field" style={{ maxWidth: 160 }}>
              Trang PDF
              <Select
                className="select"
                value={String(page)}
                onChange={(value) => {
                  setPage(Number(value));
                  setBbox([0, 0, 0, 0]);
                }}
                options={pages.map((p) => ({
                  value: String(p.page),
                  label: String(p.page),
                }))}
              />
            </label>

            <div
              className="pdf-region-page crop-stage"
              style={{ aspectRatio: `${size.width} / ${size.height}` }}
              onPointerDown={(e) => {
                if (pending || disabled) return;
                const r = e.currentTarget.getBoundingClientRect();
                start.current = [
                  ((e.clientX - r.left) / r.width) * size.width,
                  ((e.clientY - r.top) / r.height) * size.height,
                ];
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerUp={(e) => {
                if (!start.current) return;
                const r = e.currentTarget.getBoundingClientRect();
                const x = Math.max(0, Math.min(size.width, ((e.clientX - r.left) / r.width) * size.width));
                const y = Math.max(0, Math.min(size.height, ((e.clientY - r.top) / r.height) * size.height));
                setBbox(
                  [
                    Math.min(start.current[0], x),
                    Math.min(start.current[1], y),
                    Math.max(start.current[0], x),
                    Math.max(start.current[1], y),
                  ].map((n) => Math.round(n * 100) / 100) as [number, number, number, number],
                );
                start.current = null;
              }}
              onPointerCancel={() => {
                start.current = null;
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
