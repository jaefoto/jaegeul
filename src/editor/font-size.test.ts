import { describe, expect, it } from 'vitest';
import { parseFontSize, stepFontSize } from './font-size';

describe('font sizes accepted by both the screen and HWPX writer', () => {
  it.each([[1, 1], ['1.1', 1.1], [' 17.0 ', 17], [120, 120], [4096, 4096], [0.1 + 0.2 + 1, 1.3]])('accepts a finite tenth-point size %j', (input, expected) => {
    expect(parseFontSize(input)).toBe(expected);
  });
  it.each(['', ' ', '17pt', '0x10', NaN, Infinity, -1, 0, 0.9, 4096.1, 17.15])('rejects a size that cannot be entered and saved honestly: %j', input => {
    expect(parseFontSize(input)).toBeNull();
  });
  it.each([[17.1, 1, 18.1], [17.1, -1, 16.1], [1, -1, 1], [4096, 1, 4096], [4095.5, 1, 4096]])('steps %s by %s point without a floating point artifact', (current, direction, expected) => {
    expect(stepFontSize(current, direction as 1 | -1)).toBe(expected);
  });
});
