import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import App, { resetHealthGateForTests } from '../App';
import {
  RAIL_STORAGE_KEY,
  resolveRouteMotionKey,
  setBankBreadcrumbTitle,
  setExamBreadcrumb,
} from '../components/AppShell';

beforeEach(() => {
  localStorage.clear();
  resetHealthGateForTests();
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });
});

afterEach(() => {
  setBankBreadcrumbTitle('', null);
  setExamBreadcrumb('', null);
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  resetHealthGateForTests();
});

function setup(path = '/', options?: { authMode?: 'local' | 'multi_user' }) {
  const isLocal = (options?.authMode ?? 'local') === 'local';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/me')) {
        return new Response(
          JSON.stringify(
            isLocal
              ? { id: 'local-u', email: 'local@triemngac.local', display_name: 'Cục bộ' }
              : { id: 'u', email: 'an@example.test', display_name: 'An' },
          ),
        );
      }
      if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
      if (url.endsWith('/system/storage')) {
        return new Response(
          JSON.stringify({
            auth_mode: isLocal ? 'local' : 'multi_user',
            database_dialect: 'sqlite',
            database_file_name: 'triem_ngac.db',
            database_size_bytes: 131072,
            banks_count: 3,
            questions_count: 42,
            exams_count: 5,
            attempts_count: 9,
            status: 'ok',
          }),
        );
      }
      if (url.endsWith('/system/backup')) {
        return new Response('SQLite format 3', {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename="triem-ngac-backup-2026-12-23.db"',
          },
        });
      }
      return new Response('[]');
    }),
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

it('renders Expanding Side Rail #040, Bottom Bar #041 and Transparent Context Header in app mode', async () => {
  setup('/banks');
  await screen.findByRole('heading', { name: 'Kho câu hỏi' }).catch(() => screen.findByRole('heading', { name: 'Bộ câu hỏi' }));

  expect(document.querySelector('.site-header')).toBeNull();
  expect(document.querySelector('.sidebar')).toBeNull();

  const rail = document.querySelector('aside.rail') as HTMLElement;
  expect(rail).toBeInTheDocument();
  expect(rail.querySelector('.rail-brand svg.brand-mark')).toBeInTheDocument();
  expect(rail.querySelector('.rail-brand')).toHaveTextContent('TRIẾM NGẶC');
  expect(rail.querySelector('.rail-brand small')).toBeNull();
  expect(document.querySelector('main.page .page-enter')).toBeInTheDocument();
  const railNav = within(rail).getByRole('navigation', { name: 'Không gian quản lý' });
  expect(within(railNav).getAllByRole('link').map((el) => el.getAttribute('href'))).toEqual([
    '/',
    '/banks',
    '/import',
    '/my-attempts',
  ]);
  expect(within(railNav).getByRole('button', { name: 'Tạo đề' })).toBeInTheDocument();
  expect(within(railNav).getByRole('link', { name: 'Kho câu hỏi' })).toHaveAttribute('aria-current', 'page');
  for (const svg of railNav.querySelectorAll('svg')) {
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  }

  const bottomNav = document.querySelector('nav.bottom-nav') as HTMLElement;
  expect(bottomNav).toBeInTheDocument();
  expect(bottomNav.querySelector('.bottom-bubble')).toBeInTheDocument();
  expect(within(bottomNav).getAllByRole('link').map((el) => el.getAttribute('href'))).toEqual([
    '/',
    '/banks',
    '/my-attempts',
  ]);
  expect(within(bottomNav).getByRole('button', { name: 'Tạo đề' })).toBeInTheDocument();
  expect(within(bottomNav).getByRole('button', { name: 'Cài đặt' })).toBeInTheDocument();

  const railBottom = rail.querySelector('.rail-bottom') as HTMLElement;
  expect(within(railBottom).getByRole('button', { name: /Dữ liệu & Cài đặt/ })).toBeInTheDocument();
  expect(within(railBottom).getByText('SQLite · Cục bộ')).toBeInTheDocument();

  const header = document.getElementById('context-header') as HTMLElement;
  expect(header).toBeInTheDocument();
  const crumbs = within(header).getByRole('navigation', { name: 'Đường dẫn' });
  expect(within(crumbs).getByRole('link', { name: 'Trang chủ' })).toHaveAttribute('href', '/');
  expect(crumbs).toHaveTextContent('Kho câu hỏi');

  const tools = header.querySelector('.header-tools') as HTMLElement;
  const toolButtons = Array.from(tools.querySelectorAll('button'));
  expect(toolButtons).toHaveLength(1);
  expect(toolButtons[0]).toHaveAttribute('data-action', 'theme');
  expect(header.querySelector('.header-account')).toBeNull();
});

it('persists rail collapse state to triem-ngac-rail-collapsed in localStorage', async () => {
  localStorage.setItem(RAIL_STORAGE_KEY, 'collapsed');
  setup('/');
  await screen.findByRole('heading', { level: 1 });

  const shell = document.querySelector('.shell-root') as HTMLElement;
  expect(shell).toHaveClass('rail-collapsed');
  const expandBtn = screen.getByRole('button', { name: 'Mở thanh điều hướng' });
  expect(expandBtn).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(expandBtn);
  expect(shell).not.toHaveClass('rail-collapsed');
  expect(localStorage.getItem(RAIL_STORAGE_KEY)).toBe('open');
  const collapseBtn = screen.getByRole('button', { name: 'Thu thanh điều hướng' });
  expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');

  fireEvent.click(collapseBtn);
  expect(shell).toHaveClass('rail-collapsed');
  expect(localStorage.getItem(RAIL_STORAGE_KEY)).toBe('collapsed');
});

it('handles Data & Settings popover open, storage metrics, backup download, theme sync, Escape and outside click', async () => {
  const createObjectURL = vi.fn(() => 'blob:triem-ngac-backup');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

  setup('/');
  await screen.findByRole('heading', { level: 1 });

  const rail = document.querySelector('aside.rail') as HTMLElement;
  const trigger = within(rail).getByRole('button', { name: /Dữ liệu & Cài đặt/ });
  trigger.focus();
  fireEvent.click(trigger);

  const menu = screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' });
  expect(await within(menu).findByText('128,0 KB')).toBeInTheDocument();
  expect(menu).toHaveTextContent('Lưu cục bộ · SQLite');
  expect(menu).toHaveTextContent('triem_ngac.db');
  expect(menu).toHaveTextContent('42');

  const backupBtn = within(menu).getByRole('menuitem', { name: /Tải bản sao dữ liệu/ });
  expect(backupBtn).toHaveFocus();

  // Trigger backup download
  fireEvent.click(backupBtn);
  await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
  expect(clickSpy).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:triem-ngac-backup');

  // Toggle theme from popover and verify header ThemeToggle and Sun/Moon icon stay in sync
  const headerThemeBtn = document.getElementById('header-theme') as HTMLButtonElement;
  const initialPressed = headerThemeBtn.getAttribute('aria-pressed');
  const themeMenuBtn = within(menu).getByRole('menuitem', { name: /Giao diện:/ });
  const expectedInitialIcon = initialPressed === 'true' ? 'moon' : 'sun';
  expect(themeMenuBtn.querySelector('svg')).toHaveAttribute('data-theme-icon', expectedInitialIcon);
  expect(headerThemeBtn.querySelector(`svg[data-theme-icon="${expectedInitialIcon}"]`)).not.toBeNull();
  expect(themeMenuBtn.querySelector('svg')?.innerHTML).toBe(
    headerThemeBtn.querySelector(`svg[data-theme-icon="${expectedInitialIcon}"]`)?.innerHTML,
  );
  fireEvent.click(themeMenuBtn);
  const nextPressed = initialPressed === 'true' ? 'false' : 'true';
  expect(headerThemeBtn.getAttribute('aria-pressed')).toBe(nextPressed);
  const expectedNextIcon = nextPressed === 'true' ? 'moon' : 'sun';
  expect(themeMenuBtn.querySelector('svg')).toHaveAttribute('data-theme-icon', expectedNextIcon);
  expect(themeMenuBtn.querySelector('svg')?.innerHTML).toBe(
    headerThemeBtn.querySelector(`svg[data-theme-icon="${expectedNextIcon}"]`)?.innerHTML,
  );

  // Escape closes and restores focus to trigger
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  await waitFor(() => expect(trigger).toHaveFocus());

  // Reopen and close via outside click
  fireEvent.click(trigger);
  expect(screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' })).toBeInTheDocument();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('supports arrow-key navigation in the Create popover and closes on navigation', async () => {
  setup('/');
  await screen.findByRole('heading', { level: 1 });

  const rail = document.querySelector('aside.rail') as HTMLElement;
  const createBtn = within(rail).getByRole('button', { name: 'Tạo đề' });
  expect(createBtn).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(createBtn);
  expect(createBtn).toHaveAttribute('aria-expanded', 'true');

  const menu = screen.getByRole('menu', { name: 'Tạo nội dung' });
  const items = within(menu).getAllByRole('menuitem');
  expect(items[0]).toHaveFocus();

  fireEvent.keyDown(menu, { key: 'ArrowDown' });
  expect(items[1]).toHaveFocus();
  fireEvent.keyDown(menu, { key: 'Home' });
  expect(items[0]).toHaveFocus();
  fireEvent.keyDown(menu, { key: 'End' });
  expect(items[items.length - 1]).toHaveFocus();

  fireEvent.click(items[0]);
  await screen.findByRole('heading', { name: 'Nhập tài liệu' });
  expect(screen.queryByRole('menu')).toBeNull();
});

it('uses compact-shell on auth routes without rail or bottom-nav in multi_user mode', async () => {
  setup('/login', { authMode: 'multi_user' });
  await screen.findByRole('heading', { name: 'Đăng nhập' });

  expect(document.querySelector('.compact-shell')).toBeInTheDocument();
  expect(document.querySelector('aside.rail')).toBeNull();
  expect(document.querySelector('nav.bottom-nav')).toBeNull();
  const compactHeader = document.getElementById('context-header') as HTMLElement;
  expect(compactHeader).toBeInTheDocument();
  expect(compactHeader.querySelector('svg.brand-mark')).toBeInTheDocument();
  expect(screen.queryByRole('contentinfo')).toBeNull();
});

it('renders BrandMark in the homepage footer', async () => {
  setup('/');
  await screen.findByRole('heading', { level: 1 });
  const footer = screen.getByRole('contentinfo');
  expect(footer.querySelector('svg.brand-mark')).toBeInTheDocument();
});

it.each(['/banks/example', '/my-attempts', '/attempts/example', '/attempts/example/result', '/s/example'])(
  'keeps functional routes free of the homepage footer on %s',
  async (path) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/me')) return new Response(JSON.stringify({ id: 'u', display_name: 'An' }));
        if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
        return new Promise<Response>(() => {});
      }),
    );
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
    if (path.startsWith('/banks') || path === '/my-attempts') await screen.findByText('SQLite · Cục bộ');
    else await screen.findByText(/Đang tải/);
    expect(screen.queryByRole('contentinfo')).toBeNull();
    if (path.startsWith('/attempts') || path.startsWith('/s/')) {
      expect(document.querySelector('aside.rail')).toBeNull();
      expect(document.querySelector('nav.bottom-nav')).toBeNull();
    }
  },
);

it('slides rail highlight #040 to Create button while popover is open and returns on close', async () => {
  setup('/banks');
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });

  const railNav = document.querySelector('aside.rail nav.rail-links') as HTMLElement;
  const highlight = railNav.querySelector('.rail-highlight') as HTMLElement;
  const items = Array.from(railNav.querySelectorAll<HTMLElement>('a, button'));
  items.forEach((el, idx) => {
    Object.defineProperty(el, 'offsetTop', { configurable: true, value: idx * 52 });
  });

  // Re-trigger layout measurement with mocked offsetTop by toggling rail collapse twice
  const collapseBtn = screen.getByRole('button', { name: 'Thu thanh điều hướng' });
  fireEvent.click(collapseBtn);
  fireEvent.click(screen.getByRole('button', { name: 'Mở thanh điều hướng' }));

  const banksLink = within(railNav).getByRole('link', { name: 'Kho câu hỏi' });
  const createBtn = within(railNav).getByRole('button', { name: 'Tạo đề' });

  expect(banksLink).toHaveAttribute('aria-current', 'page');
  expect(railNav).not.toHaveAttribute('data-menu-active');
  expect(highlight.style.transform).toBe('translateY(52px)');
  expect(highlight.style.opacity).toBe('1');

  // Open Create popover from rail -> highlight slides to Tạo đề (index 2 -> 104px)
  fireEvent.click(createBtn);
  expect(createBtn).toHaveAttribute('aria-expanded', 'true');
  expect(railNav).toHaveAttribute('data-menu-active', 'create');
  expect(banksLink).toHaveAttribute('aria-current', 'page');
  expect(highlight.style.transform).toBe('translateY(104px)');
  expect(highlight.style.opacity).toBe('1');

  // Close with Escape -> returns to Kho câu hỏi (52px)
  fireEvent.keyDown(screen.getByRole('menu', { name: 'Tạo nội dung' }), { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(createBtn).toHaveAttribute('aria-expanded', 'false');
  expect(railNav).not.toHaveAttribute('data-menu-active');
  expect(highlight.style.transform).toBe('translateY(52px)');

  // Open again and close by outside click -> returns to 52px
  fireEvent.click(createBtn);
  expect(railNav).toHaveAttribute('data-menu-active', 'create');
  expect(highlight.style.transform).toBe('translateY(104px)');
  fireEvent.pointerDown(document.body);
  expect(railNav).not.toHaveAttribute('data-menu-active');
  expect(highlight.style.transform).toBe('translateY(52px)');
});

it('slides bottom bar bubble and notch #041 to Create/Settings buttons and returns on close', async () => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );

  setup('/banks');
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });

  const bottomNav = document.querySelector('nav.bottom-nav') as HTMLElement;
  const bubble = bottomNav.querySelector('.bottom-bubble') as HTMLElement;
  const banksLink = within(bottomNav).getByRole('link', { name: 'Kho câu hỏi' });
  const createBtn = within(bottomNav).getByRole('button', { name: 'Tạo đề' });
  const settingsBtn = within(bottomNav).getByRole('button', { name: 'Cài đặt' });

  // Mock mobile geometry so pixel calculation + popover clearance are exercised
  const navItems = Array.from(bottomNav.querySelectorAll<HTMLElement>('a, button'));
  bottomNav.style.display = 'grid';
  vi.spyOn(bottomNav, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 700,
    width: 400,
    height: 84,
    right: 400,
    bottom: 784,
    x: 0,
    y: 700,
    toJSON: () => ({}),
  });
  navItems.forEach((item, idx) => {
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({
      left: idx * 80,
      top: 700,
      width: 80,
      height: 84,
      right: (idx + 1) * 80,
      bottom: 784,
      x: idx * 80,
      y: 700,
      toJSON: () => ({}),
    });
  });

  // Trigger resize so bottomNav measures mocked mobile rects
  fireEvent(window, new Event('resize'));
  expect(bottomNav.style.getPropertyValue('--x')).toBe('120px');
  expect(bubble.style.visibility).toBe('visible');
  expect(bottomNav).not.toHaveAttribute('data-menu-active');

  // Click Tạo đề -> bubble slides to center of item 2 (200px), aria-current kept on link
  fireEvent.click(createBtn);
  expect(createBtn).toHaveAttribute('aria-expanded', 'true');
  expect(bottomNav).toHaveAttribute('data-menu-active', 'true');
  expect(banksLink).toHaveAttribute('aria-current', 'page');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');
  expect(bubble.style.visibility).toBe('visible');

  // Popover sits above the popped-up bubble (bottomNav.top - 33 = 667)
  const createMenu = screen.getByRole('menu', { name: 'Tạo nội dung' });
  expect(parseFloat(createMenu.style.top) + (createMenu.offsetHeight || 180)).toBeLessThanOrEqual(667);

  // Switch directly to Cài đặt -> bubble slides to center of item 4 (360px)
  fireEvent.click(settingsBtn);
  expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');
  expect(createBtn).toHaveAttribute('aria-expanded', 'false');
  expect(bottomNav).toHaveAttribute('data-menu-active', 'true');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('360px');

  // Close with Escape -> bubble slides back to Kho câu hỏi (120px)
  fireEvent.keyDown(screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' }), { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');
  expect(bottomNav).not.toHaveAttribute('data-menu-active');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('120px');
});

it('transitions rail highlight #040 straight from Tạo đề to Kho câu hỏi without bouncing back to Lịch sử', async () => {
  setup('/my-attempts');
  await screen.findByRole('heading', { level: 1 });

  const railNav = document.querySelector('aside.rail nav.rail-links') as HTMLElement;
  const highlight = railNav.querySelector('.rail-highlight') as HTMLElement;
  const items = Array.from(railNav.querySelectorAll<HTMLElement>('a, button'));
  items.forEach((el, idx) => {
    Object.defineProperty(el, 'offsetTop', { configurable: true, value: idx * 52 });
  });

  // Trigger layout measurement with mocked offsetTop
  fireEvent.click(screen.getByRole('button', { name: 'Thu thanh điều hướng' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở thanh điều hướng' }));

  const attemptsLink = within(railNav).getByRole('link', { name: 'Lịch sử' });
  const banksLink = within(railNav).getByRole('link', { name: 'Kho câu hỏi' });
  const createBtn = within(railNav).getByRole('button', { name: 'Tạo đề' });

  expect(attemptsLink).toHaveAttribute('aria-current', 'page');
  expect(highlight.style.transform).toBe('translateY(208px)');

  // Open Tạo đề on rail -> highlight moves to 104px
  fireEvent.click(createBtn);
  expect(railNav).toHaveAttribute('data-menu-active', 'create');
  expect(highlight.style.transform).toBe('translateY(104px)');

  const recordedTransforms: string[] = [];
  const observer = new MutationObserver(() => {
    recordedTransforms.push(highlight.style.transform);
  });
  observer.observe(highlight, { attributes: true, attributeFilter: ['style'] });

  // pointerDown on Kho câu hỏi must NOT close menu early or bounce back to 208px
  fireEvent.pointerDown(banksLink);
  expect(screen.getByRole('menu', { name: 'Tạo nội dung' })).toBeInTheDocument();
  expect(railNav).toHaveAttribute('data-menu-active', 'create');
  expect(highlight.style.transform).toBe('translateY(104px)');

  // click navigates straight to /banks and closes menu in the same render
  fireEvent.click(banksLink);
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });
  observer.disconnect();

  expect(screen.queryByRole('menu')).toBeNull();
  expect(railNav).not.toHaveAttribute('data-menu-active');
  expect(banksLink).toHaveAttribute('aria-current', 'page');
  expect(highlight.style.transform).toBe('translateY(52px)');
  expect(recordedTransforms).not.toContain('translateY(208px)');

  // Return to /my-attempts, open Tạo đề, then click Lịch sử (same route) -> closes and returns to 208px
  fireEvent.click(within(railNav).getByRole('link', { name: 'Lịch sử' }));
  await screen.findByRole('heading', { name: 'Lượt làm của tôi' });
  expect(highlight.style.transform).toBe('translateY(208px)');

  fireEvent.click(createBtn);
  expect(highlight.style.transform).toBe('translateY(104px)');
  fireEvent.pointerDown(attemptsLink);
  expect(screen.getByRole('menu', { name: 'Tạo nội dung' })).toBeInTheDocument();
  fireEvent.click(attemptsLink);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(railNav).not.toHaveAttribute('data-menu-active');
  expect(highlight.style.transform).toBe('translateY(208px)');

  // Open Tạo đề and click Kho câu hỏi inside #popover -> straight to 52px without bouncing to 208px
  fireEvent.click(createBtn);
  expect(highlight.style.transform).toBe('translateY(104px)');
  const popoverTransforms: string[] = [];
  const popoverObserver = new MutationObserver(() => {
    popoverTransforms.push(highlight.style.transform);
  });
  popoverObserver.observe(highlight, { attributes: true, attributeFilter: ['style'] });
  fireEvent.click(within(screen.getByRole('menu', { name: 'Tạo nội dung' })).getByRole('menuitem', { name: /Kho câu hỏi/ }));
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });
  popoverObserver.disconnect();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(highlight.style.transform).toBe('translateY(52px)');
  expect(popoverTransforms).not.toContain('translateY(208px)');

  // On /banks, open Tạo đề and click Kho câu hỏi inside #popover (same route) -> closes & returns to 52px
  fireEvent.click(createBtn);
  expect(highlight.style.transform).toBe('translateY(104px)');
  fireEvent.click(within(screen.getByRole('menu', { name: 'Tạo nội dung' })).getByRole('menuitem', { name: /Kho câu hỏi/ }));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(railNav).not.toHaveAttribute('data-menu-active');
  expect(highlight.style.transform).toBe('translateY(52px)');

  // Return to /my-attempts, open Tạo đề and click outside -> closes and returns to 208px
  fireEvent.click(attemptsLink);
  await screen.findByRole('heading', { name: 'Lượt làm của tôi' });
  fireEvent.click(createBtn);
  expect(highlight.style.transform).toBe('translateY(104px)');
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(railNav).not.toHaveAttribute('data-menu-active');
  expect(highlight.style.transform).toBe('translateY(208px)');
});

it('transitions bottom bar bubble #041 straight between Tạo đề, Cài đặt, and Kho câu hỏi without bouncing back to Lịch sử', async () => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );

  setup('/my-attempts');
  await screen.findByRole('heading', { level: 1 });

  const bottomNav = document.querySelector('nav.bottom-nav') as HTMLElement;
  const banksLink = within(bottomNav).getByRole('link', { name: 'Kho câu hỏi' });
  const createBtn = within(bottomNav).getByRole('button', { name: 'Tạo đề' });
  const attemptsLink = within(bottomNav).getByRole('link', { name: 'Lịch sử' });
  const settingsBtn = within(bottomNav).getByRole('button', { name: 'Cài đặt' });

  const navItems = Array.from(bottomNav.querySelectorAll<HTMLElement>('a, button'));
  bottomNav.style.display = 'grid';
  vi.spyOn(bottomNav, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 700,
    width: 400,
    height: 84,
    right: 400,
    bottom: 784,
    x: 0,
    y: 700,
    toJSON: () => ({}),
  });
  navItems.forEach((item, idx) => {
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({
      left: idx * 80,
      top: 700,
      width: 80,
      height: 84,
      right: (idx + 1) * 80,
      bottom: 784,
      x: idx * 80,
      y: 700,
      toJSON: () => ({}),
    });
  });

  fireEvent(window, new Event('resize'));
  expect(attemptsLink).toHaveAttribute('aria-current', 'page');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('280px');

  // Open Tạo đề -> 200px
  fireEvent.click(createBtn);
  expect(bottomNav).toHaveAttribute('data-menu-active', 'true');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');

  const recordedX: string[] = [];
  const observer = new MutationObserver(() => {
    recordedX.push(bottomNav.style.getPropertyValue('--x'));
  });
  observer.observe(bottomNav, { attributes: true, attributeFilter: ['style'] });

  // pointerDown + click straight from Tạo đề to Cài đặt -> must not bounce to 280px
  fireEvent.pointerDown(settingsBtn);
  expect(screen.getByRole('menu', { name: 'Tạo nội dung' })).toBeInTheDocument();
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');

  fireEvent.click(settingsBtn);
  expect(screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' })).toBeInTheDocument();
  expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');
  expect(createBtn).toHaveAttribute('aria-expanded', 'false');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('360px');
  expect(recordedX).not.toContain('280px');

  // Switch back to Tạo đề, then pointerDown + click straight to Kho câu hỏi (/banks) -> must not bounce to 280px
  fireEvent.pointerDown(createBtn);
  fireEvent.click(createBtn);
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');
  recordedX.length = 0;

  fireEvent.pointerDown(banksLink);
  expect(screen.getByRole('menu', { name: 'Tạo nội dung' })).toBeInTheDocument();
  expect(bottomNav).toHaveAttribute('data-menu-active', 'true');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');

  fireEvent.click(banksLink);
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });
  observer.disconnect();

  expect(screen.queryByRole('menu')).toBeNull();
  expect(bottomNav).not.toHaveAttribute('data-menu-active');
  expect(banksLink).toHaveAttribute('aria-current', 'page');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('120px');
  expect(recordedX).not.toContain('280px');

  // Navigate back to /my-attempts, open Tạo đề, click same link (Lịch sử) -> closes & returns to 280px
  fireEvent.click(attemptsLink);
  await screen.findByRole('heading', { name: 'Lượt làm của tôi' });
  expect(bottomNav.style.getPropertyValue('--x')).toBe('280px');

  fireEvent.click(createBtn);
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');
  fireEvent.pointerDown(attemptsLink);
  expect(screen.getByRole('menu', { name: 'Tạo nội dung' })).toBeInTheDocument();
  fireEvent.click(attemptsLink);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(bottomNav).not.toHaveAttribute('data-menu-active');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('280px');

  // Open Tạo đề and click outside -> closes & returns to 280px
  fireEvent.click(createBtn);
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(bottomNav).not.toHaveAttribute('data-menu-active');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('280px');
});

it('renders #415 bordered breadcrumbs with home icon and expandable collapsed middle steps', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/me')) return new Response(JSON.stringify({ id: 'u', email: 'an@example.test', display_name: 'An' }));
      if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
      if (url.endsWith('/banks/b1')) {
        return new Response(JSON.stringify({ id: 'b1', title: 'Bộ 1', question_count: 0, chapters: [] }));
      }
      return new Response('[]');
    }),
  );
  render(
    <MemoryRouter initialEntries={['/banks/b1/exams']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText('SQLite · Cục bộ');

  const header = document.getElementById('context-header') as HTMLElement;
  const crumbs = within(header).getByRole('navigation', { name: 'Đường dẫn' });
  expect(crumbs).toHaveClass('u415-bc');
  expect(crumbs.querySelector('ol.u415-ol')).toBeInTheDocument();

  const homeLink = within(crumbs).getByRole('link', { name: 'Trang chủ' });
  expect(homeLink).toHaveClass('u415-a', 'hm');
  expect(homeLink).toHaveAttribute('href', '/');

  const moreBtn = within(crumbs).getByRole('button', { name: /Hiện 2 bước đã ẩn/ });
  expect(moreBtn).toHaveClass('u415-more');
  expect(moreBtn).toHaveAttribute('aria-expanded', 'false');

  const banksCrumb = crumbs.querySelector('a[href="/banks"]') as HTMLAnchorElement;
  expect(banksCrumb.closest('li.u415-li')).toHaveClass('is-shut');

  fireEvent.click(moreBtn);
  expect(moreBtn).toHaveAttribute('aria-expanded', 'true');
  expect(moreBtn.closest('li.u415-li')).toHaveClass('is-shut');
  expect(banksCrumb.closest('li.u415-li')).not.toHaveClass('is-shut');
  await waitFor(() => expect(banksCrumb).toHaveFocus());

  // Navigating updates route and resets expanded state
  fireEvent.click(banksCrumb);
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });
  expect(within(crumbs).queryByRole('button', { name: /bước đã ẩn/ })).toBeNull();
  expect(crumbs).toHaveTextContent('Kho câu hỏi');
});

it('behaves as a Smart Sticky header: hides on scroll down, shows on scroll up, and respects open menus and route changes', async () => {
  setup('/banks');
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });

  const header = document.getElementById('context-header') as HTMLElement;
  expect(header).not.toHaveAttribute('data-hidden');

  // Scroll down <= 24px -> stays visible
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 20 });
  fireEvent.scroll(window);
  expect(header).not.toHaveAttribute('data-hidden');

  // Scroll down past 24px -> hides
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 120 });
  fireEvent.scroll(window);
  expect(header).toHaveAttribute('data-hidden', 'true');

  // Scroll up slightly (deltaY < -6) -> reveals immediately
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 110 });
  fireEvent.scroll(window);
  expect(header).not.toHaveAttribute('data-hidden');

  // Scroll down again -> hides
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 200 });
  fireEvent.scroll(window);
  expect(header).toHaveAttribute('data-hidden', 'true');

  // Navigating to another route reveals header immediately
  const rail = document.querySelector('aside.rail') as HTMLElement;
  fireEvent.click(within(rail).getByRole('link', { name: 'Trang chủ' }));
  await screen.findByRole('heading', { name: 'Chuyển đề trắc nghiệm thành kho câu hỏi sẵn sàng ôn tập.' });
  expect(header).not.toHaveAttribute('data-hidden');

  // If focus is inside the header, scrolling down keeps header visible
  const themeBtn = document.getElementById('header-theme') as HTMLButtonElement;
  themeBtn.focus();
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 160 });
  fireEvent.scroll(window);
  expect(header).not.toHaveAttribute('data-hidden');

  // If settings menu is open, scrolling down keeps header visible
  const settingsBtn = within(rail).getByRole('button', { name: /Dữ liệu & Cài đặt/ });
  fireEvent.click(settingsBtn);
  expect(screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' })).toBeInTheDocument();
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 240 });
  fireEvent.scroll(window);
  expect(header).not.toHaveAttribute('data-hidden');
});

it('anchors bottom bar bubble #041 on Tạo đề for /import and returns cleanly when Cài đặt opens/closes', async () => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );

  setup('/import');
  await screen.findByRole('heading', { name: 'Nhập tài liệu' });

  const bottomNav = document.querySelector('nav.bottom-nav') as HTMLElement;
  const bubble = bottomNav.querySelector('.bottom-bubble') as HTMLElement;
  const createBtn = within(bottomNav).getByRole('button', { name: 'Tạo đề' });
  const settingsBtn = within(bottomNav).getByRole('button', { name: 'Cài đặt' });

  expect(createBtn).toHaveAttribute('data-route-active', 'true');
  expect(bubble.style.visibility).toBe('visible');
  expect(bottomNav).not.toHaveAttribute('data-menu-active');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('50%');

  const navItems = Array.from(bottomNav.querySelectorAll<HTMLElement>('a, button'));
  bottomNav.style.display = 'grid';
  vi.spyOn(bottomNav, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 700,
    width: 400,
    height: 84,
    right: 400,
    bottom: 784,
    x: 0,
    y: 700,
    toJSON: () => ({}),
  });
  navItems.forEach((item, idx) => {
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue({
      left: idx * 80,
      top: 700,
      width: 80,
      height: 84,
      right: (idx + 1) * 80,
      bottom: 784,
      x: idx * 80,
      y: 700,
      toJSON: () => ({}),
    });
  });

  fireEvent(window, new Event('resize'));
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');
  expect(bubble.style.visibility).toBe('visible');

  // Open Cài đặt while on /import -> data-menu-active="true", bubble slides to Cài đặt (360px)
  fireEvent.click(settingsBtn);
  expect(screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' })).toBeInTheDocument();
  expect(bottomNav).toHaveAttribute('data-menu-active', 'true');
  expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');
  expect(createBtn).toHaveAttribute('data-route-active', 'true');
  expect(createBtn).toHaveAttribute('aria-expanded', 'false');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('360px');
  expect(bubble.style.visibility).toBe('visible');

  // Close Cài đặt with Escape -> data-menu-active clears, bubble returns to Tạo đề (200px)
  fireEvent.keyDown(screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' }), { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(bottomNav).not.toHaveAttribute('data-menu-active');
  expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');
  expect(createBtn).toHaveAttribute('data-route-active', 'true');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');
  expect(bubble.style.visibility).toBe('visible');

  // Open Cài đặt and close by clicking Cài đặt again -> returns to Tạo đề (200px)
  fireEvent.click(settingsBtn);
  expect(bottomNav).toHaveAttribute('data-menu-active', 'true');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('360px');
  fireEvent.click(settingsBtn);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(bottomNav).not.toHaveAttribute('data-menu-active');
  expect(bottomNav.style.getPropertyValue('--x')).toBe('200px');
});

it('shows bank title with tooltip on /banks/:id breadcrumb and falls back when cleared', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/me')) return new Response(JSON.stringify({ id: 'u', email: 'an@example.test', display_name: 'An' }));
      if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
      return new Promise<Response>(() => {});
    }),
  );
  render(
    <MemoryRouter initialEntries={['/banks/b1']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText('SQLite · Cục bộ');
  await screen.findByText('Đang tải bộ câu hỏi…');

  const header = document.getElementById('context-header') as HTMLElement;
  const crumbs = within(header).getByRole('navigation', { name: 'Đường dẫn' });
  const current = crumbs.querySelector('.u415-cur') as HTMLElement;
  expect(current).toHaveTextContent('Chi tiết bộ câu hỏi');
  expect(current).toHaveAttribute('title', 'Chi tiết bộ câu hỏi');

  const longTitle = 'Đề ôn tập Vật lý hạt nhân nâng cao';
  act(() => {
    setBankBreadcrumbTitle('b1', longTitle);
  });
  expect(current).toHaveTextContent(longTitle);
  expect(current).toHaveAttribute('title', longTitle);

  act(() => {
    setBankBreadcrumbTitle('other-bank', 'Không được rò sang b1');
  });
  expect(current).toHaveTextContent('Chi tiết bộ câu hỏi');
  expect(current).toHaveAttribute('title', 'Chi tiết bộ câu hỏi');

  act(() => {
    setBankBreadcrumbTitle('b1', longTitle);
  });
  expect(current).toHaveTextContent(longTitle);

  act(() => {
    setBankBreadcrumbTitle('b1', null);
  });
  expect(current).toHaveTextContent('Chi tiết bộ câu hỏi');
  expect(current).toHaveAttribute('title', 'Chi tiết bộ câu hỏi');
});

it('keeps route motion key stable across bank sub-tab routes', () => {
  expect(resolveRouteMotionKey('/banks/b-1')).toBe('bank-b-1');
  expect(resolveRouteMotionKey('/banks/b-1/')).toBe('bank-b-1');
  expect(resolveRouteMotionKey('/banks/b-1/import')).toBe('bank-b-1');
  expect(resolveRouteMotionKey('/banks/b-1/merge')).toBe('bank-b-1');
  expect(resolveRouteMotionKey('/banks/b-1/undo')).toBe('bank-b-1');
  expect(resolveRouteMotionKey('/banks/b-1/images')).toBe('bank-b-1');
  expect(resolveRouteMotionKey('/banks/b-1/unclassified')).toBe('bank-b-1');
  expect(resolveRouteMotionKey('/banks/b-1/exams')).toBe('/banks/b-1/exams');
  expect(resolveRouteMotionKey('/banks/b-2')).toBe('bank-b-2');
  expect(resolveRouteMotionKey('/banks')).toBe('/banks');
});

it('shows dynamic bank title on /banks/:bankId/exams breadcrumb and falls back cleanly', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/me')) return new Response(JSON.stringify({ id: 'u', email: 'an@example.test', display_name: 'An' }));
      if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
      return new Promise<Response>(() => {});
    }),
  );
  render(
    <MemoryRouter initialEntries={['/banks/b1/exams']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText('SQLite · Cục bộ');
  const header = document.getElementById('context-header') as HTMLElement;
  const crumbs = within(header).getByRole('navigation', { name: 'Đường dẫn' });
  expect(crumbs.querySelector('.u415-cur')).toHaveTextContent('Đề thi');
  expect(within(crumbs).getByRole('link', { name: 'Bộ câu hỏi' })).toHaveAttribute('href', '/banks/b1');

  act(() => {
    setBankBreadcrumbTitle('b1', 'Ngân hàng Vật lý');
  });
  expect(within(crumbs).getByRole('link', { name: 'Ngân hàng Vật lý' })).toHaveAttribute('href', '/banks/b1');

  act(() => {
    setBankBreadcrumbTitle('other', 'Không được rò');
  });
  expect(within(crumbs).getByRole('link', { name: 'Bộ câu hỏi' })).toHaveAttribute('href', '/banks/b1');
});

it('shows full exam hierarchy and fallbacks on /exams/:id and /exams/:id/analytics breadcrumbs', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/me')) return new Response(JSON.stringify({ id: 'u', email: 'an@example.test', display_name: 'An' }));
      if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
      return new Promise<Response>(() => {});
    }),
  );
  const view = render(
    <MemoryRouter initialEntries={['/exams/e1']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText('SQLite · Cục bộ');
  let header = document.getElementById('context-header') as HTMLElement;
  let crumbs = within(header).getByRole('navigation', { name: 'Đường dẫn' });
  expect(crumbs.querySelector('.u415-cur')).toHaveTextContent('Đề thi');

  act(() => {
    setExamBreadcrumb('e1', {
      title: 'Đề giữa kỳ',
      bankId: 'b1',
      bankTitle: 'Kho Triết học',
    });
  });
  expect(crumbs.querySelector('.u415-cur')).toHaveTextContent('Đề giữa kỳ');
  expect(within(crumbs).getByRole('link', { name: 'Kho Triết học' })).toHaveAttribute('href', '/banks/b1');
  expect(within(crumbs).getByRole('link', { name: 'Đề thi' })).toHaveAttribute('href', '/banks/b1/exams');

  view.unmount();
  setExamBreadcrumb('', null);

  render(
    <MemoryRouter initialEntries={['/exams/e1/analytics']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText('SQLite · Cục bộ');
  header = document.getElementById('context-header') as HTMLElement;
  crumbs = within(header).getByRole('navigation', { name: 'Đường dẫn' });
  expect(crumbs.querySelector('.u415-cur')).toHaveTextContent('Thống kê');
  expect(within(crumbs).getByRole('link', { name: 'Đề thi' })).toHaveAttribute('href', '/exams/e1');

  act(() => {
    setExamBreadcrumb('e1', {
      title: 'Đề giữa kỳ',
      bankId: 'b1',
      bankTitle: 'Kho Triết học',
    });
  });
  expect(crumbs.querySelector('.u415-cur')).toHaveTextContent('Thống kê');
  expect(within(crumbs).getByRole('link', { name: 'Kho Triết học' })).toHaveAttribute('href', '/banks/b1');
  expect(within(crumbs).getByRole('link', { name: 'Đề thi' })).toHaveAttribute('href', '/banks/b1/exams');
  expect(within(crumbs).getByRole('link', { name: 'Đề giữa kỳ' })).toHaveAttribute('href', '/exams/e1');
});
