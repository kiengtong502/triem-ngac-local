import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ImagePlus, TextCursorInput, Trash2 } from 'lucide-react';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import QuestionImages, { ownerImageUrl } from '../../components/QuestionImages';
import {
  buildInlineImageLabels,
  DEFAULT_INLINE_IMAGE_SCALE,
  getInlineImageScale,
  MATH_FORMULA_ALT,
  MAX_INLINE_IMAGE_SCALE,
  MIN_INLINE_IMAGE_SCALE,
} from './inlineImages';

type ImageRef = components['schemas']['QuestionImageRef'];
type Asset = components['schemas']['ImageAssetView'];

const SCALE_PRESETS = [
  { label: 'Nhỏ', value: 75 },
  { label: 'Vừa', value: 100 },
  { label: 'Lớn', value: 140 },
] as const;

export default function ImageEditor({
  bankId,
  title,
  images = [],
  onChange,
  onPendingChange,
  validationAttempt = 0,
  iconOnly = false,
  inlineOnly = false,
  text,
  onInsertInline,
  onScaleChange,
  onRemoveInline,
}: {
  bankId: string;
  title: string;
  images?: ImageRef[];
  onChange: (update: (images: ImageRef[]) => ImageRef[]) => void;
  onPendingChange: (pending: boolean) => void;
  validationAttempt?: number;
  iconOnly?: boolean;
  inlineOnly?: boolean;
  text?: string;
  onInsertInline?: (assetId: string) => void;
  onScaleChange?: (assetId: string, scale: number) => void;
  onRemoveInline?: (assetId: string) => void;
}) {
  const id = useId();
  const [status, setStatus] = useState<'idle' | 'pending' | 'success' | 'error'>('idle');
  const [error, setError] = useState('');
  const file = useRef<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  const [expanded, setExpanded] = useState(false);
  const invalid = !inlineOnly && images.some(image => image.alt.trim().length > 500);
  const forced = invalid || status === 'pending' || status === 'error';
  const open = expanded || forced;
  const label = title.replace(/^Ảnh/, 'ảnh');
  const pending = useRef(false);
  useEffect(() => { active.current = true; return () => {
    active.current = false;
    if (pending.current) onPendingChange(false);
  }; }, []);
  useEffect(() => { if (!images.length && status !== 'pending' && status !== 'error') setExpanded(false); }, [images.length, status]);
  useEffect(() => {
    if (invalid || status === 'pending' || status === 'error') setExpanded(true);
    if (invalid) region.current?.querySelector<HTMLTextAreaElement>('textarea[aria-invalid="true"]')?.focus();
    else if (status === 'pending' || status === 'error') region.current?.focus();
  }, [invalid, validationAttempt, status]);
  async function upload(selected: File) {
    if (pending.current) return;
    pending.current = true;
    setExpanded(true);
    file.current = selected;
    setStatus('pending'); onPendingChange(true); setError('');
    const body = new FormData(); body.append('file', selected);
    try {
      const asset = await api<Asset>(`/api/v1/banks/${bankId}/images`, { method: 'POST', body });
      if (!active.current) return;
      onChange((previous) => [
        ...previous,
        { asset_id: asset.id, alt: inlineOnly ? MATH_FORMULA_ALT : '' },
      ]);
      if (inlineOnly) {
        onInsertInline?.(asset.id);
      }
      setStatus('success'); file.current = null;
    } catch (err) {
      if (!active.current) return;
      setError(err instanceof ApiError ? err.message : 'Không thể tải ảnh.'); setStatus('error');
    } finally { pending.current = false; if (active.current) onPendingChange(false); }
  }
  function move(index: number, direction: number) {
    onChange((previous) => {
      const next = [...previous];
      [next[index], next[index + direction]] = [next[index + direction], next[index]];
      return next;
    });
  }
  return <div role="group" aria-label={title} className={`image-editor stack-sm${iconOnly && !images.length && !open ? ' image-editor-compact' : ''}`}>
    <div className="image-editor-toolbar">
      {images.length > 0 && (
        <div className="image-editor-toolbar-summary">
          {!open && <img className="image-editor-thumbnail" src={ownerImageUrl(images[0].asset_id)} alt="" />}
          <span className="image-editor-count">{images.length} ảnh</span>
        </div>
      )}
      <div className="image-editor-toolbar-actions">
        {images.length > 0 && (
          <button type="button" className="btn btn-sm" aria-label={`${open ? 'Thu gọn' : 'Chỉnh sửa'} ${label}`} aria-expanded={open}
            aria-controls={`${id}-details`} disabled={forced} onClick={() => setExpanded(!open)}>{open ? 'Thu gọn ảnh' : 'Chỉnh sửa ảnh'}</button>
        )}
        <button type="button" className={`btn btn-sm${iconOnly ? ' btn-icon' : ''}`} disabled={status === 'pending'} aria-label={`Thêm ${label}`}
          onClick={() => picker.current?.click()}><ImagePlus size={18} aria-hidden="true" />{!iconOnly && 'Thêm ảnh'}</button>
      </div>
    </div>
    <input ref={picker} id={id} aria-label="Thêm ảnh" className="sr-only" tabIndex={-1} type="file" accept="image/png,image/jpeg,image/webp" disabled={status === 'pending'} onChange={(event) => {
      const selected = event.target.files?.[0]; event.target.value = '';
      if (selected) void upload(selected);
    }} />
    {open && <div id={`${id}-details`} ref={region} tabIndex={-1} className="stack-sm" aria-label={title}>
    <span className="muted-text">
      {inlineOnly
        ? 'Dùng PNG, JPEG hoặc WebP tĩnh (tối đa 5 MiB, 20 MP). Ảnh được chèn trực tiếp vào nội dung lời giải.'
        : 'Dùng PNG, JPEG hoặc WebP tĩnh (tối đa 5 MiB, 20 MP). Mô tả hình ảnh, không ghi đáp án.'}
    </span>
    {status === 'pending' && <span role="status">Đang tải ảnh…</span>}
    {status === 'success' && <span role="status">Đã tải ảnh</span>}
    {status === 'error' && <div role="alert" className="stack-sm"><span>{error}</span>
      <button type="button" className="btn btn-sm" onClick={() => file.current && void upload(file.current)}>Thử tải lại</button></div>}
    {(() => {
      const inlineLabels = buildInlineImageLabels(images);
      return images.map((image, index) => {
        const inlineLabel = inlineLabels[index];
        const inlineScale = text !== undefined ? getInlineImageScale(text, image.asset_id) : null;
        const isInline = inlineScale !== null;
        const currentScale = inlineScale ?? DEFAULT_INLINE_IMAGE_SCALE;
        const canEditInline = text !== undefined && Boolean(onInsertInline) && Boolean(onScaleChange);
        return <div key={`${image.asset_id}-${index}`} className="image-editor-item">
          <div className="image-editor-item-preview">
            <QuestionImages images={[image]} imageUrl={ownerImageUrl} />
          </div>
          <div className="image-editor-item-body stack-sm">
            <div className="image-editor-item-header">
              <div className="image-editor-item-meta">
                {inlineOnly ? (
                  <span className="badge image-inline-badge">
                    {inlineLabel ? inlineLabel.badge : `Ảnh ${index + 1}`}
                  </span>
                ) : (
                  <>
                    <label htmlFor={`${id}-${index}`}>Mô tả ảnh {index + 1}</label>
                    {inlineLabel && <span className="badge image-inline-badge">{inlineLabel.badge}</span>}
                  </>
                )}
                {canEditInline && (isInline ? (
                  <span className="badge badge-ok">Đang hiển thị giữa câu</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Chèn ảnh ${index + 1} giữa câu`}
                    onClick={() => onInsertInline?.(image.asset_id)}
                  >
                    <TextCursorInput size={16} strokeWidth={1.75} aria-hidden="true" />
                    Chèn giữa câu
                  </button>
                ))}
              </div>
              <div className="image-editor-item-actions">
                {!inlineOnly && (
                  <>
                    <button type="button" className="btn btn-sm" disabled={index === 0} aria-label={`Đưa ảnh ${index + 1} lên`} onClick={() => move(index, -1)}><ArrowUp size={16} strokeWidth={1.75} aria-hidden="true" />Lên</button>
                    <button type="button" className="btn btn-sm" disabled={index === images.length - 1} aria-label={`Đưa ảnh ${index + 1} xuống`} onClick={() => move(index, 1)}><ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />Xuống</button>
                  </>
                )}
                <button type="button" className="btn btn-sm btn-danger" aria-label={`Gỡ ảnh ${index + 1}`} onClick={() => {
                  onChange((previous) => previous.filter((_, i) => i !== index));
                  onRemoveInline?.(image.asset_id);
                }}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />Gỡ ảnh</button>
              </div>
            </div>
            {!inlineOnly && (
              <textarea
                rows={1}
                className="textarea image-editor-alt"
                id={`${id}-${index}`}
                value={image.alt}
                placeholder="Để trống nếu không cần hiện chữ dưới ảnh (hoặc gõ ví dụ: Hình 1)"
                aria-invalid={image.alt.trim().length > 500}
                maxLength={500}
                onChange={(event) => {
                  const alt = event.target.value;
                  onChange((previous) => previous.map((ref, i) => i === index ? { ...ref, alt } : ref));
                }}
              />
            )}
            {canEditInline && (
              <div className="image-scale-row">
                <input
                  type="range"
                  className="image-scale-slider"
                  min={MIN_INLINE_IMAGE_SCALE}
                  max={MAX_INLINE_IMAGE_SCALE}
                  step={5}
                  value={currentScale}
                  aria-label={`Kích thước hiển thị ảnh ${index + 1}`}
                  onChange={(event) => onScaleChange?.(image.asset_id, Number(event.target.value))}
                />
                <span className="field-hint tabular image-scale-value">Kích thước: {currentScale}%</span>
                <div className="image-scale-presets">
                  {SCALE_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      className={`btn btn-sm${isInline && currentScale === preset.value ? ' btn-primary' : ''}`}
                      aria-label={`${preset.label} (${preset.value}%) cho ảnh ${index + 1}`}
                      onClick={() => onScaleChange?.(image.asset_id, preset.value)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>;
      });
    })()}</div>}
  </div>;
}
