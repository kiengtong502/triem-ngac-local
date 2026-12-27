import {
  AlertTriangle,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  FileUp,
  LayoutGrid,
  LibraryBig,
  List,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError } from '../../api/client';
import type { components } from '../../api/types';
import Modal from '../../components/Modal';
import { useHorizontalPaginationPill } from '../../lib/useHorizontalPaginationPill';
import { usePaginationAnchor } from '../../lib/usePaginationAnchor';

type BankDetail = components['schemas']['BankDetail'];
type BankSummary = components['schemas']['BankSummary'];
type CreateBank = components['schemas']['CreateBank'];

type SortKey = 'default' | 'created' | 'name';
type SortDir = 'asc' | 'desc';
type ViewMode = 'grid' | 'list';

function parseCreatedMs(value: string | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

interface BankListProps {
  onBanksLoaded?: (banks: BankSummary[]) => void;
}

const PAGE_SIZE = 6;
const SEG_EASE = [0.22, 1, 0.36, 1] as const;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function buildPageSlots(current: number, total: number): Array<number | '…'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  if (current <= 4) {
    return [1, 2, 3, 4, 5, '…', total];
  }
  if (current >= total - 3) {
    return [1, '…', total - 4, total - 3, total - 2, total - 1, total];
  }
  return [1, '…', current - 1, current, current + 1, '…', total];
}

export default function BankList({ onBanksLoaded }: BankListProps) {
  const navigate = useNavigate();
  const reducedMotion = useReducedMotion();
  const segTransition = {
    duration: reducedMotion ? 0 : 0.22,
    ease: SEG_EASE,
  };

  const [banks, setBanks] = useState<BankSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [comboIndex, setComboIndex] = useState(-1);
  const [sortKey, setSortKey] = useState<SortKey>('default');
  const [createdDir, setCreatedDir] = useState<SortDir>('desc');
  const [nameDir, setNameDir] = useState<SortDir>('asc');
  const [view, setView] = useState<ViewMode>('grid');
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [deletingBank, setDeletingBank] = useState<BankSummary | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const [rowMenu, setRowMenu] = useState<{
    bank: BankSummary;
    trigger: HTMLButtonElement;
  } | null>(null);

  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const suggestionHighlightRef = useRef<HTMLSpanElement>(null);
  const collectionRef = useRef<HTMLDivElement>(null);
  const paginationNavRef = useRef<HTMLElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverHighlightRef = useRef<HTMLSpanElement>(null);

  const cardRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const orderRanksRef = useRef<Map<string, number>>(new Map());
  const pendingMotionRef = useRef<'sort' | 'view' | 'delete' | null>(null);
  const activeAnimationsRef = useRef<Animation[]>([]);

  const cancelCollectionAnimations = useCallback(() => {
    for (const animation of activeAnimationsRef.current) {
      animation.cancel();
    }
    activeAnimationsRef.current = [];
    const container = collectionRef.current;
    if (!container) return;
    container.querySelectorAll<HTMLElement>('.bank-item').forEach((node) => {
      node.classList.remove('sort-up', 'sort-down', 'sort-name');
    });
  }, []);

  const captureSnapshots = useCallback((motion: 'sort' | 'view' | 'delete') => {
    const container = collectionRef.current;
    if (!container) return;
    cancelCollectionAnimations();
    const map = new Map<string, DOMRect>();
    container.querySelectorAll<HTMLElement>('.bank-item[data-id]').forEach((node) => {
      const id = node.dataset.id;
      if (id) {
        map.set(id, node.getBoundingClientRect());
      }
    });
    cardRectsRef.current = map;
    pendingMotionRef.current = motion;
  }, [cancelCollectionAnimations]);

  const loadBanks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<BankSummary[]>('/api/v1/banks');
      setBanks(data);
      onBanksLoaded?.(data);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Không thể tải danh sách bộ câu hỏi.');
    } finally {
      setLoading(false);
    }
  }, [onBanksLoaded]);

  useEffect(() => {
    void loadBanks();
  }, [loadBanks]);

  const filteredBanks = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase('vi');
    const indexed = banks.map((bank, apiIndex) => ({ bank, apiIndex }));
    const matching = normalized
      ? indexed.filter(({ bank }) => bank.title.toLocaleLowerCase('vi').includes(normalized))
      : indexed;

    if (sortKey === 'default') {
      return matching.map((item) => item.bank);
    }
    if (sortKey === 'created') {
      return [...matching]
        .sort((a, b) => {
          const diff = parseCreatedMs(a.bank.created_at) - parseCreatedMs(b.bank.created_at);
          if (diff !== 0) {
            return createdDir === 'desc' ? -diff : diff;
          }
          return a.bank.id.localeCompare(b.bank.id);
        })
        .map((item) => item.bank);
    }
    return [...matching]
      .sort((a, b) => {
        const cmp = a.bank.title.localeCompare(b.bank.title, 'vi');
        if (cmp !== 0) {
          return nameDir === 'asc' ? cmp : -cmp;
        }
        return a.bank.id.localeCompare(b.bank.id);
      })
      .map((item) => item.bank);
  }, [banks, query, sortKey, createdDir, nameDir]);

  const totalPages = Math.max(1, Math.ceil(filteredBanks.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);

  const { captureAnchor: capturePageAnchor } = usePaginationAnchor({
    navRef: paginationNavRef,
    dataKey: currentPage,
    resetKey: `${query}:${sortKey}:${createdDir}:${nameDir}:${view}`,
  });

  useHorizontalPaginationPill(paginationNavRef, currentPage, Boolean(reducedMotion));

  useEffect(() => {
    if (page !== currentPage) {
      setPage(currentPage);
    }
  }, [page, currentPage]);

  const pagedBanks = useMemo(
    () => filteredBanks.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredBanks, currentPage],
  );

  const suggestions = useMemo(() => {
    if (!query.trim()) return [];
    return filteredBanks.slice(0, 8);
  }, [filteredBanks, query]);

  // FLIP animation (#317 sort, #308 view, #470 delete reflow)
  useLayoutEffect(() => {
    const motion = pendingMotionRef.current;
    pendingMotionRef.current = null;
    const container = collectionRef.current;
    const newRanks = new Map(filteredBanks.map((bank, idx) => [bank.id, idx]));

    if (!motion || !container || prefersReducedMotion()) {
      orderRanksRef.current = newRanks;
      return;
    }

    const prevRanks = orderRanksRef.current;
    const beforeRects = cardRectsRef.current;
    orderRanksRef.current = newRanks;

    const nodes = Array.from(container.querySelectorAll<HTMLElement>('.bank-item[data-id]'));
    for (const node of nodes) {
      const id = node.dataset.id;
      if (!id || typeof node.animate !== 'function') continue;

      const oldRect = beforeRects.get(id);
      const newRect = node.getBoundingClientRect();
      const rankDelta = (prevRanks.get(id) ?? newRanks.get(id) ?? 0) - (newRanks.get(id) ?? 0);
      const dx = oldRect ? oldRect.left - newRect.left : 0;
      const dy = oldRect ? oldRect.top - newRect.top : Math.sign(rankDelta) * 10;

      const isSort = motion === 'sort';
      const up = isSort && (dy > 1 || (Math.abs(dy) < 1 && dx > 1));
      const down = isSort && (dy < -1 || (Math.abs(dy) < 1 && dx < -1));

      node.classList.toggle('sort-up', up);
      node.classList.toggle('sort-down', down);
      node.classList.toggle('sort-name', isSort && sortKey === 'name');

      if (Math.abs(dx) + Math.abs(dy) > 1 || motion === 'view') {
        const anim = node.animate(
          [
            {
              transform: `translate(${dx}px, ${dy}px)`,
              opacity: !oldRect ? 0.7 : down ? 0.9 : 1,
            },
            { transform: 'translate(0px, 0px)', opacity: 1 },
          ],
          {
            duration: isSort ? 320 : 260,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
        );
        activeAnimationsRef.current.push(anim);
        anim.finished
          .then(() => {
            anim.cancel();
            node.classList.remove('sort-up', 'sort-down', 'sort-name');
            activeAnimationsRef.current = activeAnimationsRef.current.filter((a) => a !== anim);
          })
          .catch(() => {
            node.classList.remove('sort-up', 'sort-down', 'sort-name');
          });
      } else {
        node.classList.remove('sort-up', 'sort-down', 'sort-name');
      }
    }
  }, [filteredBanks, pagedBanks, sortKey, createdDir, nameDir, view]);

  // Ctrl+K shortcut to focus search
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      const target = event.target as HTMLElement | null;
      if (target && target.matches('input, textarea, select, [contenteditable]')) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // Outside click for search suggestions
  useEffect(() => {
    if (!suggestionsOpen) return;
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      if (!searchWrapRef.current?.contains(event.target as Node)) {
        setSuggestionsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [suggestionsOpen]);

  const moveHighlight = useCallback(
    (container: HTMLElement | null, highlight: HTMLSpanElement | null, item: HTMLElement | null) => {
      if (!container || !highlight) return;
      if (!item) {
        highlight.style.opacity = '0';
        return;
      }
      highlight.style.opacity = '1';
      highlight.style.height = `${item.offsetHeight}px`;
      highlight.style.transform = `translateY(${item.offsetTop - container.clientTop}px)`;
    },
    [],
  );

  // Sync suggestion highlight when comboIndex changes
  useLayoutEffect(() => {
    if (!suggestionsOpen) return;
    const listEl = searchWrapRef.current?.querySelector<HTMLElement>('#bank-suggestions') ?? null;
    const activeEl = listEl?.querySelector<HTMLElement>('[aria-selected="true"]') ?? null;
    moveHighlight(listEl, suggestionHighlightRef.current, activeEl);
  }, [comboIndex, suggestionsOpen, suggestions, moveHighlight]);

  // Row popover positioning & outside listeners
  const closeRowMenu = useCallback((restoreFocus = true) => {
    setRowMenu((current) => {
      if (current && restoreFocus && current.trigger.isConnected) {
        requestAnimationFrame(() => current.trigger.focus({ preventScroll: true }));
      }
      return null;
    });
  }, []);

  useLayoutEffect(() => {
    const pop = popoverRef.current;
    if (!rowMenu || !pop) return;

    const r = rowMenu.trigger.getBoundingClientRect();
    const h = pop.offsetHeight || 160;
    const w = pop.offsetWidth || 240;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    let left = r.right - w;
    let top = r.bottom + 8;
    let origin = '100% 0';
    if (top + h > vh - 12) {
      top = r.top - h - 8;
      origin = '100% 100%';
    }
    left = Math.max(12, Math.min(left, Math.max(12, vw - w - 12)));
    top = Math.max(12, Math.min(top, Math.max(12, vh - h - 12)));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.transformOrigin = origin;

    const items = Array.from(pop.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    items.forEach((node, idx) => {
      node.tabIndex = idx === 0 ? 0 : -1;
    });
    if (items[0]) {
      items[0].focus();
      moveHighlight(pop, popoverHighlightRef.current, items[0]);
    }
  }, [rowMenu, moveHighlight]);

  useEffect(() => {
    if (!rowMenu) return;
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || rowMenu.trigger.contains(target)) return;
      closeRowMenu(false);
    };
    const onScroll = () => closeRowMenu(false);
    const onResize = () => closeRowMenu(false);
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onResize);
    };
  }, [rowMenu, closeRowMenu]);

  function onRowPopoverKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const pop = popoverRef.current;
    if (!pop) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeRowMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeRowMenu(false);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(pop.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    if (!items.length) return;
    event.preventDefault();
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((node, idx) => {
      node.tabIndex = idx === nextIndex ? 0 : -1;
    });
    items[nextIndex].focus();
    moveHighlight(pop, popoverHighlightRef.current, items[nextIndex]);
  }

  function handleSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && suggestions.length > 0) {
      event.preventDefault();
      setSuggestionsOpen(true);
      setComboIndex((prev) => (prev + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length);
      return;
    }
    if (event.key === 'Enter' && suggestionsOpen && comboIndex >= 0 && suggestions[comboIndex]) {
      event.preventDefault();
      const target = suggestions[comboIndex];
      setSuggestionsOpen(false);
      navigate(`/banks/${target.id}`);
      return;
    }
    if (event.key === 'Escape') {
      setSuggestionsOpen(false);
      setComboIndex(-1);
    }
  }

  function handleSortChange(nextKey: SortKey) {
    if (nextKey === 'default') {
      if (sortKey === 'default') return;
      captureSnapshots('sort');
      setSortKey('default');
      setPage(1);
      return;
    }
    captureSnapshots('sort');
    if (nextKey === 'created') {
      if (sortKey === 'created') {
        setCreatedDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
      } else {
        setSortKey('created');
        setCreatedDir('desc');
      }
    } else {
      if (sortKey === 'name') {
        setNameDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      } else {
        setSortKey('name');
        setNameDir('asc');
      }
    }
    setPage(1);
  }

  function handleViewChange(nextView: ViewMode) {
    if (nextView === view) return;
    captureSnapshots('view');
    setView(nextView);
  }

  async function handleCreateBank(event: FormEvent) {
    event.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) {
      setCreateError('Vui lòng nhập tên bộ câu hỏi mới.');
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const payload: CreateBank = { title: trimmed };
      const created = await api<BankDetail>('/api/v1/banks', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const summary: BankSummary = {
        id: created.id,
        title: created.title,
        revision: created.revision,
        question_count: created.question_count,
        issue_count: created.issue_count,
        created_at: created.created_at,
      };
      const next = [summary, ...banks];
      setBanks(next);
      onBanksLoaded?.(next);
      setNewTitle('');
      setCreateOpen(false);
      setPage(1);
    } catch (err: unknown) {
      setCreateError(err instanceof ApiError ? err.message : 'Không thể tạo bộ câu hỏi mới.');
    } finally {
      setCreating(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingBank || deletingId !== null) return;
    const targetBank = deletingBank;
    setDeletingId(targetBank.id);
    setDeleteError(null);
    try {
      await api<void>(`/api/v1/banks/${targetBank.id}`, { method: 'DELETE' });
      setDeletingBank(null);
      setDeletingId(null);

      const container = collectionRef.current;
      const rowEl = container?.querySelector<HTMLElement>(`.bank-item[data-id="${targetBank.id}"]`);

      const commitRemoval = () => {
        captureSnapshots('delete');
        const remaining = banks.filter((b) => b.id !== targetBank.id);
        setBanks(remaining);
        onBanksLoaded?.(remaining);
        setRemovingId(null);
      };

      if (rowEl && !prefersReducedMotion() && typeof rowEl.animate === 'function') {
        setRemovingId(targetBank.id);
        const anim = rowEl.animate(
          [
            { opacity: 1, transform: 'translateX(0) scale(1)' },
            { opacity: 0, transform: 'translateX(-46px) scale(0.96)' },
          ],
          { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
        );
        anim.finished
          .then(() => {
            commitRemoval();
          })
          .catch(() => {
            commitRemoval();
          });
      } else {
        commitRemoval();
      }
    } catch (err: unknown) {
      setDeleteError(err instanceof ApiError ? err.message : 'Không thể xóa bộ câu hỏi. Vui lòng thử lại.');
      setDeletingId(null);
    }
  }

  function toggleRowMenu(bank: BankSummary, event: ReactMouseEvent<HTMLButtonElement>) {
    const trigger = event.currentTarget;
    setRowMenu((current) => (current?.bank.id === bank.id ? null : { bank, trigger }));
  }

  const pageSlots = useMemo(() => buildPageSlots(currentPage, totalPages), [currentPage, totalPages]);

  return (
    <section aria-label="Danh sách bộ câu hỏi">
      <div className="page-head">
        <div>
          <h1>Kho câu hỏi</h1>
        </div>
        <div className="actions">
          <Link to="/import" className="btn btn-primary">
            Nhập tài liệu
          </Link>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setCreateError(null);
              setCreateOpen(true);
            }}
          >
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Tạo bộ trống
          </button>
        </div>
      </div>

      <div className="collection-toolbar">
        <div ref={searchWrapRef} className="bank-search u429">
          <div className="search-box">
            <Search size={18} strokeWidth={1.75} aria-hidden="true" />
            <input
              ref={searchInputRef}
              id="bank-query"
              role="combobox"
              aria-expanded={suggestionsOpen && Boolean(query.trim())}
              aria-controls="bank-suggestions"
              aria-autocomplete="list"
              aria-activedescendant={
                suggestionsOpen && comboIndex >= 0 && suggestions[comboIndex]
                  ? `suggestion-${suggestions[comboIndex].id}`
                  : undefined
              }
              autoComplete="off"
              aria-label="Tìm tên bộ câu hỏi"
              placeholder="Tìm tên bộ câu hỏi…"
              value={query}
              onFocus={() => {
                if (query.trim()) setSuggestionsOpen(true);
              }}
              onChange={(e) => {
                const nextQuery = e.target.value;
                setQuery(nextQuery);
                setPage(1);
                setComboIndex(-1);
                setSuggestionsOpen(Boolean(nextQuery.trim()));
              }}
              onKeyDown={handleSearchKeyDown}
            />
            {query && (
              <button
                type="button"
                className="search-clear"
                aria-label="Xóa tìm kiếm"
                onClick={() => {
                  setQuery('');
                  setPage(1);
                  setComboIndex(-1);
                  setSuggestionsOpen(false);
                  searchInputRef.current?.focus();
                }}
              >
                <X size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
            <kbd>Ctrl K</kbd>
          </div>

          {suggestionsOpen && query.trim() && (
            <div
              id="bank-suggestions"
              className="search-results"
              role="listbox"
              aria-label="Bộ câu hỏi phù hợp"
            >
              <span ref={suggestionHighlightRef} className="moving-highlight" aria-hidden="true" />
              {suggestions.length > 0 ? (
                suggestions.map((bank, idx) => {
                  const lowerQuery = query.trim().toLocaleLowerCase('vi');
                  const start = bank.title.toLocaleLowerCase('vi').indexOf(lowerQuery);
                  const end = start >= 0 ? start + query.trim().length : 0;
                  return (
                    <div
                      key={bank.id}
                      id={`suggestion-${bank.id}`}
                      role="option"
                      className="search-option"
                      aria-selected={idx === comboIndex}
                      onPointerEnter={() => setComboIndex(idx)}
                      onClick={() => {
                        setSuggestionsOpen(false);
                        navigate(`/banks/${bank.id}`);
                      }}
                    >
                      <LibraryBig size={16} strokeWidth={1.75} aria-hidden="true" />
                      <span>
                        {start >= 0 ? (
                          <>
                            {bank.title.slice(0, start)}
                            <mark>{bank.title.slice(start, end)}</mark>
                            {bank.title.slice(end)}
                          </>
                        ) : (
                          bank.title
                        )}
                      </span>
                      <kbd>↵</kbd>
                    </div>
                  );
                })
              ) : (
                <p className="muted" style={{ padding: 10, margin: 0 }}>
                  Không có tên bộ phù hợp.
                </p>
              )}
            </div>
          )}
        </div>

        <LayoutGroup id="bank-sort">
          <div className="segment u317" role="group" aria-label="Sắp xếp bộ câu hỏi">
            <button
              type="button"
              className="u317-s seg-btn"
              data-sort-dir="asc"
              aria-pressed={sortKey === 'default'}
              onClick={() => handleSortChange('default')}
            >
              {sortKey === 'default' && (
                <motion.span
                  layoutId="bank-sort-indicator"
                  className="seg-indicator"
                  transition={segTransition}
                  aria-hidden="true"
                />
              )}
              <span className="seg-label">
                <span>Mặc định</span>
              </span>
            </button>
            <button
              type="button"
              className="u317-s seg-btn"
              data-sort-dir={createdDir}
              aria-pressed={sortKey === 'created'}
              onClick={() => handleSortChange('created')}
            >
              {sortKey === 'created' && (
                <motion.span
                  layoutId="bank-sort-indicator"
                  className="seg-indicator"
                  transition={segTransition}
                  aria-hidden="true"
                />
              )}
              <span className="seg-label">
                <span>{createdDir === 'desc' ? 'Mới nhất' : 'Cũ nhất'}</span>
                <ArrowUp size={10} strokeWidth={2} className="sort-arrow" aria-hidden="true" />
              </span>
            </button>
            <button
              type="button"
              className="u317-s seg-btn"
              data-sort-dir={nameDir}
              aria-pressed={sortKey === 'name'}
              onClick={() => handleSortChange('name')}
            >
              {sortKey === 'name' && (
                <motion.span
                  layoutId="bank-sort-indicator"
                  className="seg-indicator"
                  transition={segTransition}
                  aria-hidden="true"
                />
              )}
              <span className="seg-label">
                <span>{nameDir === 'asc' ? 'Tên A–Z' : 'Tên Z–A'}</span>
                <ArrowUp size={10} strokeWidth={2} className="sort-arrow" aria-hidden="true" />
              </span>
            </button>
          </div>
        </LayoutGroup>

        <LayoutGroup id="bank-view">
          <div className="segment u308" role="group" aria-label="Cách xem bộ câu hỏi">
            <button
              type="button"
              className="seg-btn"
              aria-pressed={view === 'grid'}
              aria-label="Xem lưới"
              onClick={() => handleViewChange('grid')}
            >
              {view === 'grid' && (
                <motion.span
                  layoutId="bank-view-indicator"
                  className="seg-indicator"
                  transition={segTransition}
                  aria-hidden="true"
                />
              )}
              <span className="seg-label">
                <LayoutGrid size={17} strokeWidth={1.75} aria-hidden="true" />
              </span>
            </button>
            <button
              type="button"
              className="seg-btn"
              aria-pressed={view === 'list'}
              aria-label="Xem danh sách"
              onClick={() => handleViewChange('list')}
            >
              {view === 'list' && (
                <motion.span
                  layoutId="bank-view-indicator"
                  className="seg-indicator"
                  transition={segTransition}
                  aria-hidden="true"
                />
              )}
              <span className="seg-label">
                <List size={17} strokeWidth={1.75} aria-hidden="true" />
              </span>
            </button>
          </div>
        </LayoutGroup>
      </div>

      <div className="list-caption">
        <span id="bank-count" className="tabular">
          {filteredBanks.length > 0
            ? `${filteredBanks.length} bộ · Trang ${currentPage}/${totalPages}`
            : query.trim()
              ? 'Không có kết quả phù hợp'
              : 'Chưa có bộ câu hỏi'}
        </span>
      </div>

      {loading && (
        <div className="surface" role="status" aria-label="Đang tải danh sách bộ câu hỏi">
          <div className="loading-line" />
          <div className="loading-line" />
          <p className="muted" style={{ margin: 0 }}>
            Đang tải danh sách bộ câu hỏi…
          </p>
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="surface empty">
          <h2>Chưa tải được bộ câu hỏi</h2>
          <p className="muted">{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => void loadBanks()}>
            Thử tải lại
          </button>
        </div>
      )}

      {!loading && !error && filteredBanks.length === 0 && (
        <div className="surface empty">
          <LibraryBig size={36} strokeWidth={1.75} aria-hidden="true" />
          <h2>{query.trim() ? 'Không tìm thấy bộ câu hỏi này' : 'Chưa có bộ câu hỏi nào'}</h2>
          <p className="muted">
            {query.trim()
              ? 'Thử từ khóa khác hoặc xóa tìm kiếm.'
              : 'Nhập tài liệu có sẵn hoặc tạo bộ trống để thêm câu hỏi.'}
          </p>
          <div className="actions" style={{ justifyContent: 'center' }}>
            {query.trim() ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setQuery('');
                  setPage(1);
                  setSuggestionsOpen(false);
                  searchInputRef.current?.focus();
                }}
              >
                Xóa tìm kiếm
              </button>
            ) : (
              <>
                <Link to="/import" className="btn btn-primary">
                  Nhập tài liệu
                </Link>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setCreateError(null);
                    setCreateOpen(true);
                  }}
                >
                  Tạo bộ trống
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {!loading && !error && filteredBanks.length > 0 && (
        <div className="bank-collection-anchor">
          <motion.div
            key={currentPage}
            ref={collectionRef}
            id="bank-collection"
            className="bank-collection"
            data-view={view}
            initial={reducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={
              reducedMotion ? { duration: 0 } : { duration: 0.22, ease: SEG_EASE }
            }
          >
            {pagedBanks.map((bank) => (
            <article
              key={bank.id}
              className={`bank-item${bank.issue_count > 0 ? ' has-issues' : ''}${removingId === bank.id ? ' removing' : ''}`}
              data-id={bank.id}
            >
              <div className="bank-title-line">
                <span className="bank-symbol" aria-hidden="true">
                  <LibraryBig size={20} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <Link to={`/banks/${bank.id}`} className="bank-name">
                  {bank.title}
                </Link>
              </div>

              <div className="bank-meta">
                <span className="meta tabular">
                  <span className="bank-meta-count">{bank.question_count} câu hỏi</span> · phiên bản {bank.revision}
                </span>
                {bank.issue_count > 0 && (
                  <span
                    className="badge badge-warn tabular bank-issue-badge"
                    title={`${bank.issue_count} cần kiểm tra`}
                    aria-label={`${bank.issue_count} cần kiểm tra`}
                  >
                    <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                    <span>
                      {bank.issue_count}
                      <span className="bank-issue-label"> cần kiểm tra</span>
                    </span>
                  </span>
                )}
              </div>

              <div className="actions">
                <Link to={`/banks/${bank.id}`} className="btn btn-primary">
                  Mở bộ
                </Link>
                <Link to={`/banks/${bank.id}/exams`} className="btn" data-action="exam">
                  Đề thi
                </Link>
                <button
                  type="button"
                  className="delete-bank"
                  disabled={deletingId !== null}
                  aria-label={`Xóa bộ câu hỏi ${bank.title}`}
                  title={`Xóa bộ câu hỏi ${bank.title}`}
                  onClick={() => {
                    setDeleteError(null);
                    setDeletingBank(bank);
                  }}
                >
                  <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Thao tác bộ ${bank.title}`}
                  aria-haspopup="menu"
                  aria-expanded={rowMenu?.bank.id === bank.id}
                  onClick={(event) => toggleRowMenu(bank, event)}
                >
                  <MoreHorizontal size={17} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </article>
          ))}
          </motion.div>
        </div>
      )}

      {!loading && !error && totalPages > 1 && (
        <nav
          ref={paginationNavRef}
          id="pagination"
          className="pagination u449"
          data-long={String(totalPages > 7)}
          aria-label="Phân trang bộ câu hỏi"
        >
          <button
            type="button"
            disabled={currentPage === 1}
            aria-label="Trang trước"
            onClick={() => {
              if (currentPage > 1) {
                capturePageAnchor();
                setPage(currentPage - 1);
              }
            }}
          >
            <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {pageSlots.map((slot, idx) =>
            slot === '…' ? (
              <span key={`dots-${idx}`} className="dots" aria-hidden="true">
                …
              </span>
            ) : (
              <button
                key={slot}
                type="button"
                aria-current={slot === currentPage ? 'page' : undefined}
                aria-label={`Trang ${slot}`}
                onClick={() => {
                  if (slot !== currentPage) {
                    capturePageAnchor();
                    setPage(slot);
                  }
                }}
              >
                {slot === currentPage && (
                  <span className="pagination-active-bg" aria-hidden="true" />
                )}
                <span className="pagination-label">{slot}</span>
              </button>
            ),
          )}
          <button
            type="button"
            disabled={currentPage === totalPages}
            aria-label="Trang sau"
            onClick={() => {
              if (currentPage < totalPages) {
                capturePageAnchor();
                setPage(currentPage + 1);
              }
            }}
          >
            <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </nav>
      )}

      {rowMenu && (
        <div
          ref={popoverRef}
          id="popover"
          className="u413"
          role="menu"
          aria-label={`Thao tác bộ ${rowMenu.bank.title}`}
          onKeyDown={onRowPopoverKeyDown}
        >
          <span ref={popoverHighlightRef} className="moving-highlight" aria-hidden="true" />
          <Link
            className="menu-item"
            role="menuitem"
            to={`/banks/${rowMenu.bank.id}`}
            onClick={() => closeRowMenu(false)}
            onFocus={(e) => moveHighlight(popoverRef.current, popoverHighlightRef.current, e.currentTarget)}
            onPointerEnter={(e) => moveHighlight(popoverRef.current, popoverHighlightRef.current, e.currentTarget)}
          >
            <LibraryBig size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Mở bộ câu hỏi</span>
          </Link>
          <Link
            className="menu-item"
            role="menuitem"
            to={`/banks/${rowMenu.bank.id}/exams`}
            onClick={() => closeRowMenu(false)}
            onFocus={(e) => moveHighlight(popoverRef.current, popoverHighlightRef.current, e.currentTarget)}
            onPointerEnter={(e) => moveHighlight(popoverRef.current, popoverHighlightRef.current, e.currentTarget)}
          >
            <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Đề thi của bộ</span>
          </Link>
          <Link
            className="menu-item"
            role="menuitem"
            to={`/banks/${rowMenu.bank.id}?tab=import`}
            onClick={() => closeRowMenu(false)}
            onFocus={(e) => moveHighlight(popoverRef.current, popoverHighlightRef.current, e.currentTarget)}
            onPointerEnter={(e) => moveHighlight(popoverRef.current, popoverHighlightRef.current, e.currentTarget)}
          >
            <FileUp size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Nhập thêm vào bộ</span>
          </Link>
        </div>
      )}

      {createOpen && (
        <Modal
          title="Tạo bộ câu hỏi trống"
          onClose={() => {
            if (!creating) setCreateOpen(false);
          }}
        >
          <form className="stack" onSubmit={handleCreateBank}>
            <div className="field">
              <label htmlFor="new-bank-title">Tên bộ câu hỏi</label>
              <input
                id="new-bank-title"
                className="input"
                value={newTitle}
                maxLength={200}
                required
                disabled={creating}
                placeholder="Ví dụ: Giải tích 1"
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <span className="field-hint">
                Sau khi tạo, bạn có thể thêm câu thủ công hoặc nhập tài liệu vào bộ.
              </span>
            </div>

            {createError && (
              <div role="alert" className="alert">
                <span>{createError}</span>
              </div>
            )}

            <div className="actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
              >
                Hủy
              </button>
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? 'Đang tạo...' : 'Tạo bộ câu hỏi'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deletingBank && (
        <Modal
          title="Xóa bộ câu hỏi?"
          onClose={() => {
            if (deletingId === null) setDeletingBank(null);
          }}
        >
          <div className="stack">
            <p style={{ margin: 0 }}>
              <strong>{deletingBank.title}</strong>
            </p>
            <p className="muted" style={{ margin: 0 }}>
              Xóa bộ sẽ xóa toàn bộ câu hỏi và tệp nguồn bên trong, không thể hoàn tác.
            </p>
            {deleteError && (
              <div role="alert" className="alert">
                <span>{deleteError}</span>
              </div>
            )}
            <div className="actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                disabled={deletingId !== null}
                onClick={() => setDeletingBank(null)}
              >
                Hủy
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={deletingId !== null}
                onClick={() => void handleConfirmDelete()}
              >
                {deletingId === deletingBank.id ? 'Đang xóa...' : 'Xác nhận xóa'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
