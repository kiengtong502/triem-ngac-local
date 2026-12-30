import { Image as ImageIcon } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, createRequestId } from '../../api/client';
import type { components } from '../../api/types';
import ImportSteps from '../../components/ImportSteps';
import { formatImportErrorCode } from '../library/issueLabels';
import ImportedImageReview from './ImportedImageReview';

type ImportStatus = components['schemas']['ImportStatus'];
type RetryImport = components['schemas']['RetryImport'];

const TERMINAL_STATES: ReadonlySet<ImportStatus['state']> = new Set([
  'succeeded',
  'partial',
  'failed',
  'interrupted',
]);

const STATE_LABELS: Record<ImportStatus['state'], string> = {
  queued: 'Đang chờ xử lý',
  running: 'Đang xử lý',
  succeeded: 'Hoàn tất',
  partial: 'Hoàn tất một phần',
  failed: 'Thất bại',
  interrupted: 'Bị gián đoạn',
};

function stateBadgeClass(state: ImportStatus['state']): string {
  if (state === 'succeeded') return 'badge badge-ok';
  if (state === 'partial' || state === 'queued' || state === 'running') return 'badge badge-warn';
  return 'badge badge-err';
}

export default function JobStatus({ jobId: propJobId }: { jobId?: string }) {
  const reducedMotion = useReducedMotion();
  const params = useParams();
  const navigate = useNavigate();
  const routeJobId = propJobId ?? params.jobId ?? '';
  const [activeJobId, setActiveJobId] = useState(routeJobId);
  const [status, setStatus] = useState<ImportStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [pollEpoch, setPollEpoch] = useState(0);
  const [imagesOpen, setImagesOpen] = useState(false);

  useEffect(() => {
    setActiveJobId(routeJobId);
  }, [routeJobId]);

  const jobId = activeJobId;

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      try {
        const data = await api<ImportStatus>(`/api/v1/imports/${jobId}`);
        if (!active) return;
        setStatus(data);
        setError(null);
        if (!TERMINAL_STATES.has(data.state)) {
          timerId = setTimeout(poll, 2000);
        }
      } catch (err: unknown) {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Không thể kiểm tra tiến độ nhập.');
      }
    }

    void poll();

    return () => {
      active = false;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [jobId, pollEpoch]);

  async function handleRetry() {
    if (!jobId) return;
    setRetrying(true);
    setError(null);
    try {
      const payload: RetryImport = { request_id: createRequestId() };
      const next = await api<ImportStatus>(`/api/v1/imports/${jobId}/retry`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setStatus(next);
      if (next.id !== jobId) {
        setActiveJobId(next.id);
        if (!propJobId) {
          navigate(`/imports/${next.id}`, { replace: true });
        }
      }
      setPollEpoch((v) => v + 1);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể thử lại tiến trình nhập.');
    } finally {
      setRetrying(false);
    }
  }

  const isInProgress = status ? status.state === 'queued' || status.state === 'running' : false;
  const isSuccessLike = status ? status.state === 'succeeded' || status.state === 'partial' : false;
  const isTerminal = status ? TERMINAL_STATES.has(status.state) : false;

  const isPdf = Boolean(status?.filename && /\.pdf$/i.test(status.filename));
  const isDocx = Boolean(status?.filename && /\.docx$/i.test(status.filename));

  const appliedImages = status?.image_counts?.applied ?? 0;
  const pendingImages = status?.image_counts?.pending ?? 0;
  const blockedImages = status?.image_counts?.blocked ?? 0;
  const ignoredImages = status?.image_counts?.ignored ?? 0;
  const totalImages = appliedImages + pendingImages + blockedImages + ignoredImages;

  const discoveryIssues = Array.isArray(status?.image_discovery?.issues)
    ? status.image_discovery.issues
    : [];
  const hasComplexMathWarning = discoveryIssues.some(
    (item) =>
      Boolean(item) &&
      typeof item === 'object' &&
      (item as Record<string, unknown>).code === 'pdf_complex_math_suspected',
  );
  const additionalIssues =
    typeof status?.image_discovery?.additional_issues === 'number'
      ? status.image_discovery.additional_issues
      : 0;
  const hasImageWarnings =
    status?.image_discovery?.state === 'partial' ||
    discoveryIssues.length > 0 ||
    additionalIssues > 0 ||
    blockedImages > 0;

  // DOCX 0 ảnh không cảnh báo -> ẩn hẳn khối Ảnh từ tài liệu
  // PDF quét xong 0 ảnh không cảnh báo -> chỉ hiện nút phụ gọn cắt vùng thủ công
  const showFullImageTrayButton =
    isTerminal && (isPdf || isDocx) && (totalImages > 0 || hasImageWarnings);
  const showPdfCropOnlyButton =
    isTerminal && isPdf && totalImages === 0 && !hasImageWarnings;

  return (
    <section className="import-wrap" aria-label="Trạng thái tiến trình nhập">
      <div className="page-head">
        <div>
          <h1>Tiến trình nhập tài liệu</h1>
          {status?.filename && !isSuccessLike && (
            <p className="muted">{status.filename}</p>
          )}
        </div>
        <div className="actions">
          <Link to="/banks" className="btn">
            Về danh sách bộ câu hỏi
          </Link>
        </div>
      </div>

      <ImportSteps currentStep={isSuccessLike ? 2 : 1} />

      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setPollEpoch((v) => v + 1)}
          >
            Kiểm tra lại
          </button>
        </div>
      )}

      {!status && !error && (
        <div className="surface" role="status">
          <div className="loading-line" />
          <div className="loading-line" />
          <p className="muted" style={{ margin: 0 }}>
            Đang tải trạng thái tiến trình...
          </p>
        </div>
      )}

      {status && isInProgress && (
        <div className="surface stack" style={{ position: 'relative', overflow: 'hidden' }}>
          <div className="row">
            <span className={stateBadgeClass(status.state)}>{STATE_LABELS[status.state]}</span>
            <span className="tabular muted">
              Tiến độ: {status.processed_units}
              {status.total_units !== null ? ` / ${status.total_units}` : ''} đơn vị
            </span>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            Hệ thống đang đọc và trích xuất cấu trúc tài liệu…
          </p>
          <span className="u032-bar indeterminate" aria-hidden="true" />
        </div>
      )}

      {status && isSuccessLike && (
        <div className="import-done">
          <div className="row">
            <span className={stateBadgeClass(status.state)}>{STATE_LABELS[status.state]}</span>
            {status.role === 'answer_key' && (
              <span className="field-hint">Tệp đáp án tách riêng</span>
            )}
          </div>
          {status.filename && <h2>{status.filename}</h2>}

          <div
            className="stat-row"
            style={
              status.role === 'answer_key'
                ? { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }
                : undefined
            }
          >
            {status.role !== 'answer_key' && (
              <div className="stat-box">
                <div className="stat-num tabular">{status.imported_count}</div>
                <div className="stat-lbl">Câu hỏi đã nhập</div>
              </div>
            )}
            <div className="stat-box">
              <div className="stat-num tabular">
                {status.role === 'answer_key'
                  ? (status.answer_entry_count ?? 0)
                  : Math.max(status.answer_entry_count ?? 0, status.inline_answer_count ?? 0)}
              </div>
              <div className="stat-lbl">
                {status.role === 'answer_key' ? 'Đáp án đã đọc' : 'Đáp án đã đọc/ghép'}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-num tabular">
                {appliedImages} / {pendingImages}
              </div>
              <div className="stat-lbl">Ảnh đã gắn / chờ kiểm tra</div>
            </div>
          </div>

          {(status.issue_count > 0 || hasImageWarnings || status.error_code) && (
            <div className="notice warn">
              {status.issue_count > 0 && (
                <span>Có {status.issue_count} mục cần kiểm tra khi mở bộ câu hỏi. </span>
              )}
              {status.image_discovery?.state === 'partial' && (
                <span>Quét ảnh chỉ xong một phần, hãy kiểm tra thêm trong khay ảnh. </span>
              )}
              {hasComplexMathWarning && (
                <span>
                  Nghi có công thức toán học khó đọc từ PDF — mở mục Ảnh từ tài liệu bên dưới để cắt
                  vùng ảnh.{' '}
                </span>
              )}
              {status.error_code && (
                <span>Cảnh báo: {formatImportErrorCode(status.error_code).label}</span>
              )}
            </div>
          )}

          <div className="actions">
            {status.role === 'answer_key' ? (
              <>
                <Link
                  to={`/banks/${status.bank_id}?tab=merge&importId=${status.id}`}
                  className="btn btn-primary"
                >
                  Mở ghép đáp án
                </Link>
                <Link to={`/banks/${status.bank_id}`} className="btn">
                  Mở bộ câu hỏi ngay
                </Link>
              </>
            ) : (
              <>
                <Link to={`/banks/${status.bank_id}`} className="btn btn-primary">
                  Mở bộ câu hỏi ngay
                </Link>
                {(status.answer_entry_count ?? 0) > 0 && (
                  <Link
                    to={`/banks/${status.bank_id}?tab=merge&importId=${status.id}`}
                    className="btn"
                  >
                    Mở ghép đáp án
                  </Link>
                )}
              </>
            )}

            {status.state === 'partial' && (
              <button type="button" className="btn" disabled={retrying} onClick={handleRetry}>
                {retrying ? 'Đang gửi yêu cầu...' : 'Thử lại nhập'}
              </button>
            )}

            <Link to="/import" className="btn btn-ghost">
              Nhập tệp khác
            </Link>
          </div>
        </div>
      )}

      {status && (status.state === 'failed' || status.state === 'interrupted') && (
        <div className="surface stack">
          <div className="row">
            <span className={stateBadgeClass(status.state)}>{STATE_LABELS[status.state]}</span>
            {status.error_code && (
              <span className="badge badge-err">{formatImportErrorCode(status.error_code).label}</span>
            )}
          </div>
          <p className="muted" style={{ margin: 0 }}>
            Quá trình xử lý tài liệu chưa hoàn tất. Bạn có thể thử lại hoặc quay về chọn tệp khác.
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={retrying}
              onClick={handleRetry}
            >
              {retrying ? 'Đang gửi yêu cầu...' : 'Thử lại nhập'}
            </button>
            <Link to="/import" className="btn">
              Nhập tệp khác
            </Link>
          </div>
        </div>
      )}

      {status && showFullImageTrayButton && (
        <div className="stack">
          <div className="row">
            <button
              type="button"
              className="btn"
              aria-expanded={imagesOpen}
              onClick={() => setImagesOpen((v) => !v)}
            >
              <ImageIcon size={16} strokeWidth={1.75} aria-hidden="true" />
              Ảnh từ tài liệu
              {pendingImages + blockedImages > 0 && (
                <span className="badge badge-warn tabular">
                  {pendingImages + blockedImages} chờ kiểm tra
                </span>
              )}
            </button>
          </div>
          <p className="field-hint" style={{ margin: 0 }}>
            Ảnh rõ vị trí được tự gắn vào câu hỏi; ảnh còn lại nằm trong khay chờ kiểm tra.
          </p>
          <AnimatePresence initial={false}>
            {imagesOpen && (
              <motion.div
                key="imported-image-review-full"
                initial={reducedMotion ? false : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
              >
                <ImportedImageReview bankId={status.bank_id} importId={status.id} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {status && showPdfCropOnlyButton && (
        <div className="stack">
          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              aria-expanded={imagesOpen}
              onClick={() => setImagesOpen((v) => !v)}
            >
              <ImageIcon size={15} strokeWidth={1.75} aria-hidden="true" />
              {imagesOpen ? 'Ẩn công cụ cắt vùng PDF' : 'Cắt vùng ảnh thủ công từ PDF'}
            </button>
          </div>
          <AnimatePresence initial={false}>
            {imagesOpen && (
              <motion.div
                key="imported-image-review-crop"
                initial={reducedMotion ? false : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
              >
                <ImportedImageReview bankId={status.bank_id} importId={status.id} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </section>
  );
}
