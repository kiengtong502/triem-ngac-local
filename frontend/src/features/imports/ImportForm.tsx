import {
  Check,
  ChevronRight,
  FileText,
  Plus,
  Upload,
} from 'lucide-react';
import { useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError, createRequestId } from '../../api/client';
import type { components } from '../../api/types';
import AccordionSection from '../../components/AccordionSection';
import Select from '../../components/Select';

type BankSummary = components['schemas']['BankSummary'];
type ImportStatus = components['schemas']['ImportStatus'];
type UploadRole = components['schemas']['Body_upload_api_v1_imports_post']['role'];

interface ImportFormProps {
  banks?: BankSummary[];
  defaultBankId?: string;
  onImportStarted?: (job: ImportStatus) => void;
}

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const ALLOWED_EXT_RE = /\.(pdf|docx|md|txt)$/i;

function validateFile(file: File | null): string | null {
  if (!file) return null;
  if (!ALLOWED_EXT_RE.test(file.name)) {
    return 'Sai loại tệp: dùng PDF có lớp chữ, DOCX, MD hoặc TXT.';
  }
  if (file.size > MAX_FILE_BYTES) {
    return 'Tệp vượt quá giới hạn 50 MiB.';
  }
  return null;
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1048576) {
    return `${(bytes / 1048576).toFixed(1)} MiB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

export default function ImportForm({
  banks = [],
  defaultBankId,
  onImportStarted,
}: ImportFormProps) {
  const navigate = useNavigate();
  const [role, setRole] = useState<UploadRole>('questions');
  const [bankId, setBankId] = useState<string>(defaultBankId ?? '');
  const [primaryFile, setPrimaryFile] = useState<File | null>(null);
  const [answerFile, setAnswerFile] = useState<File | null>(null);
  const [answerOpen, setAnswerOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [partialCreatedBankId, setPartialCreatedBankId] = useState<string | null>(null);

  const primaryInputRef = useRef<HTMLInputElement>(null);
  const answerInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  const effectiveBankId = defaultBankId ?? bankId;
  const primaryIssue = validateFile(primaryFile);
  const answerIssue = role === 'questions' ? validateFile(answerFile) : null;

  async function uploadSingle(
    file: File,
    uploadRole: UploadRole,
    targetBankId: string | null,
  ): Promise<ImportStatus> {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('role', uploadRole);
    formData.append('request_id', createRequestId());
    if (targetBankId) {
      formData.append('bank_id', targetBankId);
    }
    return api<ImportStatus>('/api/v1/imports', {
      method: 'POST',
      body: formData,
    });
  }

  function handlePrimarySelect(file: File | null) {
    setError(null);
    setPartialCreatedBankId(null);
    setPrimaryFile(file);
  }

  function handleAnswerSelect(file: File | null) {
    setError(null);
    setAnswerFile(file);
    if (file) {
      setAnswerOpen(true);
    }
  }

  function handleDragEnter(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (submitting) return;
    dragDepthRef.current += 1;
    setDragOver(true);
  }

  function handleDragOver(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
  }

  function handleDragLeave(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragOver(false);
    }
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    if (submitting) return;
    const files = event.dataTransfer.files;
    if (files.length !== 1) {
      setError('Chỉ chọn một tệp đề chính; tệp đáp án chọn ở mục bên dưới.');
      return;
    }
    handlePrimarySelect(files[0]);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setStatusMessage(null);
    setPartialCreatedBankId(null);

    if (!primaryFile) {
      setError('Vui lòng chọn tệp tài liệu cần tải lên.');
      return;
    }
    if (primaryIssue) {
      setError(primaryIssue);
      return;
    }
    if (role === 'questions' && answerIssue) {
      setError(answerIssue);
      return;
    }
    if (role === 'answer_key' && !effectiveBankId) {
      setError('Vui lòng chọn bộ câu hỏi đích khi tải tệp đáp án.');
      return;
    }

    setSubmitting(true);
    let firstJob: ImportStatus | null = null;
    try {
      setStatusMessage('Đang gửi tệp tài liệu...');
      firstJob = await uploadSingle(primaryFile, role, effectiveBankId || null);
      let finalJob = firstJob;

      if (role === 'questions' && answerFile) {
        setStatusMessage('Đã gửi tệp câu hỏi, đang gửi tiếp tệp đáp án...');
        finalJob = await uploadSingle(answerFile, 'answer_key', firstJob.bank_id);
      }

      if (onImportStarted) {
        onImportStarted(finalJob);
      } else {
        navigate(`/imports/${finalJob.id}`);
      }
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError ? err.message : 'Không thể tải tệp lên. Vui lòng thử lại.';
      if (firstJob) {
        setPartialCreatedBankId(firstJob.bank_id);
        setError(`Đã gửi tệp đề chính, nhưng không thể gửi tệp đáp án: ${msg}`);
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="import-wrap" aria-label="Nhập tài liệu">
      <div className="steps-inline" aria-label="Các bước nhập tài liệu">
        <span className={!submitting ? 'active' : undefined}>1 · Chọn tài liệu</span>
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className={submitting ? 'active' : undefined}>2 · Gửi và xử lý</span>
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>3 · Rà kết quả</span>
      </div>

      <form className="stack" onSubmit={handleSubmit}>
        <div className="u032">
          <button
            id="dropzone"
            type="button"
            className={`u032-zone${dragOver ? ' is-over' : ''}`}
            disabled={submitting}
            onClick={() => primaryInputRef.current?.click()}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <svg className="u032-dash" aria-hidden="true">
              <rect x="1" y="1" rx="17" />
            </svg>
            <span className="u032-orb">
              <Upload size={26} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <strong>
              Kéo thả một tệp hoặc <em>chọn từ máy</em>
            </strong>
            <small>PDF có lớp chữ · DOCX · MD · TXT · Tối đa 50 MiB</small>
          </button>

          <input
            ref={primaryInputRef}
            id="import-primary-file"
            className="sr-only"
            type="file"
            accept=".pdf,.docx,.md,.txt"
            aria-label="Chọn tệp tải lên"
            tabIndex={-1}
            disabled={submitting}
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              if (file) handlePrimarySelect(file);
            }}
          />

          <ul className="u032-list" aria-label="Tệp chính">
            {primaryFile && (
              <li
                className={`u032-row${primaryIssue ? ' fail' : submitting ? '' : ''}`}
                data-file-role="main"
              >
                <span className="u032-ic">
                  <FileText size={18} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <div className="u032-meta">
                  <strong>{primaryFile.name}</strong>
                  <span className="row-label">
                    Tệp chính · {formatFileSize(primaryFile.size)}
                  </span>
                  <small role="status">
                    {primaryIssue
                      ? primaryIssue
                      : submitting
                        ? 'Đang gửi lên máy chủ…'
                        : 'Đã chọn · sẵn sàng gửi'}
                  </small>
                </div>
                <div className="file-actions">
                  {submitting ? (
                    <span className="u032-st">
                      <span className="spinner" aria-hidden="true" />
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => primaryInputRef.current?.click()}
                      >
                        Đổi tệp
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handlePrimarySelect(null)}
                      >
                        Gỡ
                      </button>
                    </>
                  )}
                </div>
                <span
                  className={`u032-bar${submitting && !primaryIssue ? ' indeterminate' : ''}`}
                  aria-hidden="true"
                />
              </li>
            )}
          </ul>
        </div>

        {role === 'questions' ? (
          <section className="optional-answer" aria-label="Tệp đáp án tùy chọn">
            <button
              type="button"
              className="optional-toggle"
              aria-expanded={answerOpen}
              aria-controls="answer-panel"
              onClick={() => setAnswerOpen((open) => !open)}
            >
              <ChevronRight
                size={16}
                strokeWidth={1.75}
                className="optional-chevron"
                aria-hidden="true"
              />
              <span>Có tệp đáp án riêng?</span>
              {answerFile && <span className="badge">Đã chọn tệp</span>}
            </button>
            <p className="field-hint">
              Nếu đáp án đã nằm trong tệp đề, không cần tải thêm tệp này.
            </p>
            <div id="answer-panel" hidden={!answerOpen}>
              <input
                ref={answerInputRef}
                id="import-answer-file"
                className="sr-only"
                type="file"
                accept=".pdf,.docx,.md,.txt"
                aria-label="Tệp đáp án đi kèm (tùy chọn)"
                tabIndex={-1}
                disabled={submitting}
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  e.target.value = '';
                  if (file) handleAnswerSelect(file);
                }}
              />
              {answerFile ? (
                <ul className="u032-list" aria-label="Tệp đáp án tùy chọn">
                  <li
                    className={`u032-row${answerIssue ? ' fail' : ''}`}
                    data-file-role="answer"
                  >
                    <span className="u032-ic">
                      <FileText size={18} strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <div className="u032-meta">
                      <strong>{answerFile.name}</strong>
                      <span className="row-label">
                        Tệp đáp án · {formatFileSize(answerFile.size)}
                      </span>
                      <small role="status">
                        {answerIssue
                          ? answerIssue
                          : submitting
                            ? 'Chờ gửi sau tệp đề…'
                            : 'Đã chọn · sẽ gửi sau tệp đề'}
                      </small>
                    </div>
                    <div className="file-actions">
                      {!submitting && (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => answerInputRef.current?.click()}
                          >
                            Đổi tệp
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setAnswerFile(null)}
                          >
                            Gỡ
                          </button>
                        </>
                      )}
                    </div>
                    <span className="u032-bar" aria-hidden="true" />
                  </li>
                </ul>
              ) : (
                <div>
                  <button
                    type="button"
                    className="btn"
                    disabled={submitting}
                    onClick={() => answerInputRef.current?.click()}
                  >
                    <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                    Chọn tệp đáp án
                  </button>
                  <p className="field-hint" style={{ marginTop: 8, marginBottom: 0 }}>
                    PDF có lớp chữ / DOCX / MD / TXT · Tối đa 50 MiB
                  </p>
                </div>
              )}
            </div>
          </section>
        ) : (
          answerFile && (
            <p className="notice" style={{ margin: 0 }}>
              Tệp đáp án kèm đã chọn ({answerFile.name}) đang được giữ tạm, không gửi khi vai trò
              là &ldquo;Tệp đáp án riêng&rdquo;. Chuyển lại vai trò &ldquo;Tệp đề&rdquo; để dùng
              hoặc gỡ tệp đó.
            </p>
          )
        )}

        <div className="surface import-settings stack">
          <div className="field">
            <label htmlFor="import-role">Vai trò tài liệu</label>
            <Select
              id="import-role"
              className="select"
              value={role}
              disabled={submitting}
              onChange={(value) => {
                setRole(value as UploadRole);
                setError(null);
              }}
              options={[
                { value: 'questions', label: 'Tệp đề (có thể kèm đáp án)' },
                { value: 'answer_key', label: 'Tệp đáp án riêng (ghép bổ sung)' },
              ]}
            />
            {role === 'answer_key' && (
              <span className="field-hint">
                Đáp án riêng cần chọn bộ câu hỏi đích; không dùng thêm tệp đính kèm thứ hai.
              </span>
            )}
          </div>

          <div className="field">
            <label htmlFor="import-bank">Bộ câu hỏi đích</label>
            <Select
              id="import-bank"
              className="select"
              value={effectiveBankId}
              disabled={Boolean(defaultBankId) || submitting}
              required={role === 'answer_key'}
              onChange={(value) => setBankId(value)}
              options={[
                ...(role === 'questions' && !defaultBankId
                  ? [{ value: '', label: 'Tạo bộ câu hỏi mới' }]
                  : []),
                ...(role === 'answer_key' && !defaultBankId
                  ? [{ value: '', label: 'Chọn bộ câu hỏi đích' }]
                  : []),
                ...banks.map((bank) => ({
                  value: bank.id,
                  label: bank.title,
                })),
                ...(defaultBankId && !banks.some((b) => b.id === defaultBankId)
                  ? [{ value: defaultBankId, label: 'Bộ câu hỏi hiện tại' }]
                  : []),
              ]}
            />
          </div>
        </div>

        <AccordionSection title="Giới hạn và định dạng hỗ trợ">
          <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13, color: 'var(--text-2)' }}>
            <li>Định dạng: PDF (có lớp chữ), DOCX, Markdown, TXT (không hỗ trợ .doc hoặc PDF scan).</li>
            <li>Dung lượng tệp tối đa: 50 MiB.</li>
            <li>PDF tối đa 500 trang; DOCX tối đa 100 MiB sau giải nén.</li>
          </ul>
        </AccordionSection>

        {statusMessage && (
          <p role="status" className="muted" style={{ margin: 0 }}>
            {statusMessage}
          </p>
        )}

        {error && (
          <div role="alert" className="alert">
            <span>{error}</span>
            {partialCreatedBankId && (
              <Link to={`/banks/${partialCreatedBankId}`} className="btn btn-sm">
                Mở bộ vừa tạo
              </Link>
            )}
          </div>
        )}

        <div className="actions upload-actions">
          <button
            type="submit"
            className="btn btn-primary btn-lg"
            disabled={submitting}
          >
            {submitting ? (
              'Đang tải lên...'
            ) : (
              <>
                <Check size={17} strokeWidth={1.75} aria-hidden="true" />
                Tải lên và xử lý
              </>
            )}
          </button>
        </div>
      </form>
    </section>
  );
}
