// These are the existing HWPX writer's limits, not the reference application's maximum.
export const MIN_FONT_SIZE = 1;
export const MAX_FONT_SIZE = 4096;

export function parseFontSize(value: string | number): number | null {
  if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < MIN_FONT_SIZE || number > MAX_FONT_SIZE) return null;
  const tenth = Math.round(number * 10) / 10;
  return Math.abs(number - tenth) < 1e-8 ? tenth : null;
}

export function stepFontSize(current: number, direction: 1 | -1): number {
  const next = Math.round((current + direction) * 10) / 10;
  return Number.isFinite(next) ? Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, next)) : MIN_FONT_SIZE;
}
