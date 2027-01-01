import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type SyntheticEvent,
} from 'react';
import useModalFocus from './useModalFocus';

const MIN_ZOOM = 50;
const MAX_ZOOM = 400;
const ZOOM_STEP = 25;
const DEFAULT_ZOOM = 100;
const DOUBLE_CLICK_ZOOM = 200;
const STAGE_PADDING = 48;
const MOTION_EASE = [0.22, 1, 0.36, 1] as const;

function clampZoom(value: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value / ZOOM_STEP) * ZOOM_STEP));
}

function computeBaseSize(
  natW: number,
  natH: number,
  stageW: number,
  stageH: number,
): { width: number; height: number } | null {
  if (natW <= 0 || natH <= 0) return null;
  const availW = Math.max(stageW - STAGE_PADDING, 240);
  const availH = Math.max(stageH - STAGE_PADDING, 200);
  const fitScale = Math.min(availW / natW, availH / natH);
  const minComfortableW = Math.min(availW * 0.85, Math.max(natW, Math.min(720, availW * 0.65)));
  const scale = fitScale < 1 ? fitScale : Math.min(fitScale, minComfortableW / natW, 3);
  return {
    width: Math.max(1, Math.round(natW * scale)),
    height: Math.max(1, Math.round(natH * scale)),
  };
}

export interface ImageLightboxModalProps {
  title: string;
  src: string;
  alt: string;
  onClose: () => void;
  onError?: () => void;
}

export default function ImageLightboxModal({
  title,
  src,
  alt,
  onClose,
  onError,
}: ImageLightboxModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const suppressContextMenuRef = useRef(false);
  const contextMenuResetTimerRef = useRef<number | null>(null);
  const cleanupPanListenersRef = useRef<(() => void) | null>(null);
  const reducedMotion = useReducedMotion();
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [isPanning, setIsPanning] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  useModalFocus(dialogRef, true, onClose);

  const zoomIn = useCallback(() => setZoom((z) => clampZoom(z + ZOOM_STEP)), []);
  const zoomOut = useCallback(() => setZoom((z) => clampZoom(z - ZOOM_STEP)), []);
  const resetZoom = useCallback(() => setZoom(DEFAULT_ZOOM), []);
  const toggleDoubleClickZoom = useCallback(
    () => setZoom((z) => (z === DEFAULT_ZOOM ? DOUBLE_CLICK_ZOOM : DEFAULT_ZOOM)),
    [],
  );

  // Measure the stage so fit-to-frame adapts cleanly to viewport / resize.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0 || el.clientHeight > 0) {
        setStageSize({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Reset zoom/dimensions when the displayed image changes.
  useEffect(() => {
    setZoom(DEFAULT_ZOOM);
    setNaturalSize(null);
  }, [src]);

  // Keyboard shortcuts: +/= zoom in, - zoom out, 0 reset.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomIn();
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        zoomOut();
      } else if (event.key === '0') {
        event.preventDefault();
        resetZoom();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [zoomIn, zoomOut, resetZoom]);

  // Non-passive wheel listener so Ctrl/Cmd + wheel zooms without scrolling the page.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (event.deltaY < 0) {
        zoomIn();
      } else if (event.deltaY > 0) {
        zoomOut();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomIn, zoomOut]);

  const clearContextMenuResetTimer = useCallback(() => {
    if (contextMenuResetTimerRef.current !== null) {
      window.clearTimeout(contextMenuResetTimerRef.current);
      contextMenuResetTimerRef.current = null;
    }
  }, []);

  const stopActivePan = useCallback(() => {
    cleanupPanListenersRef.current?.();
    cleanupPanListenersRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      stopActivePan();
      clearContextMenuResetTimer();
    };
  }, [stopActivePan, clearContextMenuResetTimer]);

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    }
  };

  const handleScrimMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button === 0 && event.target === event.currentTarget) {
      onClose();
    }
  };

  const handleStageMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button === 0) {
      handleScrimMouseDown(event);
      return;
    }
    if (event.button !== 2) return;

    const stage = stageRef.current;
    if (!stage) return;
    if (stage.scrollWidth <= stage.clientWidth && stage.scrollHeight <= stage.clientHeight) {
      return;
    }

    stopActivePan();
    clearContextMenuResetTimer();
    suppressContextMenuRef.current = false;
    setIsPanning(false);

    const startX = event.clientX;
    const startY = event.clientY;
    const startScrollLeft = stage.scrollLeft;
    const startScrollTop = stage.scrollTop;
    let moved = false;

    const onMouseMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
        moved = true;
        setIsPanning(true);
      }
      if (moved) {
        stage.scrollLeft = startScrollLeft - dx;
        stage.scrollTop = startScrollTop - dy;
      }
    };

    const removeListeners = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    const onMouseUp = () => {
      removeListeners();
      cleanupPanListenersRef.current = null;
      setIsPanning(false);
      if (moved) {
        suppressContextMenuRef.current = true;
        clearContextMenuResetTimer();
        contextMenuResetTimerRef.current = window.setTimeout(() => {
          suppressContextMenuRef.current = false;
          contextMenuResetTimerRef.current = null;
        }, 0);
      }
    };

    cleanupPanListenersRef.current = removeListeners;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleStageContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressContextMenuRef.current) return;
    event.preventDefault();
    suppressContextMenuRef.current = false;
    clearContextMenuResetTimer();
  };

  const baseSize =
    naturalSize && stageSize.width > 0
      ? computeBaseSize(naturalSize.width, naturalSize.height, stageSize.width, stageSize.height)
      : null;

  const factor = zoom / 100;
  const imgStyle: CSSProperties = baseSize
    ? {
        width: `${Math.round(baseSize.width * factor)}px`,
        height: `${Math.round(baseSize.height * factor)}px`,
        maxWidth: 'none',
        maxHeight: 'none',
      }
    : zoom === DEFAULT_ZOOM
      ? {}
      : {
          width: `${zoom}%`,
          maxWidth: 'none',
        };

  return (
    <motion.div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="image-lightbox-backdrop"
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: reducedMotion ? 0 : 0.18, ease: MOTION_EASE }}
      onMouseDown={handleScrimMouseDown}
    >
      <header className="image-lightbox-header" onMouseDown={handleScrimMouseDown}>
        <h2 id={titleId} className="image-lightbox-title">
          {title}
        </h2>
        <div className="image-lightbox-header-actions">
          <button
            type="button"
            className="image-lightbox-btn image-lightbox-reset-btn"
            aria-label="Đưa ảnh về kích thước vừa khung"
            title="Vừa khung (0)"
            disabled={zoom === DEFAULT_ZOOM}
            onClick={resetZoom}
          >
            <RotateCcw size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>Vừa khung</span>
          </button>
          <button
            type="button"
            className="image-lightbox-btn image-lightbox-close-btn"
            aria-label="Đóng"
            title="Đóng (Esc)"
            onClick={onClose}
          >
            <X size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div
        ref={stageRef}
        className={isPanning ? 'image-lightbox-stage is-panning' : 'image-lightbox-stage'}
        onMouseDown={handleStageMouseDown}
        onContextMenu={handleStageContextMenu}
      >
        <motion.div
          className="image-lightbox-canvas"
          initial={reducedMotion ? false : { opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: reducedMotion ? 0 : 0.2, ease: MOTION_EASE }}
        >
          <img
            className="question-image-large"
            src={src}
            alt={alt}
            data-zoom={zoom}
            draggable={false}
            title={
              zoom === DEFAULT_ZOOM
                ? 'Nhấp đúp để phóng to 200%'
                : zoom > DEFAULT_ZOOM
                  ? 'Nhấp đúp để về vừa khung · Giữ chuột phải để kéo di chuyển'
                  : 'Nhấp đúp để về vừa khung'
            }
            style={imgStyle}
            onLoad={handleLoad}
            onError={onError}
            onDoubleClick={toggleDoubleClickZoom}
          />
        </motion.div>
      </div>

      <div className="image-lightbox-footer" onMouseDown={handleScrimMouseDown}>
        <div
          className="image-lightbox-pill"
          role="toolbar"
          aria-label="Điều khiển phóng to ảnh"
        >
          <button
            type="button"
            className="image-lightbox-pill-btn"
            aria-label="Thu nhỏ ảnh"
            title="Thu nhỏ (−)"
            disabled={zoom <= MIN_ZOOM}
            onClick={zoomOut}
          >
            <Minus size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <span className="image-lightbox-zoom-label" aria-live="polite">
            {zoom}%
          </span>
          <button
            type="button"
            className="image-lightbox-pill-btn"
            aria-label="Phóng to ảnh"
            title="Phóng to (+)"
            disabled={zoom >= MAX_ZOOM}
            onClick={zoomIn}
          >
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
    </motion.div>
  );
}
