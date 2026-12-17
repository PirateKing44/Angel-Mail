// Web addresses in the composer become links by themselves (pure, shared with the client, tested in
// test/autolink.test.ts): a typed address when Enter or Space follows it, a pasted one at once.
// Only addresses that plainly are one: starting with http(s):// or www. ("node.js" or "e.g." stay text).

export type FoundLink = { start: number; end: number; href: string };

// A host with a dot (or localhost), then anything up to the first space.
const ADDRESS = /^(?:https?:\/\/(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/?#][^\s<>"]*)?$/i;
const OPENERS = "([{<\"'“‘";
const TRAILING = ".,;:!?'\"’”";
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{", ">": "<" };

/** The link for an address: www. gets https://, the rest is kept as written. */
export function hrefFor(address: string): string {
  return /^www\./i.test(address) ? `https://${address}` : address;
}

// Sentence punctuation after an address isn't part of it ("see https://x.com."), nor is a closing
// bracket without its opener inside ("(https://x.com)"), while "…/Foo_(bar)" keeps its own.
function trimEnd(s: string): string {
  for (;;) {
    const last = s.slice(-1);
    if (last && TRAILING.includes(last)) s = s.slice(0, -1);
    else if (last in CLOSERS && count(s, CLOSERS[last]) < count(s, last)) s = s.slice(0, -1);
    else return s;
  }
}
const count = (s: string, ch: string) => s.split(ch).length - 1;

/** The address that ends the text before the cursor (trailing punctuation aside), if any. */
export function urlBefore(text: string): FoundLink | null {
  const word = /\S+$/.exec(text);
  if (!word) return null;
  let start = word.index;
  let token = word[0];
  while (token && OPENERS.includes(token[0])) (token = token.slice(1)), start++;
  const address = trimEnd(token);
  if (!ADDRESS.test(address)) return null;
  return { start, end: start + address.length, href: hrefFor(address) };
}

/** A paste that is one address and nothing else gives its link; anything else stays a plain paste. */
export function pastedLink(text: string): string | null {
  const s = text.trim();
  return s && !/\s/.test(s) && ADDRESS.test(s) ? hrefFor(s) : null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The HTML a pasted address goes in as: the address itself, linked. */
export function linkHtml(text: string, href: string): string {
  return `<a href="${esc(href)}">${esc(text.trim())}</a>`;
}
