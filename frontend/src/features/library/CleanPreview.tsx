import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import QuestionImages, { ownerImageUrl } from '../../components/QuestionImages';
import { filterNonInlineImages } from './inlineImages';
import { formatQuestionIssueDetail } from './issueLabels';
import { TextRuns, type TextRun } from './TextRuns';

type CleanQuestion = components['schemas']['CleanQuestion'];

interface CleanPreviewProps {
  questionId: string;
  refreshKey?: number;
  onFormatReviewDetected?: (hasFormatReview: boolean) => void;
}

export const CHOICE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function choiceContent(runs: TextRun[], index: number): TextRun[] {
  const text = runs.map((run) => run.text).join('');
  const match = /^\s*(?:\(([A-Z])\)|([A-Z])[.)])\s+/i.exec(text);
  if (
    !match ||
    (match[1] ?? match[2]).toUpperCase() !== CHOICE_LETTERS[index] ||
    /^\s*C\.\s+Mác\b/i.test(text)
  ) {
    return runs;
  }
  let remaining = match[0].length;
  return runs.flatMap((run) => {
    const content = run.text.slice(remaining);
    remaining = Math.max(0, remaining - run.text.length);
    return content ? [{ ...run, text: content }] : [];
  });
}

export default function CleanPreview({
  questionId,
  refreshKey = 0,
  onFormatReviewDetected,
}: CleanPreviewProps) {
  const [preview, setPreview] = useState<CleanQuestion | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    api<CleanQuestion>(`/api/v1/questions/${questionId}/preview`)
      .then((data) => {
        if (!active) return;
        setPreview(data);
        const hasFormatReview = data.issues.some((issue) => issue.code === 'format_review');
        onFormatReviewDetected?.(hasFormatReview);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Không thể tải bản xem sạch.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [questionId, refreshKey, onFormatReviewDetected]);

  return (
    <section className="surface stack-sm" aria-label="Bản xem sạch câu hỏi">
      <div className="row-between">
        <h3>Bản xem sạch</h3>
        {loading && <span className="muted">Đang cập nhật...</span>}
      </div>

      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
        </div>
      )}

      {preview && (
        <div className="stack-sm">
          <div>
            <strong>Đề bài: </strong>
            <TextRuns
              runs={preview.stem}
              images={preview.stem_images}
              imageUrl={ownerImageUrl}
              emptyText={preview.stem_images?.length ? undefined : '(Chưa có nội dung)'}
            />
            <QuestionImages
              images={filterNonInlineImages(preview.stem_images, preview.stem)}
              imageUrl={ownerImageUrl}
            />
          </div>

          <ol className="stack-sm clean-choices">
            {preview.choices.map((choice, idx) => {
              const renderedRuns = choiceContent(choice.content, idx);
              return (
                <li key={choice.id} className="clean-choice">
                  <span className="keycap">{CHOICE_LETTERS[idx] ?? idx + 1}</span>
                  <span className="sr-only">. </span>
                  <div className="clean-choice-content">
                    <TextRuns
                      runs={renderedRuns}
                      images={choice.images}
                      imageUrl={ownerImageUrl}
                      emptyText={choice.images?.length ? undefined : '(Trống)'}
                    />
                    <QuestionImages
                      images={filterNonInlineImages(choice.images, renderedRuns)}
                      imageUrl={ownerImageUrl}
                    />
                  </div>
                </li>
              );
            })}
          </ol>

          {preview.issues.length > 0 && (
            <div className="stack-sm">
              {preview.issues.map((issue, idx) => {
                const formatted = formatQuestionIssueDetail(issue);
                return (
                  <div key={`${issue.code}-${idx}`} className="notice warn">
                    <span>
                      <strong>{formatted.label}:</strong> {formatted.detail}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
