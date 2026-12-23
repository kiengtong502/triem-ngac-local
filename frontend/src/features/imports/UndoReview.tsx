import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import Select from '../../components/Select';

type UndoFieldDiff = components['schemas']['UndoFieldDiff'];
type UndoPreview = components['schemas']['UndoPreview'];
type UndoPreviewRequest = components['schemas']['UndoPreviewRequest'];
type UndoRequest = components['schemas']['UndoRequest'];
type UndoResolution = components['schemas']['UndoResolution'];
type UndoResult = components['schemas']['UndoResult'];

interface UndoReviewProps {
  bankRevision: number;
  initialOperationId?: string;
  onUndone?: (result: UndoResult) => void;
}

function formatDiffValue(value: unknown): string {
  if (value === null || value === undefined) return '(trống)';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item && typeof item === 'object' && 'text' in item) {
          return String((item as { text: unknown }).text);
        }
        return JSON.stringify(item);
      })
      .join('');
  }
  return JSON.stringify(value);
}

function fieldLabel(field: UndoFieldDiff['field']): string {
  return field === 'correct_choice_id' ? 'Đáp án đúng' : 'Lời giải';
}

export default function UndoReview({
  bankRevision,
  initialOperationId = '',
  onUndone,
}: UndoReviewProps) {
  const [operationId, setOperationId] = useState(initialOperationId);
  const [preview, setPreview] = useState<UndoPreview | null>(null);
  const [actions, setActions] = useState<Record<string, UndoResolution['action']>>({});
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UndoResult | null>(null);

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
      onUndone?.(undone);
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
          <p className="muted" style={{ margin: 0 }}>
            Chỉ hoàn tác được lần ghép đáp án; thao tác xóa bộ hoặc xóa câu không khôi phục tại đây.
          </p>
        </div>
      </div>

      <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={handlePreview}>
        <div className="field" style={{ flex: 1, minWidth: 240 }}>
          <label htmlFor="undo-operation-id">Mã thao tác ghép</label>
          <input
            id="undo-operation-id"
            className="input mono"
            value={operationId}
            onChange={(e) => setOperationId(e.target.value)}
            placeholder="Nhập mã thao tác ghép"
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={loading}>
          {loading ? 'Đang tải...' : 'Xem trước hoàn tác'}
        </button>
      </form>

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

      {preview && (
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
                  return (
                    <tr key={key}>
                      <td>
                        <div className="tabular">Mục #{idx + 1}</div>
                        <div className="muted">{fieldLabel(item.field)}</div>
                        {item.conflict && (
                          <span className="badge badge-err">Có thay đổi sau khi ghép</span>
                        )}
                      </td>
                      <td>{formatDiffValue(item.before)}</td>
                      <td>{formatDiffValue(item.after)}</td>
                      <td>{formatDiffValue(item.current)}</td>
                      <td>
                        {item.conflict ? (
                          <div className="field">
                            <label htmlFor={`undo-select-${key}`}>
                              Cách xử lý xung đột mục #{idx + 1}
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
