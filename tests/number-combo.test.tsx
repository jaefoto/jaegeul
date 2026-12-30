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
