import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, test, vi } from 'vitest';
import type { components } from '../api/types';
import BankList, { buildPageSlots } from '../features/library/BankList';
import ImportForm from '../features/imports/ImportForm';
import { selectCustomOption } from './selectHelper';

type BankSummary = components['schemas']['BankSummary'];
function BanksWithImport() {
  const [banks, setBanks] = useState<BankSummary[]>([]);
  return (
    <>
      <BankList onBanksLoaded={setBanks} />
      <ImportForm banks={banks} />
    </>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('delete disables confirmation while pending, retains the card on failure and retries only the target', async () => {
  const target: BankSummary = {
    id: 'target',
    title: 'Target bank',
    revision: 1,
    question_count: 0,
    issue_count: 0,
    created_at: '2026-12-15T01:00:00Z',
  };
  const retained: BankSummary = { ...target, id: 'retained', title: 'Retained bank' };
  let finishDelete!: (response: Response) => void;
  const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'DELETE'
      ? new Promise<Response>((resolve) => {
          finishDelete = resolve;
        })
      : Promise.resolve(new Response(JSON.stringify([target, retained]))),
  );
  vi.stubGlobal('fetch', fetchMock);
  const onBanksLoaded = vi.fn();
  render(
    <MemoryRouter>
      <BankList onBanksLoaded={onBanksLoaded} />
    </MemoryRouter>,
  );

  const card = (await screen.findByRole('link', { name: target.title })).closest('article')!;
  expect(within(card).getByText(`${target.question_count} câu hỏi`)).toBeInTheDocument();
  expect(within(card).queryByText(/phiên bản/i)).not.toBeInTheDocument();
  const deleteTrigger = within(card).getByRole('button', { name: `Xóa bộ câu hỏi ${target.title}` });
  fireEvent.click(deleteTrigger);

  const dialog = screen.getByRole('dialog', { name: 'Xóa bộ câu hỏi?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận xóa' }));
  expect(within(dialog).getByRole('button', { name: 'Đang xóa...' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Hủy' })).toBeDisabled();

  finishDelete(
    new Response(JSON.stringify({ code: 'failed', message: 'Try again', details: null }), {
      status: 500,
    }),
  );
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Try again');
  expect(within(card).getByRole('link', { name: 'Mở bộ' })).toBeInTheDocument();
  expect(within(card).getByRole('link', { name: 'Đề thi' })).toHaveAttribute('href', `/banks/${target.id}/exams`);
  expect(within(card).queryByRole('link', { name: 'Tạo đề' })).not.toBeInTheDocument();

  fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận xóa' }));
  finishDelete(new Response(null, { status: 204 }));
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: target.title })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('link', { name: retained.title })).toBeInTheDocument();
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => url),
  ).toEqual(['/api/v1/banks/target', '/api/v1/banks/target']);
  expect(onBanksLoaded).toHaveBeenLastCalledWith([retained]);
});

test('creating a bank updates import targets without updating the parent during render', async () => {
  const existing: BankSummary = {
    id: 'existing',
    title: 'Existing bank',
    revision: 1,
    question_count: 0,
    issue_count: 0,
    created_at: '2026-12-15T01:00:00Z',
  };
  const created = { ...existing, id: 'created', title: 'Created bank', created_at: '2026-12-15T02:00:00Z' };
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (_url, init) =>
        new Response(JSON.stringify(init?.method === 'POST' ? created : [existing]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
  const errors = vi.spyOn(console, 'error');
  render(
    <MemoryRouter>
      <BanksWithImport />
    </MemoryRouter>,
  );

  await screen.findByRole('link', { name: existing.title });
  const target = document.querySelector('#import-bank') as HTMLButtonElement;
  expect(target).not.toBeNull();
  fireEvent.click(target);
  const existingOpt = await screen.findByRole('option', { name: existing.title });
  fireEvent.click(existingOpt);

  fireEvent.click(screen.getByRole('button', { name: 'Tạo bộ trống' }));
  const modal = screen.getByRole('dialog', { name: 'Tạo bộ câu hỏi trống' });
  fireEvent.change(within(modal).getByLabelText('Tên bộ câu hỏi'), {
    target: { value: created.title },
  });
  fireEvent.click(within(modal).getByRole('button', { name: 'Tạo bộ câu hỏi' }));

  const createdLink = await screen.findByRole('link', { name: created.title });
  expect(createdLink).toBeInTheDocument();
  fireEvent.click(target);
  expect(await screen.findByRole('option', { name: created.title })).toBeInTheDocument();
  fireEvent.keyDown(target, { key: 'Escape' });
  const createdCard = createdLink.closest('article')!;
  expect(createdCard.querySelector('.bank-symbol svg')).toHaveAttribute('aria-hidden', 'true');
  expect(target).toHaveAttribute('value', existing.id);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(errors.mock.calls.filter((args) => args.join(' ').includes('Cannot update a component'))).toEqual([]);
});

test('search #429, honest sort #317, view toggle #308, and static pagination #449 clamp after deleting last page item', async () => {
  const manyBanks: BankSummary[] = Array.from({ length: 7 }, (_, i) => ({
    id: `bank-${i + 1}`,
    title: `Bộ ${String.fromCharCode(90 - i)}`, // Bộ Z .. Bộ T
    revision: 1,
    question_count: (i + 1) * 3,
    issue_count: 0,
    created_at: new Date(Date.UTC(2026, 11, 15, 0, i)).toISOString(),
  }));
  let current = [...manyBanks];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        const id = String(url).split('/').pop();
        current = current.filter((b) => b.id !== id);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(current), { status: 200 });
    }),
  );

  render(
    <MemoryRouter>
      <BankList />
    </MemoryRouter>,
  );

  await screen.findByRole('link', { name: 'Bộ Z' });
  expect(screen.queryByText('Không có cảnh báo')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Trang 1' }).querySelector('.pagination-active-bg'),
  ).not.toBeNull();
  // Trang 2 có 1 bộ (Bộ T)
  fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
  expect(screen.getByRole('link', { name: 'Bộ T' })).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Trang 2' }).querySelector('.pagination-active-bg'),
  ).not.toBeNull();

  // Xóa Bộ T trên trang 2 -> tự lùi về trang 1 hợp lệ
  fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ câu hỏi Bộ T' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Xóa bộ câu hỏi?' })).getByRole('button', {
      name: 'Xác nhận xóa',
    }),
  );
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Bộ T' })).not.toBeInTheDocument());
  expect(screen.getByRole('link', { name: 'Bộ Z' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'Phân trang bộ câu hỏi' })).not.toBeInTheDocument();

  expect(screen.queryByText(/chưa có ngày tạo/i)).not.toBeInTheDocument();

  // Sort #317: Mới nhất <-> Cũ nhất & Tên A–Z <-> Tên Z–A
  const createdSortBtn = screen.getByRole('button', { name: 'Mới nhất' });
  fireEvent.click(createdSortBtn);
  expect(createdSortBtn).toHaveAttribute('aria-pressed', 'true');
  expect(createdSortBtn).toHaveAttribute('data-sort-dir', 'desc');
  const cardsNewestFirst = Array.from(document.querySelectorAll('#bank-collection .bank-name')).map(
    (el) => el.textContent,
  );
  expect(cardsNewestFirst[0]).toBe('Bộ U');

  // Bấm lại khi đang active -> đảo chiều thành Cũ nhất (asc)
  fireEvent.click(createdSortBtn);
  expect(createdSortBtn).toHaveTextContent('Cũ nhất');
  expect(createdSortBtn).toHaveAttribute('data-sort-dir', 'asc');
  const cardsOldestFirst = Array.from(document.querySelectorAll('#bank-collection .bank-name')).map(
    (el) => el.textContent,
  );
  expect(cardsOldestFirst[0]).toBe('Bộ Z');

  // Bấm lại -> quay về Mới nhất (desc)
  fireEvent.click(createdSortBtn);
  expect(createdSortBtn).toHaveTextContent('Mới nhất');
  expect(createdSortBtn).toHaveAttribute('data-sort-dir', 'desc');

  const nameSortBtn = screen.getByRole('button', { name: 'Tên A–Z' });
  fireEvent.click(nameSortBtn);
  expect(nameSortBtn).toHaveAttribute('aria-pressed', 'true');
  expect(nameSortBtn).toHaveAttribute('data-sort-dir', 'asc');
  const cardsByNameAsc = Array.from(document.querySelectorAll('#bank-collection .bank-name')).map(
    (el) => el.textContent,
  );
  expect(cardsByNameAsc[0]).toBe('Bộ U');

  // Bấm lại -> đảo chiều thành Tên Z–A (desc)
  fireEvent.click(nameSortBtn);
  expect(nameSortBtn).toHaveTextContent('Tên Z–A');
  expect(nameSortBtn).toHaveAttribute('data-sort-dir', 'desc');
  const cardsByNameDesc = Array.from(document.querySelectorAll('#bank-collection .bank-name')).map(
    (el) => el.textContent,
  );
  expect(cardsByNameDesc[0]).toBe('Bộ Z');

  // Về Mặc định (thứ tự API)
  fireEvent.click(screen.getByRole('button', { name: 'Mặc định' }));
  expect(screen.getByRole('button', { name: 'Mặc định' })).toHaveAttribute('aria-pressed', 'true');

  // View toggle #308
  fireEvent.click(screen.getByRole('button', { name: 'Xem danh sách' }));
  expect(document.getElementById('bank-collection')).toHaveAttribute('data-view', 'list');

  // Search #429 + clear button
  const search = screen.getByRole('combobox', { name: 'Tìm tên bộ câu hỏi' });
  fireEvent.change(search, { target: { value: 'Bộ Z' } });
  expect(screen.getByRole('listbox', { name: 'Bộ câu hỏi phù hợp' })).toBeInTheDocument();
  expect(document.querySelectorAll('#bank-collection .bank-item')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Xóa tìm kiếm' }));
  expect(search).toHaveValue('');
  expect(document.querySelectorAll('#bank-collection .bank-item')).toHaveLength(6);
});

test('issue badge links directly to bank review workspace filtered by __any__', async () => {
  const bankWithIssues: BankSummary = {
    id: 'bank-issues',
    title: 'Bộ có câu cần kiểm tra',
    revision: 2,
    question_count: 42,
    issue_count: 5,
    created_at: '2026-12-15T01:00:00Z',
  };
  const cleanBank: BankSummary = {
    id: 'bank-clean',
    title: 'Bộ sạch',
    revision: 1,
    question_count: 10,
    issue_count: 0,
    created_at: '2026-12-15T02:00:00Z',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify([bankWithIssues, cleanBank]), { status: 200 })),
  );

  render(
    <MemoryRouter>
      <BankList />
    </MemoryRouter>,
  );

  const issueCard = (await screen.findByRole('link', { name: bankWithIssues.title })).closest('article')!;
  const issueLink = within(issueCard).getByRole('link', { name: '5 cần kiểm tra' });
  expect(issueLink).toHaveAttribute('href', `/banks/${bankWithIssues.id}?issue=__any__`);
  expect(issueLink).toHaveAttribute('title', '5 cần kiểm tra');
  expect(issueLink).toHaveClass('badge', 'badge-warn', 'bank-issue-badge', 'bank-issue-link');

  const cleanCard = screen.getByRole('link', { name: cleanBank.title }).closest('article')!;
  expect(within(cleanCard).queryByText(/cần kiểm tra/i)).not.toBeInTheDocument();
});

test('buildPageSlots uses fixed 7 slots when total > 7', () => {
  expect(buildPageSlots(1, 1)).toEqual([1]);
  expect(buildPageSlots(3, 5)).toEqual([1, 2, 3, 4, 5]);
  expect(buildPageSlots(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(buildPageSlots(1, 24)).toEqual([1, 2, 3, 4, 5, '…', 24]);
  expect(buildPageSlots(4, 24)).toEqual([1, 2, 3, 4, 5, '…', 24]);
  expect(buildPageSlots(5, 24)).toEqual([1, '…', 4, 5, 6, '…', 24]);
  expect(buildPageSlots(12, 24)).toEqual([1, '…', 11, 12, 13, '…', 24]);
  expect(buildPageSlots(20, 24)).toEqual([1, '…', 19, 20, 21, '…', 24]);
  expect(buildPageSlots(21, 24)).toEqual([1, '…', 20, 21, 22, 23, 24]);
  expect(buildPageSlots(24, 24)).toEqual([1, '…', 20, 21, 22, 23, 24]);
});
