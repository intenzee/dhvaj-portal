import { TOUCH_QUERY } from './use-is-phone';

/**
 * Opens a link that is known only after a request. Phones block a new window
 * opened that late and say nothing, so there the link opens in place: WhatsApp
 * and Office take it from there, and Back returns to the portal.
 */
export function openLate(
  url: string,
  go: (u: string) => void = (u) => window.location.assign(u),
): void {
  if (window.matchMedia?.(TOUCH_QUERY)?.matches) go(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}
