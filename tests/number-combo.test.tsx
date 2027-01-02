import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NumberCombo } from '../src/components/NumberCombo';

afterEach(cleanup);

it('does not change the document when a rounded value is focused and blurred without editing', () => {
  const onChange = vi.fn();
  render(<NumberCombo label="줄 간격" value={19.3 * 72 / 96} unit="pt" precision={2} min={0} max={4096} step={0.01} choices={[12, 15]} onChange={onChange}/>);
  const field = screen.getByRole('spinbutton', { name: '줄 간격' });
  expect((field as HTMLInputElement).value).toBe('14.48');
  fireEvent.focus(field);
  fireEvent.blur(field);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: '14.5' } });
  fireEvent.blur(field);
  expect(onChange).toHaveBeenCalledExactlyOnceWith(14.5);
});

it('steps from the displayed precision so a valid hundredth is not rejected', () => {
  const onChange = vi.fn();
  render(<NumberCombo label="줄 간격" value={19.3 * 72 / 96} unit="pt" precision={2} min={0} max={4096} step={0.01} choices={[]} validate={value => Number(value.toFixed(2)) === value} onChange={onChange}/>);
  fireEvent.click(screen.getByRole('button', { name: '줄 간격 늘리기' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(14.49);
});

// 크기가 섞인 글을 선택하면 첫 글자의 값만 보인다. 목록에서 그 값을 골라도 선택 전체를 맞춰야 한다.
it('applies a list choice that is already shown', () => {
  const onChange = vi.fn();
  render(<NumberCombo label="글자 크기" value={10} unit="pt" min={1} max={100} step={1} choices={[10, 11]} onChange={onChange}/>);
  fireEvent.click(screen.getByRole('button', { name: '글자 크기 목록' }));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('option', { name: '10.0 pt' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(10);
});
