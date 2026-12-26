import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import App, { resetHealthGateForTests } from '../App';

beforeEach(() => {
  resetHealthGateForTests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetHealthGateForTests();
});

it.each(['pending', 'rejected'])('renders public content while dependencies are %s', async (state) => {
  let release!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const fetchMock = vi.fn((_path: string) =>
    state === 'pending' ? pending : Promise.reject(new TypeError('offline')),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );

  expect(
    await screen.findByRole('heading', { name: 'Chuyển đề trắc nghiệm thành kho câu hỏi sẵn sàng ôn tập.' }),
  ).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Bắt đầu từ tài liệu' })).toHaveAttribute('href', '/import');
  expect(screen.getByRole('heading', { name: 'Làm gì được với Triếm Ngặc' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Một luồng xử lý từ tài liệu đến bài tự ôn' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Chuẩn bị file trắc nghiệm để dễ kiểm tra hơn' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Câu hỏi thường gặp' })).toBeInTheDocument();
  const footer = screen.getByRole('contentinfo');
  expect(footer).toBeInTheDocument();
  const footerLinks = within(footer).getAllByRole('link');
  expect(footerLinks).toHaveLength(1);
  expect(footerLinks[0]).toHaveAccessibleName('GitHub');
  expect(footerLinks[0]).toHaveAttribute('href', 'https://github.com/kiengtong502/triem-ngac-web-app');
  expect(within(footer).queryByText('Sản phẩm')).not.toBeInTheDocument();
  expect(within(footer).queryByText('Tài liệu')).not.toBeInTheDocument();
  expect(within(footer).queryByText('Mã nguồn')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Chỉnh sửa sạch, không lộ mã' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Cắt và gắn ảnh trực quan' })).toBeInTheDocument();
  expect(document.querySelectorAll('.home-cap-card.is-staggered')).toHaveLength(0);
  expect(screen.queryByText('Đã kết nối cơ sở dữ liệu.')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.some((args) => String(args[0]).includes('/banks'))).toBe(false);

  cleanup();
  release(new Response('{}', { status: 401 }));
});

it('opens FAQ on hover, closes on leave, and supports click and arrow-key navigation', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );

  const firstQuestion = await screen.findByRole('button', { name: 'Triếm Ngặc giúp tôi làm gì?' });
  const secondQuestion = screen.getByRole('button', { name: 'Tôi cần chuẩn bị tệp thế nào?' });
  const lastQuestion = screen.getByRole('button', { name: 'Người làm bài có luôn xem được điểm không?' });
  const firstItem = firstQuestion.closest('.faq-item') as HTMLElement;

  expect(firstQuestion).toHaveAttribute('aria-expanded', 'false');
  fireEvent.mouseEnter(firstItem);
  expect(firstQuestion).toHaveAttribute('aria-expanded', 'true');
  fireEvent.mouseLeave(firstItem);
  expect(firstQuestion).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(firstQuestion);
  expect(firstQuestion).toHaveAttribute('aria-expanded', 'true');

  fireEvent.click(secondQuestion);
  expect(firstQuestion).toHaveAttribute('aria-expanded', 'false');
  expect(secondQuestion).toHaveAttribute('aria-expanded', 'true');

  firstQuestion.focus();
  fireEvent.keyDown(firstQuestion, { key: 'ArrowDown' });
  expect(secondQuestion).toHaveFocus();
  fireEvent.keyDown(secondQuestion, { key: 'ArrowUp' });
  expect(firstQuestion).toHaveFocus();
  fireEvent.keyDown(firstQuestion, { key: 'End' });
  expect(lastQuestion).toHaveFocus();
  fireEvent.keyDown(lastQuestion, { key: 'Home' });
  expect(firstQuestion).toHaveFocus();

  const latexQuestion = screen.getByRole('button', { name: 'Gõ công thức toán LaTeX thế nào?' });
  fireEvent.click(latexQuestion);
  expect(latexQuestion).toHaveAttribute('aria-expanded', 'true');
  const latexPanel = document.getElementById(latexQuestion.getAttribute('aria-controls')!) as HTMLElement;
  expect(latexPanel.textContent).toContain('$...$');
  expect(latexPanel.textContent).toContain('$$...$$');
  expect(latexPanel.textContent).toContain('$\\frac{a}{b}$');
});

it('keeps the homepage public and opens Data & Settings popover from the rail', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path.endsWith('/system/storage')) {
        return new Response(
          JSON.stringify({
            auth_mode: 'local',
            database_dialect: 'sqlite',
            database_file_name: 'triem_ngac.db',
            database_size_bytes: 32768,
            banks_count: 2,
            questions_count: 15,
            exams_count: 1,
            attempts_count: 4,
            status: 'ok',
          }),
        );
      }
      return new Response(
        JSON.stringify({ id: 'local-u', display_name: 'Cục bộ', email: 'local@triemngac.local' }),
      );
    }),
  );
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );

  const rail = document.querySelector('aside.rail') as HTMLElement;
  expect(await within(rail).findByRole('link', { name: 'Kho câu hỏi' })).toHaveAttribute('href', '/banks');
  expect(within(rail).getByText('SQLite · Cục bộ')).toBeInTheDocument();

  const settingsBtn = within(rail).getByRole('button', { name: /Dữ liệu & Cài đặt/ });
  fireEvent.click(settingsBtn);
  const settingsMenu = screen.getByRole('menu', { name: 'Dữ liệu & Cài đặt' });
  expect(await within(settingsMenu).findByText('32,0 KB')).toBeInTheDocument();
  expect(within(settingsMenu).getByRole('menuitem', { name: /Tải bản sao dữ liệu/ })).toBeInTheDocument();
  expect(within(settingsMenu).getByRole('menuitem', { name: /Giao diện:/ })).toBeInTheDocument();
  expect(
    screen.getByRole('heading', { name: 'Chuyển đề trắc nghiệm thành kho câu hỏi sẵn sàng ôn tập.' }),
  ).toBeInTheDocument();
});

it('switches interactive hero demo tabs and evaluates quiz choices', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );

  await screen.findByRole('heading', { name: 'Chuyển đề trắc nghiệm thành kho câu hỏi sẵn sàng ôn tập.' });
  const rawTab = screen.getByRole('tab', { name: 'Đề gốc' });
  const cleanTab = screen.getByRole('tab', { name: 'Đã tách' });
  const quizTab = screen.getByRole('tab', { name: 'Làm thử' });

  expect(cleanTab).toHaveAttribute('aria-selected', 'true');

  fireEvent.click(rawTab);
  expect(rawTab).toHaveAttribute('aria-selected', 'true');
  const rawPanel = await screen.findByRole('tabpanel');
  expect(rawPanel).toHaveAttribute('id', 'demo-panel-raw');
  await waitFor(() => {
    expect(rawPanel.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(4);
  });
  expect(screen.queryByText(/Văn bản thô trích từ đề PDF trước khi xử lý/)).not.toBeInTheDocument();
  expect(rawPanel.textContent).not.toContain('∫_0^x');
  expect(rawPanel.textContent).not.toContain('{ x + y = 2 ; 2x - y = 1 }');

  rawTab.focus();
  fireEvent.keyDown(rawTab, { key: 'ArrowRight' });
  expect(cleanTab).toHaveFocus();
  expect(cleanTab).toHaveAttribute('aria-selected', 'true');

  fireEvent.click(quizTab);
  expect(quizTab).toHaveAttribute('aria-selected', 'true');
  const wrongButton = await screen.findByRole('button', { name: /^B/ });
  fireEvent.click(wrongButton);
  expect(await screen.findByRole('status')).toHaveTextContent(/Chưa đúng\. Đáp án đúng là A/);

  fireEvent.click(screen.getByRole('button', { name: 'Làm lại' }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /^A/ }));
  expect(await screen.findByRole('status')).toHaveTextContent(/Chính xác\./);
});

it('navigates between home and /banks without unmounting rail or flashing HealthGate once verified', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path.endsWith('/auth/me')) return new Response(JSON.stringify({ id: 'u', display_name: 'An', email: 'an@example.test' }));
      if (path.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok', database: 'ok' }));
      return new Response('[]');
    }),
  );

  render(
    <MemoryRouter initialEntries={['/banks']}>
      <App />
    </MemoryRouter>,
  );

  await screen.findByRole('heading', { name: 'Kho câu hỏi' });
  const initialRail = document.querySelector('aside.rail');
  const initialBottomNav = document.querySelector('nav.bottom-nav');
  expect(initialRail).toBeInTheDocument();
  expect(initialBottomNav).toBeInTheDocument();

  fireEvent.click(within(initialRail as HTMLElement).getByRole('link', { name: 'Trang chủ' }));
  await screen.findByRole('heading', { name: 'Chuyển đề trắc nghiệm thành kho câu hỏi sẵn sàng ôn tập.' });
  expect(screen.getByRole('contentinfo')).toBeInTheDocument();
  expect(document.querySelector('aside.rail')).toBe(initialRail);
  expect(document.querySelector('nav.bottom-nav')).toBe(initialBottomNav);

  fireEvent.click(within(initialRail as HTMLElement).getByRole('link', { name: 'Kho câu hỏi' }));
  expect(screen.queryByText('Đang kiểm tra kết nối…')).toBeNull();
  await screen.findByRole('heading', { name: 'Kho câu hỏi' });
  expect(screen.queryByRole('contentinfo')).toBeNull();
  expect(document.querySelector('aside.rail')).toBe(initialRail);
  expect(document.querySelector('nav.bottom-nav')).toBe(initialBottomNav);
});
