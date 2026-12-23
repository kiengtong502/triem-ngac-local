import { X } from 'lucide-react';
import { motion } from 'motion/react';
import { useId, useRef, type ReactNode } from 'react';
import useModalFocus from './useModalFocus';

const MOTION_EASE = [0.2, 0.8, 0.2, 1] as const;

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** `drawer` trượt từ mép phải; mặc định là hộp thoại giữa màn hình. */
  variant?: 'dialog' | 'drawer';
  className?: string;
  footer?: ReactNode;
}

export default function Modal({
  title,
  onClose,
  children,
  variant = 'dialog',
  className,
  footer,
}: ModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef, true, onClose);

  return (
    <motion.div
      className={`modal-backdrop modal-${variant}${className ? ` ${className}-backdrop` : ''}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.16, ease: MOTION_EASE }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <motion.div
        ref={panelRef}
        tabIndex={-1}
        className={`modal-panel${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        initial={variant === 'drawer' ? { opacity: 0.85, x: 32 } : { opacity: 0, y: 8, scale: 0.98 }}
        animate={variant === 'drawer' ? { opacity: 1, x: 0 } : { opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: variant === 'drawer' ? 0.24 : 0.2, ease: MOTION_EASE }}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="btn btn-icon btn-sm" aria-label="Đóng" onClick={onClose}>
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <div className="modal-body stack">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </motion.div>
    </motion.div>
  );
}
