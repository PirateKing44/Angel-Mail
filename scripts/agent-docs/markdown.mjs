// The Markdown the agent docs are written in, to HTML for angelmail.io/docs (roadmap DX.1). Pure, no
// packages, tested in test/agent-docs.test.ts. Only what docs/agents/*.md use: headings (with ids),
// paragraphs, lists (one level, "-" or "1."), fenced code, GitHub tables, "> " notes, rules, and inline
// code, bold, italics and links. Everything else is text, escaped. Links to another page's .md become
// the site's own address (`link`), so the same files read right on GitHub and on the site.

export const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// "Connect your agent" → "connect-your-agent": GitHub's way, so #anchors work in both places.
export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

const SAFE_URL = /^(https?:\/\/|mailto:|\/|#|\.\/|[a-z0-9_-]+(\.md)?(#[\w-]+)?$)/i;

// Inline text: code spans first (nothing inside them is touched), then links, bold, italics.
export function inline(text, link = (href) => href) {
  const out = [];
  let rest = String(text);
  while (rest.length) {
    const tick = rest.indexOf("`");
    if (tick === -1) {
      out.push(spans(rest, link));
      break;
    }
    const end = rest.indexOf("`", tick + 1);
    if (end === -1) {
      out.push(spans(rest, link));
      break;
    }
    out.push(spans(rest.slice(0, tick), link), `<code>${escapeHtml(rest.slice(tick + 1, end))}</code>`);
    rest = rest.slice(end + 1);
  }
  return out.join("");
}

function spans(text, link) {
  let s = escapeHtml(text);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
    const raw = href.replace(/&amp;/g, "&");
    if (!SAFE_URL.test(raw)) return label;
    const to = link(raw);
    const outside = /^https?:\/\//.test(to);
    return `<a href="${escapeHtml(to)}"${outside ? ' rel="noopener"' : ""}>${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
  return s;
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

// Markdown → { html, headings: [{ level, text, id }] }. `link` maps an href (see above).
export function render(md, { link } = {}) {
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n");
  const html = [];
  const headings = [];
  const used = new Map();
  const id = (text) => {
    const base = slugify(text) || "section";
    const n = used.get(base) || 0;
    used.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
  const inl = (t) => inline(t, link);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^<!--.*-->$/.test(line.trim())) {
      i++;
      continue;
    }
    const fence = line.match(/^```\s*([\w-]*)\s*$/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      const lang = fence[1] ? ` data-lang="${escapeHtml(fence[1])}"` : "";
      html.push(`<pre${lang}><code>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const text = h[2];
      const hid = id(text.replace(/`/g, ""));
      headings.push({ level, text: text.replace(/`/g, ""), id: hid });
      html.push(`<h${level} id="${hid}">${inl(text)}${level > 1 ? ` <a class="anchor" href="#${hid}" aria-label="Link to this section">#</a>` : ""}</h${level}>`);
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      html.push("<hr>");
      i++;
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      html.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inl(c)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${head.map((_, k) => `<td>${inl(r[k] ?? "")}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ""));
      html.push(`<aside class="note">${render(body.join("\n"), { link }).html}</aside>`);
      continue;
    }
    const bullet = /^(\s*)([-*]|\d+\.)\s+/;
    const bm = line.match(bullet);
    if (bm && bm[1].length < 2) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && lines[i].trim()) {
        const m = lines[i].match(bullet);
        if (m && m[1].length < 2) items.push(lines[i].replace(bullet, ""));
        else if (items.length) items[items.length - 1] += " " + lines[i].trim();
        else break;
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      html.push(`<${tag}>${items.map((t) => `<li>${inl(t)}</li>`).join("")}</${tag}>`);
      continue;
    }
    const para = [lines[i++].trim()];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|>|\s*\||[-*]\s|\d+\.\s)/.test(lines[i])) para.push(lines[i++].trim());
    html.push(`<p>${inl(para.join(" "))}</p>`);
  }
  return { html: html.join("\n"), headings };
}
