/**
 * Change list 12 — web links in a chat message. A link to this portal opens in
 * place (its path); any other http(s) link opens in a new tab. Pure — tested.
 */
export type MessagePart =
  { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string; internal: boolean };

const URL_RE = /https?:\/\/[^\s<>"']+/g;
/** Trailing punctuation is the sentence's, not the link's. */
const TRAILING = /[.,;:!?)\]]+$/;

export function splitLinks(body: string, origin: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let last = 0;
  for (const m of body.matchAll(URL_RE)) {
    const raw = m[0];
    const url = raw.replace(TRAILING, '');
    const at = m.index ?? 0;
    if (at > last) parts.push({ kind: 'text', text: body.slice(last, at) });
    let internal = false;
    let href = url;
    try {
      const u = new URL(url);
      if (origin && u.origin === origin) {
        internal = true;
        href = `${u.pathname}${u.search}${u.hash}`;
      }
    } catch {
      parts.push({ kind: 'text', text: raw });
      last = at + raw.length;
      continue;
    }
    parts.push({ kind: 'link', text: url, href, internal });
    last = at + url.length;
  }
  if (last < body.length) parts.push({ kind: 'text', text: body.slice(last) });
  return parts;
}
