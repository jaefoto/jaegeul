// OWPML lineSpacing value is integer % or HWPUNIT (100 per pt).
export const LINE_SPACING_TYPES = ['PERCENT', 'FIXED', 'BETWEEN_LINES', 'AT_LEAST'] as const;
export type LineSpacingType = typeof LINE_SPACING_TYPES[number];
export const isLineSpacingType = (value: unknown): value is LineSpacingType => LINE_SPACING_TYPES.includes(value as LineSpacingType);
// Application editing limit, not a claimed limit of the source application.
export const MAX_LINE_SPACING_PT = 4096;
export function validLineSpacing(type: unknown, value: unknown): value is number {
  if (!isLineSpacingType(type) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false;
  return type === 'PERCENT' ? Number.isInteger(value) && value <= 500
    : value <= MAX_LINE_SPACING_PT && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}
