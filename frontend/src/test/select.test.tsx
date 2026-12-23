import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import Modal from '../components/Modal';
import Select, { type SelectOption } from '../components/Select';

afterEach(cleanup);

const OPTIONS: SelectOption[] = [
  { value: 'a', label: 'Tùy chọn A' },
  { value: 'b', label: 'Tùy chọn B (vô hiệu)', disabled: true },
  { value: 'c', label: 'Tùy chọn C' },
  {
    value: 'long',
    label: 'Chương 1: Ôn tập tổng hợp giải tích, đại số tuyến tính và xác suất thống kê nâng cao',
  },
];

function ControlledSelect({
  initial = 'a',
  onChangeSpy,
}: {
  initial?: string;
  onChangeSpy?: (val: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <label htmlFor="demo-select">Chọn mục</label>
      <Select
        id="demo-select"
        value={value}
        options={OPTIONS}
        onChange={(next) => {
          setValue(next);
          onChangeSpy?.(next);
        }}
      />
      <button type="button">Bên ngoài</button>
    </div>
  );
}

describe('Select', () => {
  test('mở/đóng dropdown, xoay mũi tên và chọn mục bằng chuột', async () => {
    const onChangeSpy = vi.fn();
    render(<ControlledSelect onChangeSpy={onChangeSpy} />);

    const trigger = screen.getByRole('combobox', { name: 'Chọn mục' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('value', 'a');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger.querySelector('.custom-select-chevron')).toHaveClass('open');

    const listbox = screen.getByRole('listbox');
    expect(listbox.closest('body')).toBe(document.body);
    expect(screen.getByRole('option', { name: 'Tùy chọn A' })).toHaveAttribute('aria-selected', 'true');

    // Mục disabled không cho chọn
    const disabledOpt = screen.getByRole('option', { name: 'Tùy chọn B (vô hiệu)' });
    expect(disabledOpt).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(disabledOpt);
    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // Chọn mục hợp lệ
    fireEvent.click(screen.getByRole('option', { name: 'Tùy chọn C' }));
    expect(onChangeSpy).toHaveBeenCalledWith('c');
    expect(trigger).toHaveAttribute('value', 'c');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  });

  test('điều hướng bằng bàn phím ArrowDown/ArrowUp/Home/End/Enter/Escape và bỏ qua disabled', async () => {
    const onChangeSpy = vi.fn();
    render(<ControlledSelect onChangeSpy={onChangeSpy} />);

    const trigger = screen.getByRole('combobox', { name: 'Chọn mục' });
    trigger.focus();

    // ArrowDown mở menu ở mục đang chọn (a)
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const optA = screen.getByRole('option', { name: 'Tùy chọn A' });
    const optC = screen.getByRole('option', { name: 'Tùy chọn C' });
    expect(trigger).toHaveAttribute('aria-activedescendant', optA.id);

    // ArrowDown tiếp theo bỏ qua 'b' (disabled) và nhảy sang 'c'
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger).toHaveAttribute('aria-activedescendant', optC.id);

    // ArrowUp quay ngược lại bỏ qua 'b' về 'a'
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(trigger).toHaveAttribute('aria-activedescendant', optA.id);

    // End nhảy tới mục cuối cùng (long)
    fireEvent.keyDown(trigger, { key: 'End' });
    const optLong = screen.getByRole('option', { name: /Ôn tập tổng hợp/i });
    expect(trigger).toHaveAttribute('aria-activedescendant', optLong.id);

    // Enter chọn mục long
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onChangeSpy).toHaveBeenCalledWith('long');
    expect(trigger.querySelector('.custom-select-value')).toHaveTextContent(/Ôn tập tổng hợp/i);
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());

    // Escape đóng menu và trả focus về trigger
    fireEvent.keyDown(trigger, { key: 'Home' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  test('click ngoài đóng menu', async () => {
    render(<ControlledSelect />);
    const trigger = screen.getByRole('combobox', { name: 'Chọn mục' });

    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('button', { name: 'Bên ngoài' }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  });

  test('hoạt động với label bao quanh và không đóng Modal cha khi nhấn Escape', async () => {
    const onCloseModal = vi.fn();
    function ModalDemo() {
      const [val, setVal] = useState('a');
      return (
        <Modal title="Hộp thoại thử" onClose={onCloseModal}>
          <label>
            Chương nguồn
            <Select value={val} onChange={setVal} options={OPTIONS} />
          </label>
        </Modal>
      );
    }
    render(<ModalDemo />);

    const trigger = screen.getByRole('combobox', { name: 'Chương nguồn' });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    // Escape lần 1 chỉ đóng Select menu, KHÔNG đóng Modal
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(onCloseModal).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Escape lần 2 mới đóng Modal
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCloseModal).toHaveBeenCalledTimes(1);
  });
});
