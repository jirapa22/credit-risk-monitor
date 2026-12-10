/**
 * Formatting utilities for metrics and statistical reports.
 */

/**
 * Formats a p-value for display.
 * Values < 0.0001 (including 0 or 0.00004) are formatted as '< 0.0001'.
 * Other values are formatted to 4 decimal places (e.g. 0.0898).
 * Missing/null/undefined returns 'N/A'.
 */
export function formatPValue(p: number | string | null | undefined): string {
  if (p === null || p === undefined || p === 'N/A' || p === '—' || p === '') {
    return 'N/A';
  }
  const num = typeof p === 'number' ? p : parseFloat(String(p));
  if (isNaN(num)) {
    return String(p);
  }
  if (num < 0.0001 || +num.toFixed(4) === 0) {
    return '< 0.0001';
  }
  return num.toFixed(4);
}

