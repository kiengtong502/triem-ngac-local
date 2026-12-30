import { RefreshCw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, createRequestId } from '../../api/client';
import type { components } from '../../api/types';
import Select from '../../components/Select';
import { useReloadFeedback } from '../../lib/useReloadFeedback';
import { formatBlockKind } from '../library/issueLabels';
import { plainTextToRuns, runsToPlainText, TextRuns } from '../library/TextRuns';

type ChapterDraft = components['schemas']['ChapterDraft'];
type RestructureRequest = components['schemas']['RestructureRequest'];
type RestructureResult = components['schemas']['RestructureResult'];
type SourceBlock = components['schemas']['SourceBlock'];
type SourceBlockPage = components['schemas']['SourceBlockPage'];

interface UnclassifiedPanelProps {
  bankId: string;
  bankRevision: number;
  chapters: ChapterDraft[];
  onRestructured: (result: RestructureResult) => void;
}

export default function UnclassifiedPanel({
  bankId,
  bankRevision,
  chapters,
  onRestructured,
}: UnclassifiedPanelProps) {
  const [blocks, setBlocks] = useState<SourceBlock[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [chapterId, setChapterId] = useState<string>(chapters[0]?.id ?? '');
  const [stemText, setStemText] = useState('');
  const [choiceA, setChoiceA] = useState('');
  const [choiceB, setChoiceB] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const reloadFeedback = useReloadFeedback();

  useEffect(() => {
    if (!chapterId && chapters[0]) {
      setChapterId(chapters[0].id);
    }
  }, [chapters, chapterId]);

  async function loadBlocks(manual = false) {
    if (manual) {
      reloadFeedback.start();
    }
    let succeeded = false;
    setLoading(true);
    setError(null);
    try {
      const page = await api<SourceBlockPage>(
        `/api/v1/banks/${bankId}/unclassified?offset=0&limit=50`,
      );
      setBlocks(page.items);
      setTotal(page.total);
      succeeded = true;
    } catch (err: unknown) {
      setError(
        err instanceof ApiError ? err.message : 'Không thể tải danh sách khối chưa phân loại.',
      );
    } finally {
      setLoading(false);
      if (manual) {
        reloadFeedback.finish(succeeded);
      }
    }
  }

  useEffect(() => {
    void loadBlocks();
  }, [bankId]);

  function toggleBlock(block: SourceBlock) {
    setSelectedIds((prev) => {
      const exists = prev.includes(block.id);
      const next = exists ? prev.filter((id) => id !== block.id) : [...prev, block.id];
      if (!exists && !stemText) {
        setStemText(runsToPlainText(block.runs));
      }
      return next;
    });
  }

  async function handleConvert(event: FormEvent) {
    event.preventDefault();
    if (selectedIds.length === 0) {
      setError('Vui lòng chọn ít nhất một khối chưa phân loại.');
      return;
    }
    if (!chapterId || !stemText.trim()) {
      setError('Vui lòng chọn chương và nhập nội dung câu hỏi.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const selectedBlocks = blocks.filter((b) => selectedIds.includes(b.id));
      const choiceList = [choiceA, choiceB]
        .map((c) => c.trim())
        .filter(Boolean)
        .map((text) => ({
          id: createRequestId(),
          content: plainTextToRuns(text),
          source_refs: [],
        }));

      const payload: RestructureRequest = {
        bank_revision: bankRevision,
        question_ids: [],
        source_block_ids: selectedIds,
        replacements: [
          {
            id: createRequestId(),
            chapter_id: chapterId,
            source_number: null,
            stem: plainTextToRuns(stemText.trim()),
            choices: choiceList,
            choice_format_decisions: {},
            correct_choice_id: null,
            explanation: [],
            source_refs: selectedBlocks.map((b) => b.source),
            answer_evidence: [],
            issues: [],
            revision: 1,
          },
        ],
      };

      const result = await api<RestructureResult>(`/api/v1/banks/${bankId}/restructure`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setSelectedIds([]);
      setStemText('');
      setChoiceA('');
      setChoiceB('');
      onRestructured(result);
      await loadBlocks();
    } catch (err: unknown) {
      setError(
        err instanceof ApiError ? err.message : 'Không thể chuyển khối thành câu hỏi.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="surface stack" aria-label="Khối chưa phân loại">
      <div className="section-head" style={{ margin: 0 }}>
        <h2>Khối chưa phân loại ({total})</h2>
        <button
          type="button"
          className="btn btn-sm"
          aria-busy={reloadFeedback.isReloading || undefined}
          onClick={() => void loadBlocks(true)}
        >
          <RefreshCw
            size={15}
            strokeWidth={1.75}
            aria-hidden="true"
            className={reloadFeedback.isReloading ? 'reload-icon-spin' : undefined}
          />
          {reloadFeedback.label}
        </button>
      </div>
      <p className="muted" style={{ margin: 0 }}>
        Chọn các khối để tạo câu hỏi mới.
      </p>

      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
        </div>
      )}

      {loading && <p role="status">Đang tải khối chưa phân loại...</p>}

      {!loading && blocks.length === 0 && (
        <p className="muted" style={{ margin: 0 }}>
          Không có khối nội dung nào chưa phân loại.
        </p>
      )}

      {blocks.length > 0 && (
        <div className="stack-sm">
          {blocks.map((block) => (
            <label key={block.id} className="source-block row">
              <input
                type="checkbox"
                checked={selectedIds.includes(block.id)}
                onChange={() => toggleBlock(block)}
              />
              <div>
                <div className="field-hint mono">
                  Khối {block.order} ({formatBlockKind(block.kind)})
                </div>
                <div>
                  <TextRuns runs={block.runs} />
                </div>
              </div>
            </label>
          ))}
        </div>
      )}

      {selectedIds.length > 0 && (
        <form className="stack" onSubmit={handleConvert}>
          <h3>Chuyển {selectedIds.length} khối đã chọn thành câu hỏi mới</h3>
          <div className="field">
            <label htmlFor="unclassified-chapter">Chương đích</label>
            <Select
              id="unclassified-chapter"
              className="select"
              value={chapterId}
              onChange={(value) => setChapterId(value)}
              options={chapters.map((chapter) => ({
                value: chapter.id,
                label: chapter.title,
              }))}
            />
          </div>
          <div className="field">
            <label htmlFor="unclassified-stem">Nội dung câu hỏi mới</label>
            <textarea
              id="unclassified-stem"
              className="textarea"
              value={stemText}
              onChange={(e) => setStemText(e.target.value)}
            />
          </div>
          <div className="target-fields">
            <div className="field">
              <label htmlFor="unclassified-choice-a">Lựa chọn 1</label>
              <input
                id="unclassified-choice-a"
                className="input"
                value={choiceA}
                onChange={(e) => setChoiceA(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="unclassified-choice-b">Lựa chọn 2</label>
              <input
                id="unclassified-choice-b"
                className="input"
                value={choiceB}
                onChange={(e) => setChoiceB(e.target.value)}
              />
            </div>
          </div>
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Đang chuyển...' : 'Tạo câu hỏi từ khối đã chọn'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
