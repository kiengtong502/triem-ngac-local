import { ClipboardList, Play, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import { setBankBreadcrumbTitle } from '../../components/AppShell';
import Modal from '../../components/Modal';
import ExamBuilder from './ExamBuilder';

type AttemptSessionView = components['schemas']['AttemptSessionView'];
type BankDetail = components['schemas']['BankDetail'];
type ExamSummary = components['schemas']['ExamSummary'];

type DrawerState =
  | { mode: 'create' }
  | { mode: 'edit'; examId: string; title: string }
  | null;

function scopeLabel(scope: ExamSummary['scope_kind']): string {
  if (scope === 'chapter') return 'Theo chương';
  if (scope === 'mixed') return 'Đề trộn';
  return 'Cả bộ câu hỏi';
}

function drawLabel(draw: ExamSummary['draw_mode']): string {
  if (draw === 'non_repeating') return 'Không lặp';
  return draw === 'per_attempt' ? 'Bốc mới mỗi lượt' : 'Cố định 1 bộ';
}

export default function ExamList() {
  const { bankId = '' } = useParams();
  const navigate = useNavigate();

  const [bank, setBank] = useState<BankDetail | null>(null);
  const [exams, setExams] = useState<ExamSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [drawer, setDrawer] = useState<DrawerState>(null);
  const [modalSaving, setModalSaving] = useState(false);
  const [modalReady, setModalReady] = useState(false);
  const [modalDirty, setModalDirty] = useState(false);
  const [deletingExam, setDeletingExam] = useState<ExamSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busyExamId, setBusyExamId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!bankId) return;
    setLoading(true);
    setError(null);
    try {
      const [loadedBank, loadedExams] = await Promise.all([
        api<BankDetail>(`/api/v1/banks/${bankId}`),
        api<ExamSummary[]>(`/api/v1/banks/${bankId}/exams`),
      ]);
      setBank(loadedBank);
      setExams(loadedExams);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải danh sách đề.');
    } finally {
      setLoading(false);
    }
  }, [bankId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!bankId || !bank?.title) return;
    setBankBreadcrumbTitle(bankId, bank.title);
    return () => {
      setBankBreadcrumbTitle(bankId, null);
    };
  }, [bankId, bank?.title]);

  function openExamModal(next: NonNullable<DrawerState>) {
    setModalSaving(false);
    setModalReady(next.mode === 'create');
    setModalDirty(false);
    setDrawer(next);
  }

  function closeExamModal(force = false) {
    if (!force && modalSaving) return;
    if (
      !force &&
      modalDirty &&
      !window.confirm('Cấu hình đề hiện tại có thay đổi chưa lưu. Bạn có chắc muốn bỏ thay đổi?')
    ) {
      return;
    }
    setModalSaving(false);
    setModalReady(false);
    setModalDirty(false);
    setDrawer(null);
  }

  async function handleStartAttempt(examId: string) {
    setError(null);
    setBusyExamId(examId);
    try {
      const session = await api<AttemptSessionView>(`/api/v1/exams/${examId}/attempts`, {
        method: 'POST',
      });
      navigate(`/attempts/${session.id}`, {
        state: { initialSession: session, returnTo: `/banks/${bankId}/exams` },
      });
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể bắt đầu lượt làm bài.');
    } finally {
      setBusyExamId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingExam || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    setBusyExamId(deletingExam.id);
    try {
      await api<void>(`/api/v1/exams/${deletingExam.id}`, { method: 'DELETE' });
      setDeletingExam(null);
      await loadData();
    } catch (err: unknown) {
      setDeleteError(err instanceof ApiError ? err.message : 'Không thể xóa đề.');
    } finally {
      setDeleting(false);
      setBusyExamId(null);
    }
  }

  return (
    <section aria-label="Đề thi của bộ câu hỏi" className="stack">
      <div className="page-head">
        <div>
          <h1>Đề thi: {bank?.title ?? 'Bộ câu hỏi'}</h1>
          <p className="muted tabular">
            {bank
              ? `Nguồn câu: ${bank.question_count} câu hỏi · ${bank.chapters.length} chương`
              : 'Mỗi đề có cấu hình, phiên bản công bố và link riêng.'}
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openExamModal({ mode: 'create' })}
          >
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Tạo đề mới
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="notice error">
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="surface" role="status" aria-label="Đang tải danh sách đề">
          <div className="loading-line" />
          <div className="loading-line" />
          <p className="muted" style={{ margin: 0 }}>
            Đang tải danh sách đề…
          </p>
        </div>
      ) : exams.length === 0 ? (
        <div className="surface empty">
          <ClipboardList size={36} strokeWidth={1.75} aria-hidden="true" />
          <h2>Chưa có đề nào</h2>
          <p className="muted">Tạo đề mới từ bộ câu hỏi này để tự luyện hoặc chia sẻ.</p>
          <div className="actions" style={{ justifyContent: 'center' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => openExamModal({ mode: 'create' })}
            >
              Tạo đề mới
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="list-caption">
            <span className="tabular">Đề hiện có ({exams.length})</span>
          </div>
          <div className="exam-list">
            {exams.map((exam) => (
              <article key={exam.id} className="exam-card">
                <div className="exam-card-head">
                  <h2>
                    <Link to={`/exams/${exam.id}`}>{exam.title}</Link>
                  </h2>
                  <span
                    className={`badge ${exam.status === 'published' ? 'badge-ok' : ''}`}
                  >
                    {exam.status === 'published'
                      ? `Đã công bố v${exam.published_version ?? 1}`
                      : 'Bản nháp'}
                  </span>
                </div>

                <p className="muted tabular" style={{ margin: 0 }}>
                  {exam.mode === 'practice' ? 'Tự ôn tập' : 'Thi thử'} · {scopeLabel(exam.scope_kind)} ·{' '}
                  {drawLabel(exam.draw_mode)} · {exam.attempt_count} lượt
                </p>

                <div className="exam-card-actions">
                  {exam.status === 'published' && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary exam-card-primary-btn"
                      disabled={busyExamId === exam.id}
                      onClick={() => void handleStartAttempt(exam.id)}
                    >
                      <Play size={14} strokeWidth={1.75} aria-hidden="true" />
                      {exam.has_active_attempt ? 'Tiếp tục làm bài' : 'Bắt đầu làm bài'}
                    </button>
                  )}
                  <div className="exam-card-secondary-row">
                    <Link
                      to={`/exams/${exam.id}`}
                      className={`btn btn-sm${exam.status !== 'published' ? ' btn-primary' : ''}`}
                    >
                      Quản lý đề
                    </Link>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        openExamModal({ mode: 'edit', examId: exam.id, title: exam.title })
                      }
                    >
                      Chỉnh sửa
                    </button>
                    <Link to={`/exams/${exam.id}/analytics`} className="btn btn-sm">
                      Thống kê
                    </Link>
                    <button
                      type="button"
                      className="delete-bank exam-card-delete-btn"
                      aria-label={`Xóa đề ${exam.title}`}
                      title={`Xóa đề ${exam.title}`}
                      disabled={busyExamId === exam.id}
                      onClick={() => {
                        setDeleteError(null);
                        setDeletingExam(exam);
                      }}
                    >
                      <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {drawer && (
        <Modal
          variant="dialog"
          className="modal-editor"
          title={drawer.mode === 'create' ? 'Tạo đề mới' : `Chỉnh sửa · ${drawer.title}`}
          onClose={() => closeExamModal()}
          footer={
            <div className="modal-editor-foot">
              <div className="modal-editor-status">
                {modalSaving ? (
                  <span className="badge badge-warn">Đang lưu</span>
                ) : modalDirty ? (
                  <span className="badge badge-warn">Chưa lưu</span>
                ) : null}
              </div>
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  disabled={modalSaving}
                  onClick={() => closeExamModal()}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  form="exam-config-form"
                  className="btn btn-primary"
                  disabled={modalSaving || !modalReady}
                >
                  {modalSaving ? 'Đang lưu…' : 'Lưu nháp'}
                </button>
              </div>
            </div>
          }
        >
          <ExamBuilder
            bankId={drawer.mode === 'create' ? bankId : undefined}
            examId={drawer.mode === 'edit' ? drawer.examId : undefined}
            bank={bank}
            inDrawer
            externalActions
            onSavingChange={setModalSaving}
            onReadyChange={setModalReady}
            onDirtyChange={setModalDirty}
            onCreated={(created) => {
              closeExamModal(true);
              navigate(`/exams/${created.id}`);
            }}
            onUpdated={() => {
              closeExamModal(true);
              void loadData();
            }}
            onCancel={() => closeExamModal()}
          />
        </Modal>
      )}

      {deletingExam && (
        <Modal
          title="Xóa đề thi?"
          onClose={() => {
            if (!deleting) setDeletingExam(null);
          }}
        >
          <p>
            <strong>{deletingExam.title}</strong>
          </p>
          <p className="muted" style={{ margin: 0 }}>
            Xóa đề không xóa bộ câu hỏi nguồn. Thao tác này không thể hoàn tác.
          </p>
          {deleteError && (
            <div role="alert" className="notice error">
              <span>{deleteError}</span>
            </div>
          )}
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn"
              disabled={deleting}
              onClick={() => setDeletingExam(null)}
            >
              Hủy
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? 'Đang xóa…' : 'Xác nhận xóa'}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
