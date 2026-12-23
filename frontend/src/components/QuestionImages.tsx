import { useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { apiUrl } from '../api/baseUrl';
import type { components } from '../api/types';
import Modal from './Modal';

type ImageRef = components['schemas']['QuestionImageRef'];
export const ownerImageUrl = (id: string) => apiUrl(`/api/v1/images/${id}`);
export const attemptImageUrl = (attempt: string, item: string) => (id: string) =>
  apiUrl(`/api/v1/attempts/${attempt}/items/${item}/images/${id}`);

export function InlineQuestionImage({
  image,
  imageUrl,
  scale = 100,
}: {
  image: ImageRef;
  imageUrl: (id: string) => string;
  scale?: number;
}) {
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [large, setLarge] = useState(false);
  const clamped = Math.max(50, Math.min(200, Math.round(scale)));
  const src = imageUrl(image.asset_id) + (retry ? `?retry=${retry}` : '');
  const inlineStyle = { '--inline-img-scale': String(clamped / 100) } as CSSProperties;

  return (
    <span className="inline-question-image" style={inlineStyle} data-inline-image-id={image.asset_id}>
      {failed ? (
        <span role="alert" className="inline-question-image-error">
          <span>Không tải được ảnh: {image.alt || 'Chưa có mô tả'}</span>
          <button
            className="btn btn-sm"
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setFailed(false);
              setRetry(retry + 1);
            }}
          >
            Thử tải ảnh lại
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="inline-question-image-btn"
          aria-label={`Xem lớn: ${image.alt || 'Ảnh'}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.focus();
            setLarge(true);
          }}
        >
          <img src={src} alt={image.alt} onError={() => setFailed(true)} />
        </button>
      )}
      {large &&
        createPortal(
          <Modal title={image.alt || 'Ảnh'} onClose={() => setLarge(false)}>
            <img
              className="question-image-large"
              src={src}
              alt={image.alt}
              onError={() => {
                setLarge(false);
                setFailed(true);
              }}
            />
          </Modal>,
          document.body,
        )}
    </span>
  );
}

function QuestionImage({ image, imageUrl }: { image: ImageRef; imageUrl: (id: string) => string }) {
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [large, setLarge] = useState(false);
  const isMath = image.alt === 'Công thức toán học';
  const src = imageUrl(image.asset_id) + (retry ? `?retry=${retry}` : '');
  return <div className={`question-image${isMath ? ' question-image-math' : ''}`}>
    {failed ? <div role="alert" className="stack-sm">
      <span>Không tải được ảnh: {image.alt || 'Chưa có mô tả'}</span>
      <button className="btn btn-sm" type="button" onClick={(e) => {
        e.preventDefault(); e.stopPropagation(); setFailed(false); setRetry(retry + 1);
      }}>Thử tải ảnh lại</button>
    </div> : <button
      type="button"
      className="question-image-frame"
      aria-label={`Xem lớn: ${image.alt || 'Ảnh'}`}
      onClick={(e) => {
        e.preventDefault(); e.stopPropagation(); e.currentTarget.focus(); setLarge(true);
      }}
    >
      <img src={src} alt={image.alt} onError={() => setFailed(true)} />
    </button>}
    {large && createPortal(<Modal title={image.alt || 'Ảnh'} onClose={() => setLarge(false)}>
      <img className="question-image-large" src={src} alt={image.alt} onError={() => { setLarge(false); setFailed(true); }} />
    </Modal>, document.body)}
  </div>;
}

export default function QuestionImages({ images, imageUrl }: {
  images?: ImageRef[] | null;
  imageUrl: (id: string) => string;
}) {
  if (!images?.length) return null;
  return <div className="question-images">{images.map((image, index) =>
    <QuestionImage key={`${image.asset_id}-${index}`} image={image} imageUrl={imageUrl} />,
  )}</div>;
}
