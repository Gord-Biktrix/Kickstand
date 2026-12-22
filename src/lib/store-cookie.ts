/**
 * The chosen store. Readable by the page (not httpOnly; it is only a store's slug, never trusted for access) so the
 * header can tell when another tab changed it. Was "ks_showroom", which was httpOnly.
 */
export const SHOWROOM_COOKIE = "ks_store";

/**
 * Whether a header drawn for `rendered` is out of date: the cookie now names another real store. Next.js keeps the
 * layout between page changes, so after a switch in another tab the header said Calgary over Saskatoon's pages, and
 * picking Calgary in the menu did nothing because it already said so (Cooper, 2026-12-22).
 */
export function headerIsStale(rendered: string, slugs: string[], documentCookie: string): boolean {
  const pair = documentCookie.split("; ").find((c) => c.startsWith(`${SHOWROOM_COOKIE}=`));
  const chosen = pair ? decodeURIComponent(pair.slice(SHOWROOM_COOKIE.length + 1)) : "";
  return chosen !== rendered && slugs.includes(chosen);
}
