import { isValidName } from '../services/crypto';

/**
 * Escape text so it can be dropped into an HTML template string (as element
 * content or inside a quoted attribute) without being parsed as markup.
 * Prefer building the node and setting textContent; use this only where a
 * template is unavoidable.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Make an untrusted display name safe to keep and show: drop markup characters
 * (< >) and control characters and collapse whitespace. Same rules as the
 * nearby-announce cleaner in PR #3 (cleanDisplayName in discovery.ts), kept
 * here so QR / pasted-JSON imports do not depend on that PR.
 * Returns null if nothing usable is left.
 */
export function cleanDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return isValidName(cleaned) ? cleaned : null;
}
