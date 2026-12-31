import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { api, ApiError, createRequestId } from '../../api/client';
import type { components } from '../../api/types';
import { ownerImageUrl } from '../../components/QuestionImages';
import Select from '../../components/Select';
import ImageEditor from './ImageEditor';
import {
  buildExplanationImages,
  buildInlineImageLabels,
  clampInlineImageScale,
  fromDisplayInlineTokens,
  getInlineImageLabelMap,
  insertInlineImageToken,
  mapDisplayOffsetToCanonical,
  parseInlineImageSegments,
  removeInlineImageTokens,
  setInlineImageScale,
  toDisplayInlineTokens,
} from './inlineImages';
import { plainTextToRuns, runsToPlainText, TextRuns } from './TextRuns';

type ChapterDraft = components['schemas']['ChapterDraft'];
type ChoiceDraft = components['schemas']['ChoiceDraft'];
type ImageRef = components['schemas']['QuestionImageRef'];
type QuestionDraft = components['schemas']['QuestionDraft'];
type UpdateQuestion = components['schemas']['UpdateQuestion'];

export type QuestionEditorSaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

interface QuestionEditorProps {
  bankId?: string;
  question: QuestionDraft;
  chapters: ChapterDraft[];
  displayNumber?: number | string;
  hasFormatReview?: boolean;
  hideSaveAction?: boolean;
  saveTriggerRef?: RefObject<(() => void) | null>;
  onSaveStateChange?: (state: { saveState: QuestionEditorSaveState; imagePending: boolean }) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: (updated: QuestionDraft) => void;
}

function mergeExplanationImages(
  base: ImageRef[],
  explanation: QuestionDraft['explanation'],
  stemImages: QuestionDraft['stem_images'],
  choices: QuestionDraft['choices'],
): ImageRef[] {
  const merged = [...base];
  const seen = new Set(merged.map((img) => img.asset_id));
  for (const img of buildExplanationImages(explanation, stemImages, choices)) {
    if (!seen.has(img.asset_id)) {
      seen.add(img.asset_id);
      merged.push(img);
    }
  }
  return merged;
}

export default function QuestionEditor(props: QuestionEditorProps) {
  return <QuestionEditorSession key={props.question.id} {...props} />;
}

function QuestionEditorSession({
  question,
  bankId,
  chapters,
  displayNumber,
  hasFormatReview = false,
  hideSaveAction = false,
  saveTriggerRef,
  onSaveStateChange,
  onDirtyChange,
  onSaved,
}: QuestionEditorProps) {
  const [draft, setDraft] = useState<QuestionDraft>(question);
  const [explanationImages, setExplanationImages] = useState<ImageRef[]>(() =>
    buildExplanationImages(question.explanation, question.stem_images, question.choices),
  );
  const [explanationScales, setExplanationScales] = useState<Record<string, number>>(() => {
    const initialImages = buildExplanationImages(
      question.explanation,
      question.stem_images,
      question.choices,
    );
    return toDisplayInlineTokens(runsToPlainText(question.explanation), initialImages).scales;
  });
  const [saveState, setSaveState] = useState<QuestionEditorSaveState>('clean');
  const [pendingImages, setPendingImages] = useState<Record<string, boolean>>({});
  const imagePending = Object.values(pendingImages).some(Boolean);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [imageValidationAttempt, setImageValidationAttempt] = useState(0);
  const stemInputRef = useRef<HTMLTextAreaElement>(null);
  const explanationInputRef = useRef<HTMLTextAreaElement>(null);
  const explanationTouchedRef = useRef(false);
  const choiceInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const isDirty = saveState === 'dirty' || saveState === 'error' || imagePending;

  useEffect(() => {
    setDraft((prev) =>
      prev.id === question.id && prev.bank_position !== question.bank_position
        ? { ...prev, bank_position: question.bank_position }
        : prev,
    );
  }, [question.id, question.bank_position]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  function setSaveStateSynced(next: QuestionEditorSaveState) {
    setSaveState(next);
    onSaveStateChange?.({ saveState: next, imagePending });
  }

  useEffect(() => {
    onSaveStateChange?.({ saveState, imagePending });
  }, [saveState, imagePending, onSaveStateChange]);

  useEffect(() => {
    if (!isDirty) return;
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  function updateDraft(updater: (prev: QuestionDraft) => QuestionDraft) {
    setDraft((prev) => updater(prev));
    setSaveStateSynced('dirty');
    setErrorMessage(null);
  }

  function handleAddChoice() {
    const newChoice: ChoiceDraft = {
      id: createRequestId(),
      content: plainTextToRuns(''),
      source_refs: [],
    };
    updateDraft((prev) => ({
      ...prev,
      choices: [...prev.choices, newChoice],
    }));
  }

  function handleRemoveChoice(choiceId: string) {
    updateDraft((prev) => ({
      ...prev,
      choices: prev.choices.filter((c) => c.id !== choiceId),
      correct_choice_id: prev.correct_choice_id === choiceId ? null : prev.correct_choice_id,
    }));
  }

  function handleChoiceTextChange(choiceId: string, displayText: string) {
    updateDraft((prev) => ({
      ...prev,
      choices: prev.choices.map((c) => {
        if (c.id !== choiceId) return c;
        const { scales } = toDisplayInlineTokens(runsToPlainText(c.content), c.images);
        const nextCanonical = fromDisplayInlineTokens(displayText, c.images, scales);
        return { ...c, content: plainTextToRuns(nextCanonical) };
      }),
    }));
  }

  function handleInsertStemInline(assetId: string) {
    const input = stemInputRef.current;
    const rawStart = input?.selectionStart;
    const rawEnd = input?.selectionEnd;
    updateDraft((prev) => {
      const current = runsToPlainText(prev.stem);
      const start = mapDisplayOffsetToCanonical(current, prev.stem_images, rawStart);
      const end = mapDisplayOffsetToCanonical(current, prev.stem_images, rawEnd);
      const next = insertInlineImageToken(current, assetId, start, end);
      return next === current ? prev : { ...prev, stem: plainTextToRuns(next) };
    });
  }

  function handleScaleStemInline(assetId: string, scale: number) {
    const input = stemInputRef.current;
    const rawStart = input?.selectionStart;
    const rawEnd = input?.selectionEnd;
    updateDraft((prev) => {
      const current = runsToPlainText(prev.stem);
      const start = mapDisplayOffsetToCanonical(current, prev.stem_images, rawStart);
      const end = mapDisplayOffsetToCanonical(current, prev.stem_images, rawEnd);
      const next = setInlineImageScale(current, assetId, scale, start, end);
      return next === current ? prev : { ...prev, stem: plainTextToRuns(next) };
    });
  }

  function handleRemoveStemInline(assetId: string) {
    const displayToken = getInlineImageLabelMap(draft.stem_images).get(assetId)?.token;
    updateDraft((prev) => {
      const current = runsToPlainText(prev.stem);
      const next = removeInlineImageTokens(current, assetId, displayToken);
      return next === current ? prev : { ...prev, stem: plainTextToRuns(next) };
    });
  }

  function handleInsertChoiceInline(choiceId: string, assetId: string) {
    const input = choiceInputRefs.current[choiceId];
    const rawStart = input?.selectionStart;
    const rawEnd = input?.selectionEnd;
    updateDraft((prev) => ({
      ...prev,
      choices: prev.choices.map((c) => {
        if (c.id !== choiceId) return c;
        const current = runsToPlainText(c.content);
        const start = mapDisplayOffsetToCanonical(current, c.images, rawStart);
        const end = mapDisplayOffsetToCanonical(current, c.images, rawEnd);
        const next = insertInlineImageToken(current, assetId, start, end);
        return next === current ? c : { ...c, content: plainTextToRuns(next) };
      }),
    }));
  }

  function handleScaleChoiceInline(choiceId: string, assetId: string, scale: number) {
    const input = choiceInputRefs.current[choiceId];
    const rawStart = input?.selectionStart;
    const rawEnd = input?.selectionEnd;
    updateDraft((prev) => ({
      ...prev,
      choices: prev.choices.map((c) => {
        if (c.id !== choiceId) return c;
        const current = runsToPlainText(c.content);
        const start = mapDisplayOffsetToCanonical(current, c.images, rawStart);
        const end = mapDisplayOffsetToCanonical(current, c.images, rawEnd);
        const next = setInlineImageScale(current, assetId, scale, start, end);
        return next === current ? c : { ...c, content: plainTextToRuns(next) };
      }),
    }));
  }

  function handleRemoveChoiceInline(choiceId: string, assetId: string) {
    const targetChoice = draft.choices.find((c) => c.id === choiceId);
    const displayToken = getInlineImageLabelMap(targetChoice?.images).get(assetId)?.token;
    updateDraft((prev) => ({
      ...prev,
      choices: prev.choices.map((c) => {
        if (c.id !== choiceId) return c;
        const current = runsToPlainText(c.content);
        const next = removeInlineImageTokens(current, assetId, displayToken);
        return next === current ? c : { ...c, content: plainTextToRuns(next) };
      }),
    }));
  }

  function getExplanationSelection(): { rawStart?: number; rawEnd?: number } {
    const input = explanationInputRef.current;
    if (!input) return {};
    const rawStart = input.selectionStart;
    const rawEnd = input.selectionEnd;
    if (
      !explanationTouchedRef.current &&
      document.activeElement !== input &&
      rawStart === 0 &&
      rawEnd === 0 &&
      input.value.length > 0
    ) {
      return {};
    }
    return { rawStart, rawEnd };
  }

  function handleInsertExplanationInline(assetId: string) {
    const { rawStart, rawEnd } = getExplanationSelection();
    updateDraft((prev) => {
      const current = runsToPlainText(prev.explanation);
      const currentImages = mergeExplanationImages(
        explanationImages,
        prev.explanation,
        prev.stem_images,
        prev.choices,
      );
      const start = mapDisplayOffsetToCanonical(current, currentImages, rawStart);
      const end = mapDisplayOffsetToCanonical(current, currentImages, rawEnd);
      const next = insertInlineImageToken(current, assetId, start, end);
      return next === current ? prev : { ...prev, explanation: plainTextToRuns(next) };
    });
  }

  function handleScaleExplanationInline(assetId: string, scale: number) {
    const { rawStart, rawEnd } = getExplanationSelection();
    const clamped = clampInlineImageScale(scale);
    setExplanationScales((prev) => ({ ...prev, [assetId]: clamped }));
    updateDraft((prev) => {
      const current = runsToPlainText(prev.explanation);
      const currentImages = mergeExplanationImages(
        explanationImages,
        prev.explanation,
        prev.stem_images,
        prev.choices,
      );
      const start = mapDisplayOffsetToCanonical(current, currentImages, rawStart);
      const end = mapDisplayOffsetToCanonical(current, currentImages, rawEnd);
      const next = setInlineImageScale(current, assetId, clamped, start, end);
      return next === current ? prev : { ...prev, explanation: plainTextToRuns(next) };
    });
  }

  function handleRemoveExplanationInline(assetId: string) {
    const displayToken = getInlineImageLabelMap(effectiveExplanationImages).get(assetId)?.token;
    setExplanationScales((prev) => {
      if (!(assetId in prev)) return prev;
      const next = { ...prev };
      delete next[assetId];
      return next;
    });
    updateDraft((prev) => {
      const current = runsToPlainText(prev.explanation);
      const next = removeInlineImageTokens(current, assetId, displayToken);
      return next === current ? prev : { ...prev, explanation: plainTextToRuns(next) };
    });
  }

  function handleFormatDecision(
    choiceId: string,
    decision: 'strip_answer_marks' | 'keep_semantic' | '',
  ) {
    updateDraft((prev) => {
      const next = { ...(prev.choice_format_decisions ?? {}) };
      if (!decision) {
        delete next[choiceId];
      } else {
        next[choiceId] = decision;
      }
      return { ...prev, choice_format_decisions: next };
    });
  }

  async function handleSave() {
    const refs = [
      ...(draft.stem_images ?? []),
      ...draft.choices.flatMap((c) => c.images ?? []),
    ];
    if (refs.some((ref) => ref.alt.trim().length > 500)) {
      setImageValidationAttempt((attempt) => attempt + 1);
      setSaveStateSynced('error');
      setErrorMessage('Mô tả mỗi ảnh không được vượt quá 500 ký tự.');
      return;
    }
    if (imagePending) return;
    setSaveStateSynced('saving');
    setErrorMessage(null);
    const normalizedQuestion: QuestionDraft = {
      ...draft,
      stem_images: draft.stem_images?.map((ref) =>
        ref.alt.trim() ? ref : { ...ref, alt: 'Hình minh họa' },
      ),
      choices: draft.choices.map((choice, idx) =>
        choice.images?.length
          ? {
              ...choice,
              images: choice.images.map((ref) => {
                if (ref.alt.trim()) return ref;
                const choiceLabel = idx < 26 ? String.fromCharCode(65 + idx) : String(idx + 1);
                return { ...ref, alt: `Hình lựa chọn ${choiceLabel}` };
              }),
            }
          : choice,
      ),
    };
    try {
      const payload: UpdateQuestion = {
        revision: draft.revision,
        question: normalizedQuestion,
      };
      const updated = await api<QuestionDraft>(`/api/v1/questions/${draft.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setDraft(updated);
      const updatedExpImages = buildExplanationImages(
        updated.explanation,
        updated.stem_images,
        updated.choices,
      );
      setExplanationImages(updatedExpImages);
      setExplanationScales(
        toDisplayInlineTokens(runsToPlainText(updated.explanation), updatedExpImages).scales,
      );
      setSaveStateSynced('saved');
      onSaved(updated);
    } catch (err: unknown) {
      setSaveStateSynced('error');
      setErrorMessage(
        err instanceof ApiError ? err.message : 'Không lưu được câu hỏi. Vui lòng thử lại.',
      );
    }
  }

  if (saveTriggerRef) {
    saveTriggerRef.current = () => {
      void handleSave();
    };
  }

  const showFormatDecisions =
    hasFormatReview ||
    Boolean(draft.issues?.some((i) => i.code === 'format_review')) ||
    Object.keys(draft.choice_format_decisions ?? {}).length > 0;

  const effectiveNumber =
    draft.source_number?.trim() ||
    (displayNumber != null && displayNumber !== '' ? displayNumber : draft.bank_position);
  const stemCanonical = runsToPlainText(draft.stem);
  const { displayText: stemDisplayText } = toDisplayInlineTokens(
    stemCanonical,
    draft.stem_images,
  );
  const explanationCanonical = runsToPlainText(draft.explanation);
  const effectiveExplanationImages = useMemo(
    () =>
      mergeExplanationImages(
        explanationImages,
        draft.explanation,
        draft.stem_images,
        draft.choices,
      ),
    [explanationImages, draft.explanation, draft.stem_images, draft.choices],
  );
  const explanationLabels = buildInlineImageLabels(effectiveExplanationImages);
  const { displayText: explanationDisplayText } = toDisplayInlineTokens(
    explanationCanonical,
    effectiveExplanationImages,
  );

  return (
    <section className="surface stack" aria-label="Trình biên tập câu hỏi">
      <div className="panel-header">
        <div>
          <h3>
            {effectiveNumber != null && effectiveNumber !== ''
              ? `Chỉnh sửa Câu ${effectiveNumber}`
              : 'Chỉnh sửa câu hỏi'}
          </h3>
          <span className="field-hint tabular">Phiên bản {draft.revision}</span>
        </div>

        {!hideSaveAction && (
          <div className="actions">
            {saveState === 'dirty' && <span className="badge badge-warn">Chưa lưu</span>}
            {saveState === 'saving' && <span className="badge badge-warn">Đang lưu</span>}
            {saveState === 'saved' && <span className="badge badge-ok">Đã lưu</span>}
            {saveState === 'error' && <span className="badge badge-err">Lỗi</span>}
            <button
              type="button"
              className="btn btn-primary"
              disabled={saveState === 'saving' || imagePending}
              onClick={handleSave}
            >
              Lưu nháp
            </button>
          </div>
        )}
      </div>

      {errorMessage && (
        <div role="alert" className="alert">
          <span>{errorMessage}</span>
        </div>
      )}

      <div className="field">
        <label htmlFor="editor-chapter">Chương</label>
        <Select
          id="editor-chapter"
          className="select"
          value={draft.chapter_id}
          onChange={(value) => updateDraft((prev) => ({ ...prev, chapter_id: value }))}
          options={chapters.map((chapter) => ({
            value: chapter.id,
            label: chapter.title,
          }))}
        />
      </div>

      <div className="field">
        <label htmlFor="editor-stem">Nội dung câu hỏi</label>
        <textarea
          ref={stemInputRef}
          id="editor-stem"
          className="textarea"
          value={stemDisplayText}
          onChange={(e) => {
            const nextDisplay = e.target.value;
            updateDraft((prev) => {
              const { scales } = toDisplayInlineTokens(
                runsToPlainText(prev.stem),
                prev.stem_images,
              );
              const nextCanonical = fromDisplayInlineTokens(
                nextDisplay,
                prev.stem_images,
                scales,
              );
              return { ...prev, stem: plainTextToRuns(nextCanonical) };
            });
          }}
        />
        {stemCanonical.trim().length > 0 && (
          <div
            className="preview-box editor-live-preview"
            role="region"
            aria-label="Xem trước câu hỏi"
          >
            <span className="editor-live-preview-label">Xem trước</span>
            <div className="editor-live-preview-content">
              <TextRuns
                runs={draft.stem}
                images={draft.stem_images}
                imageUrl={ownerImageUrl}
              />
            </div>
          </div>
        )}
      </div>

      {bankId && (
        <ImageEditor
          key={`stem-${draft.id}`}
          bankId={bankId}
          title="Ảnh câu hỏi"
          images={draft.stem_images}
          text={runsToPlainText(draft.stem)}
          validationAttempt={imageValidationAttempt}
          onPendingChange={(pending) => setPendingImages((prev) => ({ ...prev, stem: pending }))}
          onChange={(update) =>
            updateDraft((prev) => ({ ...prev, stem_images: update(prev.stem_images ?? []) }))
          }
          onInsertInline={handleInsertStemInline}
          onScaleChange={handleScaleStemInline}
          onRemoveInline={handleRemoveStemInline}
        />
      )}

      <div className="stack-sm">
        <div className="row-between">
          <strong>Danh sách lựa chọn ({draft.choices.length})</strong>
          <button type="button" className="btn btn-sm" onClick={handleAddChoice}>
            <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
            Thêm lựa chọn
          </button>
        </div>

        {draft.choices.map((choice, idx) => {
          const choiceCanonical = runsToPlainText(choice.content);
          const { displayText: choiceDisplayText } = toDisplayInlineTokens(
            choiceCanonical,
            choice.images,
          );
          const hasChoicePreview =
            Boolean(
              choice.images?.length &&
                parseInlineImageSegments(choiceCanonical).some(
                  (seg) =>
                    seg.type === 'image' &&
                    choice.images!.some((img) => img.asset_id === seg.assetId),
                ),
            ) || choiceCanonical.includes('$');
          return (
          <div key={choice.id} className="stack-sm choice-with-images">
            <div className="choice-row">
              <label className="row choice-pick">
                <input
                  type="radio"
                  name={`correct-choice-${draft.id}`}
                  aria-label={`Đáp án đúng lựa chọn ${idx + 1}`}
                  checked={draft.correct_choice_id === choice.id}
                  onChange={() =>
                    updateDraft((prev) => ({ ...prev, correct_choice_id: choice.id }))
                  }
                />
                <span className="keycap" aria-hidden="true">
                  {String.fromCharCode(65 + (idx % 26))}
                </span>
              </label>

              <input
                ref={(el) => {
                  choiceInputRefs.current[choice.id] = el;
                }}
                className="input"
                aria-label={`Nội dung lựa chọn ${idx + 1}`}
                value={choiceDisplayText}
                onChange={(e) => handleChoiceTextChange(choice.id, e.target.value)}
              />

              {bankId && (
                <ImageEditor
                  iconOnly
                  bankId={bankId}
                  title={`Ảnh lựa chọn ${idx + 1}`}
                  images={choice.images}
                  text={choiceCanonical}
                  validationAttempt={imageValidationAttempt}
                  onPendingChange={(pending) =>
                    setPendingImages((prev) => ({ ...prev, [choice.id]: pending }))
                  }
                  onChange={(update) =>
                    updateDraft((prev) => ({
                      ...prev,
                      choices: prev.choices.map((c) =>
                        c.id === choice.id ? { ...c, images: update(c.images ?? []) } : c,
                      ),
                    }))
                  }
                  onInsertInline={(assetId) => handleInsertChoiceInline(choice.id, assetId)}
                  onScaleChange={(assetId, scale) => handleScaleChoiceInline(choice.id, assetId, scale)}
                  onRemoveInline={(assetId) => handleRemoveChoiceInline(choice.id, assetId)}
                />
              )}

              <button
                type="button"
                className="btn btn-sm btn-danger choice-remove-button"
                aria-label={`Xóa lựa chọn ${idx + 1}`}
                onClick={() => handleRemoveChoice(choice.id)}
              >
                <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                <span className="choice-remove-label">Xóa lựa chọn</span>
              </button>
            </div>

            {hasChoicePreview && (
              <div
                className="preview-box editor-choice-preview"
                role="region"
                aria-label={`Xem trước lựa chọn ${idx + 1}`}
              >
                <span className="editor-live-preview-label">Xem trước:</span>{' '}
                <TextRuns
                  runs={choice.content}
                  images={choice.images}
                  imageUrl={ownerImageUrl}
                />
              </div>
            )}

            {showFormatDecisions && (
              <div className="field">
                <label htmlFor={`format-decision-${choice.id}`}>
                  Xử lý định dạng cho lựa chọn {idx + 1}
                </label>
                <Select
                  id={`format-decision-${choice.id}`}
                  className="select"
                  value={draft.choice_format_decisions?.[choice.id] ?? ''}
                  onChange={(value) =>
                    handleFormatDecision(
                      choice.id,
                      value as 'strip_answer_marks' | 'keep_semantic' | '',
                    )
                  }
                  options={[
                    { value: '', label: 'Chọn cách xử lý' },
                    { value: 'strip_answer_marks', label: 'Xóa dấu đáp án' },
                    { value: 'keep_semantic', label: 'Giữ định dạng chữ' },
                  ]}
                />
              </div>
            )}
          </div>
          );
        })}
      </div>

      <div className="field">
        <label htmlFor="editor-explanation">Lời giải</label>
        <textarea
          ref={explanationInputRef}
          id="editor-explanation"
          className="textarea"
          value={explanationDisplayText}
          onFocus={() => {
            explanationTouchedRef.current = true;
          }}
          onClick={() => {
            explanationTouchedRef.current = true;
          }}
          onKeyUp={() => {
            explanationTouchedRef.current = true;
          }}
          onChange={(e) => {
            explanationTouchedRef.current = true;
            const nextDisplay = e.target.value;
            const currentScales = {
              ...explanationScales,
              ...toDisplayInlineTokens(explanationCanonical, effectiveExplanationImages).scales,
            };
            const nextCanonical = fromDisplayInlineTokens(
              nextDisplay,
              effectiveExplanationImages,
              currentScales,
            );
            const nextImages = buildExplanationImages(
              plainTextToRuns(nextCanonical),
              draft.stem_images,
              draft.choices,
            );
            if (nextImages.some((img) => !explanationImages.some((prev) => prev.asset_id === img.asset_id))) {
              setExplanationImages((prev) => {
                const seen = new Set(prev.map((img) => img.asset_id));
                return [...prev, ...nextImages.filter((img) => !seen.has(img.asset_id))];
              });
            }
            setExplanationScales(currentScales);
            updateDraft((prev) => ({
              ...prev,
              explanation: plainTextToRuns(nextCanonical),
            }));
          }}
        />
        {explanationLabels.length > 0 && (
          <div
            className="editor-inline-legend"
            role="group"
            aria-label="Đối chiếu ảnh trong lời giải"
          >
            {explanationLabels.map((label) => (
              <span key={label.assetId} className="editor-inline-legend-item">
                <span className="badge image-inline-badge">{label.badge}</span>
                <img
                  className="editor-inline-legend-thumb"
                  src={ownerImageUrl(label.assetId)}
                  alt=""
                />
              </span>
            ))}
          </div>
        )}
        {explanationCanonical.trim().length > 0 && (
          <div
            className="preview-box editor-live-preview"
            role="region"
            aria-label="Xem trước lời giải"
          >
            <span className="editor-live-preview-label">Xem trước</span>
            <div className="editor-live-preview-content">
              <TextRuns
                runs={draft.explanation}
                images={effectiveExplanationImages}
                imageUrl={ownerImageUrl}
              />
            </div>
          </div>
        )}
      </div>

      {bankId && (
        <ImageEditor
          key={`explanation-${draft.id}`}
          bankId={bankId}
          title="Ảnh lời giải"
          inlineOnly
          images={effectiveExplanationImages}
          text={explanationCanonical}
          validationAttempt={imageValidationAttempt}
          onPendingChange={(pending) =>
            setPendingImages((prev) => ({ ...prev, explanation: pending }))
          }
          onChange={(update) => {
            setExplanationImages((prev) =>
              update(
                mergeExplanationImages(prev, draft.explanation, draft.stem_images, draft.choices),
              ),
            );
            setSaveStateSynced('dirty');
            setErrorMessage(null);
          }}
          onInsertInline={handleInsertExplanationInline}
          onScaleChange={handleScaleExplanationInline}
          onRemoveInline={handleRemoveExplanationInline}
        />
      )}
    </section>
  );
}
