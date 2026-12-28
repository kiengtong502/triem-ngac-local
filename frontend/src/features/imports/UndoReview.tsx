import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import Select from '../../components/Select';

type MergeOperationSummary = components['schemas']['MergeOperationSummary'];
type UndoFieldDiff = components['schemas']['UndoFieldDiff'];
type UndoPreview = components['schemas']['UndoPreview'];
type UndoPreviewRequest = components['schemas']['UndoPreviewRequest'];
type UndoRequest = components['schemas']['UndoRequest'];
type UndoResolution = components['schemas']['UndoResolution'];
type UndoResult = components['schemas']['UndoResult'];

interface UndoReviewProps {
  bankId?: string;
  bankRevision: number;
  initialOperationId?: string;
  onUndone?: (result: UndoResult) => void;
}

function formatDiffValue(value: unknown): string {
  if (value === null || value === undefined) return '(trống)';
  if (typeof value === 'string') return value.trim() ? value : '(trống)';
  if (Array.isArray(value)) {
    const text = value
      .map((item) => {
        if (item && typeof item === 'object' && 'text' in item) {
          return String((item as { text: unknown }).text);
        }
        return JSON.stringify(item);
      })
      .join('')
      .trim();
    return text || '(trống)';
  }
  return JSON.stringify(value);
}

function formatDiffCell(label: string | null | undefined, raw: unknown): string {
  if (typeof label === 'string' && label.trim().length > 0) {
    return label;
  }
  return formatDiffValue(raw);
}

function formatOperationOption(op: MergeOperationSummary): string {
  const parsed = new Date(op.created_at);
  const timeLabel = Number.isNaN(parsed.getTime())
    ? op.created_at
    : parsed.toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
  return `${timeLabel} (${op.changed_count} thay đổi)`;
}

function pickDefaultOperationId(
  ops: MergeOperationSummary[],
  currentId: string,
  afterUndo: boolean,
): string {
  if (ops.length === 0) {
    return afterUndo ? '' : currentId;
  }
  const preferred = ops.find((op) => op.changed_count > 0) ?? ops[0];
  if (!afterUndo && currentId) {
    const currentOp = ops.find((op) => op.id === currentId);
    if (currentOp && (currentOp.changed_count > 0 || preferred.changed_count === 0)) {
      return currentOp.id;
    }
  }
  return preferred.id;
}

function fieldLabel(field: UndoFieldDiff['field']): string {
  return field === 'correct_choice_id' ? 'Đáp án đúng' : 'Lời giải';
}

export default function UndoReview({
  bankId,
  bankRevision,
  initialOperationId = '',
  onUndone,
}: UndoReviewProps) {
  const [operationId, setOperationId] = useState(initialOperationId);
  const [operations, setOperations] = useState<MergeOperationSummary[]>([]);
  const [loadingOperations, setLoadingOperations] = useState(Boolean(bankId));
  const [preview, setPreview] = useState<UndoPreview | null>(null);
  const [actions, setActions] = useState<Record<string, UndoResolution['action']>>({});
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UndoResult | null>(null);

  useEffect(() => {
    if (initialOperationId) {
      setOperationId(initialOperationId);
    }
  }, [initialOperationId]);

  const loadOperations = useCallback(
    async (options?: { afterUndo?: boolean; isActive?: () => boolean }) => {
      if (!bankId) return;
      const afterUndo = options?.afterUndo ?? false;
      const isActive = options?.isActive ?? (() => true);
      if (!afterUndo) {
        setLoadingOperations(true);
      }
      try {
        const data = await api<MergeOperationSummary[]>(
          `/api/v1/banks/${bankId}/merge-operations`,
        );
        if (!isActive() || !Array.isArray(data)) return;
        setOperations(data);
        setOperationId((current) => pickDefaultOperationId(data, current, afterUndo));
      } catch {
        // Giữ nguyên initialOperationId nếu không tải được lịch sử thao tác ghép
      } finally {
        if (!afterUndo && isActive()) {
          setLoadingOperations(false);
        }
      }
    },
    [bankId],
  );

  useEffect(() => {
    if (!bankId) {
      setOperations([]);
      setLoadingOperations(false);
      return;
    }
    let active = true;
    void loadOperations({ isActive: () => active });
    return () => {
      active = false;
    };
  }, [bankId, loadOperations]);

  function itemKey(item: UndoFieldDiff): string {
    return `${item.question_id}:${item.field}`;
  }

  async function handlePreview(event: FormEvent) {
    event.preventDefault();
    if (!operationId.trim()) {
      setError('Vui lòng nhập mã thao tác ghép cần hoàn tác.');
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const payload: UndoPreviewRequest = { bank_revision: bankRevision };
      const data = await api<UndoPreview>(
        `/api/v1/merge-operations/${operationId.trim()}/undo-preview`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setPreview(data);
      const initialActions: Record<string, UndoResolution['action']> = {};
      for (const item of data.items) {
        initialActions[itemKey(item)] = item.conflict ? 'keep_current' : 'restore_before';
      }
      setActions(initialActions);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể xem trước hoàn tác.');
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmUndo() {
    if (!preview) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload: UndoRequest = {
        bank_revision: preview.bank_revision,
        resolutions: preview.items.map((item) => ({
          question_id: item.question_id,
          field: item.field,
          action: actions[itemKey(item)] ?? 'restore_before',
        })),
      };
      const undone = await api<UndoResult>(
        `/api/v1/merge-operations/${preview.operation_id}/undo`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setResult(undone);
      setPreview(null);
      onUndone?.(undone);
      if (bankId) {
        void loadOperations({ afterUndo: true });
      }
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể thực hiện hoàn tác.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="surface stack" aria-label="Hoàn tác ghép đáp án">
      <div className="section-head" style={{ margin: 0 }}>
        <div>
          <h2>Xem trước và hoàn tác ghép đáp án</h2>
        </div>
      </div>

      {loadingOperations && !operationId && !preview ? (
        <p className="muted" style={{ margin: 0 }}>
          Đang tải lịch sử ghép đáp án...
        </p>
      ) : operationId || preview ? (
        <form className="row undo-lookup-row" onSubmit={handlePreview}>
          {operations.length > 1 && (
            <div className="field undo-lookup-field">
              <label htmlFor="undo-operation-select">Lần ghép đáp án</label>
              <Select
                id="undo-operation-select"
                className="select"
                value={operationId}
                onChange={(value) => {
                  setOperationId(value);
                  setPreview(null);
                  setResult(null);
                  setError(null);
                }}
                options={operations.map((op) => ({
                  value: op.id,
                  label: formatOperationOption(op),
                }))}
              />
            </div>
          )}
          <button type="submit" className="btn btn-primary undo-lookup-submit" disabled={loading}>
            {loading ? 'Đang tải...' : 'Xem trước hoàn tác'}
          </button>
        </form>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          Chưa có thao tác ghép đáp án nào gần đây.
        </p>
      )}

      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
        </div>
      )}

      {result && (
        <div role="status" className="notice success">
          Đã hoàn tác (phiên bản bộ câu hỏi: {result.revision}).
        </div>
      )}

      {preview && preview.items.length === 0 && (
        <div role="status" className="notice">
          Lần ghép này không có thay đổi nào cần hoàn tác.
        </div>
      )}

      {preview && preview.items.length > 0 && (
        <div className="stack">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Câu hỏi / Trường</th>
                  <th>Trước khi ghép</th>
                  <th>Sau khi ghép</th>
                  <th>Hiện tại</th>
                  <th>Xử lý</th>
                </tr>
              </thead>
              <tbody>
                {preview.items.map((item, idx) => {
                  const key = itemKey(item);
                  const questionTitle = item.question_label ?? `Câu ${idx + 1}`;
                  return (
                    <tr key={key}>
                      <td>
                        <div className="tabular">{questionTitle}</div>
                        <div className="muted">{fieldLabel(item.field)}</div>
                        {item.conflict && (
                          <span className="badge badge-err">Có thay đổi sau khi ghép</span>
                        )}
                      </td>
                      <td>{formatDiffCell(item.before_label, item.before)}</td>
                      <td>{formatDiffCell(item.after_label, item.after)}</td>
                      <td>{formatDiffCell(item.current_label, item.current)}</td>
                      <td>
                        {item.conflict ? (
                          <div className="field">
                            <label htmlFor={`undo-select-${key}`}>
                              Cách xử lý xung đột {questionTitle.toLowerCase()}
                            </label>
                            <Select
                              id={`undo-select-${key}`}
                              className="select"
                              value={actions[key] ?? 'keep_current'}
                              onChange={(value) =>
                                setActions((prev) => ({
                                  ...prev,
                                  [key]: value as UndoResolution['action'],
                                }))
                              }
                              options={[
                                { value: 'keep_current', label: 'Giữ bản hiện tại' },
                                { value: 'restore_before', label: 'Khôi phục trước khi ghép' },
                              ]}
                            />
                          </div>
                        ) : (
                          <span className="field-hint">Khôi phục trước khi ghép</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting}
              onClick={handleConfirmUndo}
            >
              {submitting ? 'Đang hoàn tác...' : 'Xác nhận hoàn tác'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
