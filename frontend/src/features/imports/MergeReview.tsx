import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import Select from '../../components/Select';
import { TextRuns } from '../library/TextRuns';

type ChapterDraft = components['schemas']['ChapterDraft'];
type ImportStatus = components['schemas']['ImportStatus'];
type MergePreview = components['schemas']['MergePreview'];
type MergePreviewRequest = components['schemas']['MergePreviewRequest'];
type MergeRequest = components['schemas']['MergeRequest'];
type MergeResolution = components['schemas']['MergeResolution'];
type MergeResult = components['schemas']['MergeResult'];
type MergeRow = components['schemas']['MergeRow'];

interface MergeReviewProps {
  bankId: string;
  bankRevision: number;
  chapters: ChapterDraft[];
  initialImportId?: string;
  onMerged?: (result: MergeResult) => void;
}

const STATUS_LABEL: Record<MergeRow['status'], string> = {
  matched: 'Khớp tự động',
  ambiguous: 'Cần chọn câu đích',
  unmatched: 'Không khớp',
  conflict: 'Xung đột dữ liệu',
};

function statusBadge(status: MergeRow['status']): string {
  if (status === 'matched') return 'badge badge-ok';
  if (status === 'ambiguous' || status === 'unmatched') return 'badge badge-warn';
  return 'badge badge-err';
}

export default function MergeReview({
  bankId,
  bankRevision,
  chapters,
  initialImportId = '',
  onMerged,
}: MergeReviewProps) {
  const [importId, setImportId] = useState(initialImportId);
  const [answerImports, setAnswerImports] = useState<ImportStatus[]>([]);
  const [loadingImports, setLoadingImports] = useState(true);
  const [scopeChapterId, setScopeChapterId] = useState<string>('');
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, MergeResolution>>({});
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MergeResult | null>(null);

  useEffect(() => {
    if (initialImportId) {
      setImportId(initialImportId);
    }
  }, [initialImportId]);

  useEffect(() => {
    let active = true;
    setLoadingImports(true);
    api<ImportStatus[]>(`/api/v1/banks/${bankId}/imports?role=answer_key`)
      .then((items) => {
        if (!active) return;
        const completed = Array.isArray(items)
          ? items.filter((job) => job.state === 'succeeded' || job.state === 'partial')
          : [];
        setAnswerImports(completed);
        setImportId((current) => current || completed[0]?.id || '');
      })
      .catch(() => {
        if (!active) return;
        setAnswerImports([]);
      })
      .finally(() => {
        if (active) setLoadingImports(false);
      });
    return () => {
      active = false;
    };
  }, [bankId]);

  function initResolutions(rows: MergeRow[]): Record<string, MergeResolution> {
    const map: Record<string, MergeResolution> = {};
    for (const row of rows) {
      map[row.entry_id] = {
        entry_id: row.entry_id,
        question_id:
          row.status === 'ambiguous'
            ? null
            : row.candidate_question_ids.length === 1
              ? row.candidate_question_ids[0]
              : null,
        action: row.status === 'unmatched' ? 'skip' : 'apply',
        replace_answer: false,
        replace_explanation: false,
      };
    }
    return map;
  }

  async function handlePreview(event: FormEvent) {
    event.preventDefault();
    if (!importId.trim()) {
      setError('Vui lòng nhập mã tiến trình tệp đáp án.');
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const body: MergePreviewRequest = {
        import_id: importId.trim(),
        scope_chapter_id: scopeChapterId ? scopeChapterId : null,
      };
      const data = await api<MergePreview>(`/api/v1/banks/${bankId}/merge-preview`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setPreview(data);
      setResolutions(initResolutions(data.rows));
    } catch (err: unknown) {
      setError(
        err instanceof ApiError ? err.message : 'Không thể tạo bản xem trước ghép đáp án.',
      );
    } finally {
      setLoading(false);
    }
  }

  function updateResolution(entryId: string, patch: Partial<MergeResolution>) {
    setResolutions((prev) => ({
      ...prev,
      [entryId]: { ...prev[entryId], ...patch },
    }));
  }

  function validateBeforeApply(): string | null {
    if (!preview) return 'Chưa có bản xem trước ghép đáp án.';
    for (let idx = 0; idx < preview.rows.length; idx += 1) {
      const row = preview.rows[idx];
      const res = resolutions[row.entry_id];
      if (!res || res.action === 'skip') continue;

      if (row.status === 'ambiguous' && !res.question_id) {
        return `Đáp án ${idx + 1} có nhiều câu khớp: hãy chọn câu hỏi đích hoặc chuyển sang Bỏ qua.`;
      }
      if (row.status === 'conflict') {
        const needsAnswerConfirm =
          row.conflicts.includes('correct_choice_id') && !res.replace_answer;
        const needsExplanationConfirm =
          row.conflicts.includes('explanation') && !res.replace_explanation;
        if (needsAnswerConfirm || needsExplanationConfirm) {
          return `Đáp án ${idx + 1} bị xung đột: hãy đánh dấu xác nhận ghi đè hoặc chuyển sang Bỏ qua.`;
        }
      }
    }
    return null;
  }

  async function handleApply() {
    if (!preview) return;
    const validationError = validateBeforeApply();
    if (validationError) {
      setError(validationError);
      return;
    }

    setApplying(true);
    setError(null);
    try {
      const payload: MergeRequest = {
        preview_id: preview.id,
        bank_revision: preview.bank_revision ?? bankRevision,
        resolutions: preview.rows.map((row) => resolutions[row.entry_id]),
      };
      const merged = await api<MergeResult>(`/api/v1/banks/${bankId}/merge`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setResult(merged);
      onMerged?.(merged);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể áp dụng ghép đáp án.');
    } finally {
      setApplying(false);
    }
  }

  return (
    <section className="surface stack" aria-label="Ghép đáp án">
      <div className="section-head" style={{ margin: 0 }}>
        <div>
          <h2>Đối chiếu và ghép tệp đáp án</h2>
        </div>
      </div>

      {answerImports.length > 0 || importId ? (
        <form className="stack-sm" onSubmit={handlePreview}>
          <div className="merge-preview-controls">
            <div className="field">
              <label htmlFor="merge-import-id">Tệp đáp án</label>
              <Select
                id="merge-import-id"
                className="select"
                value={importId}
                onChange={(value) => setImportId(value)}
                options={[
                  ...(importId && !answerImports.some((job) => job.id === importId)
                    ? [{ value: importId, label: 'Tệp đáp án đã chọn' }]
                    : []),
                  ...answerImports.map((job) => {
                    const label = job.filename || 'Tệp đáp án';
                    const count = job.answer_entry_count ?? 0;
                    const suffix = job.state === 'partial' ? ', hoàn tất một phần' : '';
                    return {
                      value: job.id,
                      label: `${label} (${count} đáp án${suffix})`,
                    };
                  }),
                ]}
              />
            </div>

            <div className="field">
              <label htmlFor="merge-scope-chapter">Phạm vi chương</label>
              <Select
                id="merge-scope-chapter"
                className="select"
                value={scopeChapterId}
                onChange={(value) => setScopeChapterId(value)}
                options={[
                  { value: '', label: 'Cả bộ câu hỏi' },
                  ...chapters.map((chapter) => ({
                    value: chapter.id,
                    label: chapter.title,
                  })),
                ]}
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? 'Đang đối chiếu...' : 'Xem trước ghép đáp án'}
            </button>
          </div>
        </form>
      ) : loadingImports ? (
        <p className="muted" style={{ margin: 0 }}>
          Đang tải danh sách tệp đáp án...
        </p>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          Chưa có tệp đáp án riêng nào. Tải tệp đáp án ở tab <strong>Nhập thêm tệp</strong> để đối chiếu và ghép vào bộ câu hỏi này.
        </p>
      )}

      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
        </div>
      )}

      {result && (
        <div role="status" className="notice success">
          Đã áp dụng ghép đáp án (phiên bản {result.revision}). Bạn có thể xem lại hoặc hoàn tác tại tab Hoàn tác ghép.
        </div>
      )}

      {preview && (
        <div className="stack">
          <div className="row-between">
            <span className="muted tabular">Tổng số mục đáp án: {preview.rows.length}</span>
            <button type="button" className="btn btn-primary" disabled={applying} onClick={handleApply}>
              {applying ? 'Đang áp dụng...' : 'Áp dụng ghép'}
            </button>
          </div>

          <div className="stack-sm">
            {preview.rows.map((row, rowIdx) => {
              const res = resolutions[row.entry_id];
              if (!res) return null;
              const rowRefLabel = row.source_number ?? String(rowIdx + 1);
              const entryLabel =
                row.source_number && row.proposed_answer_label
                  ? `Câu ${row.source_number} → Đáp án ${row.proposed_answer_label}`
                  : row.source_number
                    ? `Câu ${row.source_number}`
                    : row.proposed_answer_label
                      ? `Đáp án ${rowIdx + 1} → ${row.proposed_answer_label}`
                      : `Đáp án ${rowIdx + 1}`;
              return (
                <div key={row.entry_id} className="preview-box stack-sm">
                  <div className="row-between merge-row-head">
                    <span className="merge-entry-id">{entryLabel}</span>
                    <span className={statusBadge(row.status)}>{STATUS_LABEL[row.status]}</span>
                  </div>

                  {row.question_preview && (
                    <p className="muted merge-question-preview">{row.question_preview}</p>
                  )}

                  <div className="row-between merge-row-action">
                    <label className="merge-action-label" htmlFor={`merge-action-${row.entry_id}`}>
                      Tùy chọn ghép
                    </label>
                    <Select
                      id={`merge-action-${row.entry_id}`}
                      aria-label={`Tùy chọn ghép cho câu ${rowRefLabel}`}
                      className="select merge-action-select"
                      value={res.action}
                      onChange={(value) =>
                        updateResolution(row.entry_id, {
                          action: value as MergeResolution['action'],
                        })
                      }
                      options={[
                        {
                          value: 'apply',
                          label: 'Áp dụng',
                          disabled: row.status === 'unmatched',
                        },
                        { value: 'skip', label: 'Bỏ qua (giữ chưa ghép)' },
                      ]}
                    />
                  </div>

                  {row.explanation.length > 0 && (
                    <div className="muted">
                      Lời giải đề xuất: <TextRuns runs={row.explanation} />
                    </div>
                  )}

                  {row.status === 'ambiguous' && res.action === 'apply' && (
                    <div className="field">
                      <label htmlFor={`merge-target-${row.entry_id}`}>Câu hỏi đích</label>
                      <Select
                        id={`merge-target-${row.entry_id}`}
                        aria-label={`Câu hỏi đích cho câu ${rowRefLabel}`}
                        className="select"
                        value={res.question_id ?? ''}
                        onChange={(value) =>
                          updateResolution(row.entry_id, { question_id: value || null })
                        }
                        options={[
                          { value: '', label: 'Chọn câu hỏi đích' },
                          ...row.candidate_question_ids.map((qid, cIdx) => ({
                            value: qid,
                            label: `Câu gợi ý ${cIdx + 1}`,
                          })),
                        ]}
                      />
                    </div>
                  )}

                  {row.status === 'conflict' && res.action === 'apply' && (
                    <div className="stack-sm">
                      <span className="field-hint">
                        Xung đột tại:{' '}
                        {row.conflicts
                          .map((c) =>
                            c === 'correct_choice_id'
                              ? 'Đáp án đúng'
                              : c === 'explanation'
                                ? 'Lời giải'
                                : c,
                          )
                          .join(', ')}
                        . Xác nhận ghi đè:
                      </span>
                      {row.conflicts.includes('correct_choice_id') && (
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={res.replace_answer}
                            onChange={(e) =>
                              updateResolution(row.entry_id, {
                                replace_answer: e.target.checked,
                              })
                            }
                          />
                          <span>Ghi đè đáp án đúng (câu {rowRefLabel})</span>
                        </label>
                      )}
                      {row.conflicts.includes('explanation') && (
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={res.replace_explanation}
                            onChange={(e) =>
                              updateResolution(row.entry_id, {
                                replace_explanation: e.target.checked,
                              })
                            }
                          />
                          <span>Ghi đè lời giải (câu {rowRefLabel})</span>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
