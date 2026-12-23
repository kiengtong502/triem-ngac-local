import { ChevronRight } from 'lucide-react';
import { motion } from 'motion/react';
import { useId, useState, type ReactNode } from 'react';

const MOTION_EASE = [0.2, 0.8, 0.2, 1] as const;

interface AccordionSectionProps {
  title: string;
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  className?: string;
  contentClassName?: string;
}

export default function AccordionSection({
  title,
  children,
  open,
  defaultOpen = false,
  onToggle,
  className,
  contentClassName,
}: AccordionSectionProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;
  const buttonId = useId();
  const panelId = useId();

  function handleToggle() {
    const next = !isOpen;
    if (!isControlled) {
      setInternalOpen(next);
    }
    onToggle?.(next);
  }

  return (
    <div className={className ? `accordion-section ${className}` : 'accordion-section'}>
      <button
        type="button"
        id={buttonId}
        className="accordion-trigger"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={handleToggle}
      >
        <span>{title}</span>
        <motion.span
          className="accordion-chevron"
          aria-hidden="true"
          animate={{ rotate: isOpen ? 90 : 0 }}
          transition={{ duration: 0.18, ease: MOTION_EASE }}
        >
          <ChevronRight size={16} strokeWidth={1.75} />
        </motion.span>
      </button>
      <div
        id={panelId}
        className={`accordion-panel${isOpen ? ' open' : ''}`}
        role="region"
        aria-labelledby={buttonId}
        inert={!isOpen}
      >
        <div>
          <div className={contentClassName ? `accordion-body ${contentClassName}` : 'accordion-body'}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
