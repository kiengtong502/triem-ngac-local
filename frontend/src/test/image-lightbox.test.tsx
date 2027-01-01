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
  expect(largeImg).toHaveAttribute('draggable', 'false');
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
  expect(largeImg).toHaveAttribute(
    'title',
    'Nhấp đúp để về vừa khung · Giữ chuột phải để kéo di chuyển',
  );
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

  // Clicking on the dark scrim with left mouse button closes dialog and restores focus
  const stage = dialog.querySelector('.image-lightbox-stage') as HTMLDivElement;
  fireEvent.mouseDown(stage, { button: 0 });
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

test('ImageLightboxModal supports right-click drag panning when overflowing and suppresses only the trailing contextmenu', () => {
  render(
    <QuestionImages
      images={[{ asset_id: 'img-pan', alt: 'Ảnh lớn' }]}
      imageUrl={ownerImageUrl}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Xem lớn: Ảnh lớn' }));
  const dialog = screen.getByRole('dialog', { name: 'Ảnh lớn' });
  const stage = dialog.querySelector('.image-lightbox-stage') as HTMLDivElement;
  const largeImg = dialog.querySelector('img.question-image-large') as HTMLImageElement;

  Object.defineProperty(stage, 'clientWidth', { value: 400, configurable: true });
  Object.defineProperty(stage, 'clientHeight', { value: 300, configurable: true });
  Object.defineProperty(stage, 'scrollWidth', { value: 900, configurable: true });
  Object.defineProperty(stage, 'scrollHeight', { value: 700, configurable: true });
  stage.scrollLeft = 100;
  stage.scrollTop = 80;

  fireEvent.mouseDown(largeImg, { button: 2, clientX: 200, clientY: 150 });
  expect(stage).not.toHaveClass('is-panning');

  // Movement within 3px threshold does not start panning
  fireEvent.mouseMove(window, { clientX: 203, clientY: 152 });
  expect(stage).not.toHaveClass('is-panning');
  expect(stage.scrollLeft).toBe(100);
  expect(stage.scrollTop).toBe(80);

  // Movement past 3px threshold activates panning and scrolls opposite the drag delta
  fireEvent.mouseMove(window, { clientX: 250, clientY: 190 });
  expect(stage).toHaveClass('is-panning');
  expect(stage.scrollLeft).toBe(50);
  expect(stage.scrollTop).toBe(40);

  fireEvent.mouseMove(window, { clientX: 160, clientY: 110 });
  expect(stage.scrollLeft).toBe(140);
  expect(stage.scrollTop).toBe(120);

  fireEvent.mouseUp(window, { button: 2 });
  expect(stage).not.toHaveClass('is-panning');
  expect(screen.getByRole('dialog')).toBeInTheDocument();

  // Context menu right after a drag is prevented once
  const suppressedMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  stage.dispatchEvent(suppressedMenu);
  expect(suppressedMenu.defaultPrevented).toBe(true);
  expect(screen.getByRole('dialog')).toBeInTheDocument();

  // A subsequent right-click without dragging is not prevented
  const nextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  stage.dispatchEvent(nextMenu);
  expect(nextMenu.defaultPrevented).toBe(false);
});

test('ImageLightboxModal does not prevent contextmenu or close on right-click without drag', () => {
  render(
    <QuestionImages
      images={[{ asset_id: 'img-rc', alt: 'Ảnh thường' }]}
      imageUrl={ownerImageUrl}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Xem lớn: Ảnh thường' }));
  const dialog = screen.getByRole('dialog', { name: 'Ảnh thường' });
  const stage = dialog.querySelector('.image-lightbox-stage') as HTMLDivElement;
  const largeImg = dialog.querySelector('img.question-image-large') as HTMLImageElement;

  Object.defineProperty(stage, 'clientWidth', { value: 400, configurable: true });
  Object.defineProperty(stage, 'clientHeight', { value: 300, configurable: true });
  Object.defineProperty(stage, 'scrollWidth', { value: 900, configurable: true });
  Object.defineProperty(stage, 'scrollHeight', { value: 700, configurable: true });

  // Right-click on the image without dragging
  fireEvent.mouseDown(largeImg, { button: 2, clientX: 120, clientY: 120 });
  fireEvent.mouseUp(window, { button: 2 });
  const imgMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  largeImg.dispatchEvent(imgMenu);
  expect(imgMenu.defaultPrevented).toBe(false);
  expect(screen.getByRole('dialog')).toBeInTheDocument();

  // Right-click on the stage scrim without dragging
  fireEvent.mouseDown(stage, { button: 2, clientX: 20, clientY: 20 });
  fireEvent.mouseUp(window, { button: 2 });
  const stageMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  stage.dispatchEvent(stageMenu);
  expect(stageMenu.defaultPrevented).toBe(false);
  expect(screen.getByRole('dialog')).toBeInTheDocument();

  // Right-click on the outer backdrop scrim does not close modal
  fireEvent.mouseDown(dialog, { button: 2, clientX: 5, clientY: 5 });
  const backdropMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  dialog.dispatchEvent(backdropMenu);
  expect(backdropMenu.defaultPrevented).toBe(false);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});
