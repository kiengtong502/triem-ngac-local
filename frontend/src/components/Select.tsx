import { Check, ChevronDown } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<SelectOption>;
  disabled?: boolean;
  required?: boolean;
  ariaLabel?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
}

interface MenuCoords {
  placement: 'bottom' | 'top';
  left: number;
  top?: number;
  bottom?: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
}

const MENU_GAP = 6;
const EDGE_PAD = 12;
const MAX_MENU_HEIGHT = 280;
const MAX_MENU_WIDTH = 360;
const MENU_EASE = [0.22, 1, 0.36, 1] as const;

function findEnabledIndex(
  options: ReadonlyArray<SelectOption>,
  start: number,
  direction: 1 | -1,
): number {
  const len = options.length;
  if (len === 0) return -1;
  for (let step = 0; step < len; step += 1) {
    const idx = (start + direction * step + len) % len;
    if (!options[idx]?.disabled) return idx;
  }
  return -1;
}

function findFirstEnabled(options: ReadonlyArray<SelectOption>): number {
  return options.findIndex((option) => !option.disabled);
}

function findLastEnabled(options: ReadonlyArray<SelectOption>): number {
  for (let idx = options.length - 1; idx >= 0; idx -= 1) {
    if (!options[idx]?.disabled) return idx;
  }
  return -1;
}

export default function Select({
  id,
  name,
  value,
  onChange,
  options,
  disabled = false,
  required,
  ariaLabel,
  'aria-label': ariaLabelAttr,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  placeholder,
  className,
  style,
}: SelectProps) {
  const generatedId = useId();
  const listboxId = `${generatedId}-listbox`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const shouldReduceMotion = useReducedMotion();

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const selectedIndex = useMemo(
    () => options.findIndex((option) => option.value === value),
    [options, value],
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const displayLabel = selectedOption ? selectedOption.label : (placeholder ?? '');
  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel;

  const optionId = useCallback(
    (index: number) => `${generatedId}-option-${index}`,
    [generatedId],
  );

  const getInitialActiveIndex = useCallback(() => {
    if (selectedIndex >= 0 && !options[selectedIndex]?.disabled) {
      return selectedIndex;
    }
    return findFirstEnabled(options);
  }, [options, selectedIndex]);

  const computeCoords = useCallback((): MenuCoords | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;

    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;

    const availableWidth = Math.max(120, viewportW - EDGE_PAD * 2);
    const maxWidth = Math.min(MAX_MENU_WIDTH, availableWidth);
    const minWidth = Math.min(rect.width, maxWidth);

    const measuredHeight = menuRef.current?.scrollHeight || Math.min(MAX_MENU_HEIGHT, options.length * 40 + 12);
    const measuredWidth = menuRef.current?.getBoundingClientRect().width || minWidth;

    const spaceBelow = viewportH - rect.bottom - EDGE_PAD - MENU_GAP;
    const spaceAbove = rect.top - EDGE_PAD - MENU_GAP;
    const neededHeight = Math.min(measuredHeight, MAX_MENU_HEIGHT);
    const openUpward = spaceBelow < neededHeight && spaceAbove > spaceBelow;

    const estWidth = Math.min(maxWidth, Math.max(minWidth, measuredWidth));
    let left = rect.left;
    if (left + estWidth > viewportW - EDGE_PAD) {
      left = Math.max(EDGE_PAD, viewportW - EDGE_PAD - estWidth);
    }
    if (left < EDGE_PAD) {
      left = EDGE_PAD;
    }

    if (openUpward) {
      return {
        placement: 'top',
        left,
        bottom: Math.max(EDGE_PAD, viewportH - rect.top + MENU_GAP),
        minWidth,
        maxWidth,
        maxHeight: Math.max(120, Math.min(MAX_MENU_HEIGHT, spaceAbove)),
      };
    }

    return {
      placement: 'bottom',
      left,
      top: Math.max(EDGE_PAD, rect.bottom + MENU_GAP),
      minWidth,
      maxWidth,
      maxHeight: Math.max(120, Math.min(MAX_MENU_HEIGHT, spaceBelow)),
    };
  }, [options.length]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  const openMenu = useCallback(
    (initialIdx?: number) => {
      if (disabled) return;
      const nextIdx = initialIdx !== undefined ? initialIdx : getInitialActiveIndex();
      setActiveIndex(nextIdx);
      setCoords(computeCoords());
      setOpen(true);
    },
    [computeCoords, disabled, getInitialActiveIndex],
  );

  const selectOption = useCallback(
    (option: SelectOption) => {
      if (option.disabled) return;
      closeMenu();
      triggerRef.current?.focus();
      if (option.value !== value) {
        onChange(option.value);
      }
    },
    [closeMenu, onChange, value],
  );

  useEffect(() => {
    if (disabled && open) {
      closeMenu();
    }
  }, [closeMenu, disabled, open]);

  useLayoutEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      setCoords(computeCoords());
    });
    return () => window.cancelAnimationFrame(raf);
  }, [computeCoords, open, options.length]);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      closeMenu();
    }

    function handleEscapeCapture(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      triggerRef.current?.focus();
    }

    function handleReposition(event?: Event) {
      if (event?.type === 'scroll' && event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return;
      }
      setCoords(computeCoords());
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscapeCapture, true);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscapeCapture, true);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [closeMenu, computeCoords, open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = document.getElementById(optionId(activeIndex));
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open, optionId]);

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;

    if (!open) {
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Enter' ||
        event.key === ' '
      ) {
        event.preventDefault();
        openMenu(getInitialActiveIndex());
      } else if (event.key === 'Home') {
        event.preventDefault();
        openMenu(findFirstEnabled(options));
      } else if (event.key === 'End') {
        event.preventDefault();
        openMenu(findLastEnabled(options));
      }
      return;
    }

    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        const start = activeIndex >= 0 ? activeIndex + 1 : 0;
        setActiveIndex(findEnabledIndex(options, start, 1));
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        const start = activeIndex >= 0 ? activeIndex - 1 : options.length - 1;
        setActiveIndex(findEnabledIndex(options, start, -1));
        break;
      }
      case 'Home': {
        event.preventDefault();
        setActiveIndex(findFirstEnabled(options));
        break;
      }
      case 'End': {
        event.preventDefault();
        setActiveIndex(findLastEnabled(options));
        break;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        const current = activeIndex >= 0 ? options[activeIndex] : undefined;
        if (current && !current.disabled) {
          selectOption(current);
        }
        break;
      }
      case 'Escape': {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        triggerRef.current?.focus();
        break;
      }
      case 'Tab': {
        closeMenu();
        break;
      }
      default:
        break;
    }
  }

  const triggerClasses = [
    'custom-select-trigger',
    open ? 'is-open' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const menuInitial = shouldReduceMotion
    ? { opacity: 1, y: 0 }
    : { opacity: 0, y: coords?.placement === 'top' ? 6 : -6 };

  const menuExit = shouldReduceMotion
    ? { opacity: 0, y: 0, transition: { duration: 0.01 } }
    : { opacity: 0, y: coords?.placement === 'top' ? 4 : -4, transition: { duration: 0.12, ease: MENU_EASE } };

  const portal =
    typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            {open && coords && (
              <motion.div
                ref={menuRef}
                id={listboxId}
                role="listbox"
                aria-label={resolvedAriaLabel}
                aria-labelledby={ariaLabelledBy}
                data-custom-select-portal=""
                data-placement={coords.placement}
                className="custom-select-menu"
                style={{
                  position: 'fixed',
                  left: coords.left,
                  top: coords.top,
                  bottom: coords.bottom,
                  minWidth: coords.minWidth,
                  maxWidth: coords.maxWidth,
                  maxHeight: coords.maxHeight,
                }}
                initial={menuInitial}
                animate={{ opacity: 1, y: 0 }}
                exit={menuExit}
                transition={
                  shouldReduceMotion
                    ? { duration: 0.01 }
                    : { duration: 0.15, ease: MENU_EASE }
                }
              >
                {options.map((option, index) => {
                  const isSelected = option.value === value;
                  const isActive = index === activeIndex;
                  const optionClasses = [
                    'custom-select-option',
                    isSelected ? 'is-selected' : '',
                    isActive ? 'is-active' : '',
                    option.disabled ? 'is-disabled' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  return (
                    <div
                      key={`${option.value}-${index}`}
                      id={optionId(index)}
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={option.disabled || undefined}
                      className={optionClasses}
                      onMouseDown={(event) => {
                        event.preventDefault();
                      }}
                      onMouseEnter={() => {
                        if (!option.disabled) setActiveIndex(index);
                      }}
                      onClick={() => {
                        if (!option.disabled) selectOption(option);
                      }}
                    >
                      <span className="custom-select-option-label">{option.label}</span>
                      {isSelected && (
                        <Check
                          size={15}
                          strokeWidth={1.75}
                          className="custom-select-check"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        name={name}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-label={resolvedAriaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-required={required || undefined}
        value={value}
        data-value={value}
        disabled={disabled}
        className={triggerClasses}
        style={style}
        onClick={() => {
          if (open) {
            closeMenu();
          } else {
            openMenu(getInitialActiveIndex());
          }
        }}
        onKeyDown={handleKeyDown}
      >
        <span
          className={`custom-select-value${!selectedOption && placeholder ? ' is-placeholder' : ''}`}
        >
          {displayLabel}
        </span>
        <ChevronDown
          size={16}
          strokeWidth={1.75}
          className={`custom-select-chevron${open ? ' open' : ''}`}
          aria-hidden="true"
        />
      </button>
      {portal}
    </>
  );
}
