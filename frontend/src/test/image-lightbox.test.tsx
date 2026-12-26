import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import QuestionImages, { ownerImageUrl } from '../components/QuestionImages';

afterEach(() => {
  cleanup();
});

test('ImageLightboxModal renders fullscreen dark scrim with zoom pill, reset, double-click, keyboard, and scrim close', () => {
  render(
    <QuestionImages
      images={[{ asset_id: 'img-1', alt: 'Đồ thị hàm số' }]}
      imageUrl={ownerImageUrl}
    />,
  );

  const trigger = screen.getByRole('button', { name: 'Xem lớn: Đồ thị hàm số' });
  fireEvent.click(trigger);

  const dialog = screen.getByRole('dialog', { name: 'Đồ thị hàm số' });
  expect(dialog).toHaveClass('image-lightbox-backdrop');
  expect(dialog.querySelector('.modal-panel')).toBeNull();
  expect(within(dialog).queryByText(/Nhấp đúp để/)).toBeNull();

  const largeImg = dialog.querySelector('img.question-image-large') as HTMLImageElement;
  expect(largeImg).toBeInTheDocument();
  expect(largeImg).toHaveAttribute('src', '/api/v1/images/img-1');
  expect(largeImg).toHaveAttribute('data-zoom', '100');
  expect(largeImg).toHaveAttribute('title', 'Nhấp đúp để phóng to 200%');

  const zoomOutBtn = within(dialog).getByRole('button', { name: 'Thu nhỏ ảnh' });
  const zoomInBtn = within(dialog).getByRole('button', { name: 'Phóng to ảnh' });
  const resetBtn = within(dialog).getByRole('button', { name: 'Đưa ảnh về kích thước vừa khung' });
  const closeBtn = within(dialog).getByRole('button', { name: 'Đóng' });

  expect(within(dialog).getByText('100%')).toBeInTheDocument();
  expect(resetBtn).toBeDisabled();
  expect(closeBtn).toBeInTheDocument();

  // Zoom in via bottom pill button
  fireEvent.click(zoomInBtn);
  expect(within(dialog).getByText('125%')).toBeInTheDocument();
  expect(largeImg).toHaveAttribute('data-zoom', '125');
  expect(resetBtn).toBeEnabled();

  // Zoom out via button
  fireEvent.click(zoomOutBtn);
  fireEvent.click(zoomOutBtn);
  expect(within(dialog).getByText('75%')).toBeInTheDocument();
  fireEvent.click(zoomOutBtn);
  expect(within(dialog).getByText('50%')).toBeInTheDocument();
  expect(zoomOutBtn).toBeDisabled();

  // Reset via top-right button
  fireEvent.click(resetBtn);
  expect(within(dialog).getByText('100%')).toBeInTheDocument();
  expect(resetBtn).toBeDisabled();

  // Double-click toggles between 100% and 200%
  fireEvent.doubleClick(largeImg);
  expect(within(dialog).getByText('200%')).toBeInTheDocument();
  expect(largeImg).toHaveAttribute('title', 'Nhấp đúp để về vừa khung');
  fireEvent.doubleClick(largeImg);
  expect(within(dialog).getByText('100%')).toBeInTheDocument();

  // Keyboard shortcuts: +, -, 0
  fireEvent.keyDown(document, { key: '+' });
  expect(within(dialog).getByText('125%')).toBeInTheDocument();
  fireEvent.keyDown(document, { key: '=' });
  expect(within(dialog).getByText('150%')).toBeInTheDocument();
  fireEvent.keyDown(document, { key: '-' });
  expect(within(dialog).getByText('125%')).toBeInTheDocument();
  fireEvent.keyDown(document, { key: '0' });
  expect(within(dialog).getByText('100%')).toBeInTheDocument();

  // Clicking on the dark scrim closes dialog and restores focus
  const stage = dialog.querySelector('.image-lightbox-stage') as HTMLDivElement;
  fireEvent.mouseDown(stage);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();

  // Reopen and close via Escape
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Đồ thị hàm số' })).toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();

  // Reopen and close via × button
  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Đóng' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
});

test('ImageLightboxModal closes and triggers fallback error handler when large image fails to load', () => {
  const onErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(
    <QuestionImages
      images={[{ asset_id: 'broken-1', alt: 'Ảnh lỗi' }]}
      imageUrl={ownerImageUrl}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Xem lớn: Ảnh lỗi' }));
  const dialog = screen.getByRole('dialog');
  const largeImg = dialog.querySelector('img.question-image-large') as HTMLImageElement;
  fireEvent.error(largeImg);

  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('Không tải được ảnh: Ảnh lỗi');
  onErrorSpy.mockRestore();
});
