// Markdown to HTML for the Lapwing book, the way mdBook (pulldown-cmark) renders
// it: CommonMark blocks and inlines plus GFM tables and strikethrough, raw HTML
// passed through. It covers what the book uses, not every CommonMark corner.

const BLOCK_HTML = /^ {0,3}<\/?(video|source|iframe|[a-z][a-z0-9]*-[a-z0-9-]*|div|table|thead|tbody|tr|td|th|p|details|summary|figure|figcaption|center|h[1-6]|ul|ol|li|blockquote|pre|hr|section|aside|nav|audio|picture|img)(\s|\/?>|$)/i;
const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([*+-]|\d{1,9}[.)])( +|\t|$)/;
const DELIM_ROW = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

export function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const expandTabs = (line) => line.replace(/^[ \t]+/, (lead) => lead.replace(/\t/g, "    "));
const indentOf = (line) => line.match(/^ */)[0].length;
const blank = (line) => /^\s*$/.test(line);

export function renderMarkdown(source, options = {}) {
  const state = { ids: new Map(), headings: [], link: options.link || ((href) => href) };
  const lines = String(source).replace(/\r\n?/g, "\n").split("\n").map(expandTabs);
  return { html: blocks(lines, state, false), headings: state.headings };
}

function startsBlock(line, next) {
  return HEADING.test(line) || FENCE.test(line) || HR.test(line) || QUOTE.test(line) ||
    BLOCK_HTML.test(line) || isTableStart(line, next) || (ITEM.test(line) && !/^ {0,3}\d/.test(line) && !blank(line.replace(ITEM, ""))) ||
    /^ {0,3}1[.)]( +|\t)\S/.test(line);
}

function isTableStart(line, next) {
  return next !== undefined && line.includes("|") && DELIM_ROW.test(next) && next.includes("-") &&
    splitRow(line).length === splitRow(next).length;
}

// tight: list items render paragraphs without <p>.
function blocks(lines, state, tight) {
  let out = "";
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) { i++; continue; }

    let m;
    if ((m = line.match(FENCE))) {
      const fence = m[2];
      const lang = m[3];
      const body = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(lines[i])) {
        body.push(lines[i].slice(Math.min(m[1].length, indentOf(lines[i]))));
        i++;
      }
      i++;
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      out += `<pre><code${cls}>${escapeHtml(body.join("\n"))}${body.length ? "\n" : ""}</code></pre>\n`;
      continue;
    }
    if (indentOf(line) >= 4 && !tight) {
      const body = [];
      while (i < lines.length && (indentOf(lines[i]) >= 4 || blank(lines[i]))) body.push(lines[i++].slice(4));
      while (body.length && blank(body[body.length - 1])) body.pop();
      out += `<pre><code>${escapeHtml(body.join("\n"))}\n</code></pre>\n`;
      continue;
    }
    if ((m = line.match(HEADING))) {
      out += heading(m[1].length, m[2] || "", state);
      i++;
      continue;
    }
    if (HR.test(line)) { out += "<hr />\n"; i++; continue; }
    if (BLOCK_HTML.test(line)) {
      const body = [];
      while (i < lines.length && !blank(lines[i])) body.push(lines[i++]);
      out += body.join("\n") + "\n";
      continue;
    }
    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && !blank(lines[i])) {
        body.push(QUOTE.test(lines[i]) ? lines[i].replace(QUOTE, "") : lines[i]);
        i++;
      }
      out += `<blockquote>\n${blocks(body, state, false)}</blockquote>\n`;
      continue;
    }
    if (isTableStart(line, lines[i + 1])) {
      const rows = [];
      const align = splitRow(lines[i + 1]).map((cell) => {
        const left = cell.startsWith(":");
        const right = cell.endsWith(":");
        return left && right ? "center" : right ? "right" : left ? "left" : "";
      });
      const head = splitRow(line);
      i += 2;
      while (i < lines.length && !blank(lines[i]) && lines[i].includes("|") && !startsBlock(lines[i], lines[i + 1])) rows.push(splitRow(lines[i++]));
      const cell = (tag, text, col) => {
        const style = align[col] ? ` style="text-align: ${align[col]}"` : "";
        return `<${tag}${style}>${inline(text ?? "", state)}</${tag}>`;
      };
      out += "<div class=\"table-wrapper\"><table>\n<thead><tr>" + head.map((t, c) => cell("th", t, c)).join("") + "</tr></thead>\n";
      if (rows.length) {
        out += "<tbody>\n" + rows.map((r) => "<tr>" + align.map((_, c) => cell("td", r[c], c)).join("") + "</tr>\n").join("") + "</tbody>\n";
      }
      out += "</table>\n</div>\n";
      continue;
    }
    if (ITEM.test(line)) {
      const result = list(lines, i, state);
      out += result.html;
      i = result.end;
      continue;
    }

    const para = [line.trim()];
    i++;
    while (i < lines.length && !blank(lines[i]) && !startsBlock(lines[i], lines[i + 1])) para.push(lines[i++].trim());
    const text = inline(para.join("\n"), state);
    out += tight ? `${text}\n` : `<p>${text}</p>\n`;
  }
  return out;
}

function heading(level, raw, state) {
  const html = inline(raw.trim(), state);
  const text = html.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"");
  let id = "";
  for (const ch of text) {
    if (/[\p{L}\p{N}_-]/u.test(ch)) id += ch.toLowerCase();
    else if (/\s/.test(ch)) id += "-";
  }
  const seen = state.ids.get(id) || 0;
  state.ids.set(id, seen + 1);
  if (seen) id = `${id}-${seen}`;
  state.headings.push({ level, id, text });
  return `<h${level} id="${escapeHtml(id)}"><a class="header" href="#${escapeHtml(id)}">${html}</a></h${level}>\n`;
}

function list(lines, start, state) {
  const first = lines[start].match(ITEM);
  const ordered = /\d/.test(first[2]);
  const bullet = first[2].slice(-1);
  const items = [];
  let loose = false;
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(ITEM);
    if (!m || /\d/.test(m[2]) !== ordered || m[2].slice(-1) !== bullet) break;
    const markerWidth = m[1].length + m[2].length;
    const restFirst = lines[i].slice(m[0].length);
    const pad = m[3] === "" ? 1 : m[3].length > 4 ? 1 : m[3].length;
    const content = markerWidth + pad;
    const body = [m[3].length > 4 ? " ".repeat(m[3].length - 1) + restFirst : restFirst];
    i++;
    let sawBlank = false;
    while (i < lines.length) {
      const line = lines[i];
      if (blank(line)) {
        let j = i;
        while (j < lines.length && blank(lines[j])) j++;
        if (j < lines.length && indentOf(lines[j]) >= content) {
          for (; i < j; i++) body.push("");
          sawBlank = true;
          continue;
        }
        break;
      }
      if (indentOf(line) >= content) {
        if (sawBlank) loose = true;
        body.push(line.slice(content));
        i++;
        continue;
      }
      // Lazy continuation of the item's paragraph.
      if (!sawBlank && !ITEM.test(line) && !startsBlock(line, lines[i + 1])) {
        body.push(line.trim());
        i++;
        continue;
      }
      break;
    }
    items.push(body);
    if (i < lines.length && blank(lines[i])) {
      let j = i;
      while (j < lines.length && blank(lines[j])) j++;
      const next = lines[j] && lines[j].match(ITEM);
      if (next && /\d/.test(next[2]) === ordered && next[2].slice(-1) === bullet && next[1].length === first[1].length) {
        loose = true;
        i = j;
      } else break;
    }
  }
  const tag = ordered ? "ol" : "ul";
  const startNum = ordered ? parseInt(first[2], 10) : 1;
  const startAttr = ordered && startNum !== 1 ? ` start="${startNum}"` : "";
  const html = items.map((body) => `<li>${blocks(body, state, !loose).replace(/\n$/, "")}</li>\n`).join("");
  return { html: `<${tag}${startAttr}>\n${html}</${tag}>\n`, end: i };
}

// GFM splits cells before inlines: a pipe inside code still splits unless escaped.
function splitRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim());
}

// ---- Inlines ----

const PH = "\u0000";

function inline(text, state) {
  const saved = [];
  const keep = (html) => `${PH}${saved.push(html) - 1}${PH}`;
  let s = text;

  // Code spans first: nothing inside them is markdown.
  s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, ticks, body) => {
    let code = body.replace(/\n/g, " ");
    if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
    return keep(`<code>${escapeHtml(code)}</code>`);
  });
  s = s.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, (_, ch) => keep(escapeHtml(ch)));
  s = s.replace(/<(https?:\/\/[^\s<>]+)>/g, (_, url) => keep(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`));
  s = s.replace(/<\/?[A-Za-z][\w-]*(?:\s+[^<>]*?)?\s*\/?>|<!--[\s\S]*?-->/g, (tag) => keep(tag));

  // Links and images, innermost brackets first so link text may hold images.
  const linkRe = /(!?)\[([^\[\]]*)\]\(\s*<?([^\s)>]*)>?(?:\s+"([^"]*)")?\s*\)/;
  let m;
  while ((m = s.match(linkRe))) {
    const [all, bang, label, href, title] = m;
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    const html = bang
      ? `<img src="${escapeHtml(href)}" alt="${escapeHtml(restore(label, saved).replace(/<[^>]*>/g, ""))}"${titleAttr} />`
      : `<a href="${escapeHtml(state.link(href))}"${titleAttr}>${emphasis(label)}</a>`;
    s = s.slice(0, m.index) + keep(html) + s.slice(m.index + all.length);
  }

  s = emphasis(s);
  s = s.replace(/(?: {2,}|\\)\n/g, "<br />\n");
  return restore(s, saved);
}

function restore(s, saved) {
  let out = s;
  for (let pass = 0; pass < 4 && out.includes(PH); pass++) {
    out = out.replace(new RegExp(`${PH}(\\d+)${PH}`, "g"), (_, n) => saved[Number(n)]);
  }
  return out;
}

function emphasis(text) {
  // Escape what is left as plain text; keep real entities.
  let s = text.replace(/&(?!#?\w+;)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  s = s.replace(/\*\*(?=[^\s*])([\s\S]*?[^\s*])\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>");
  s = s.replace(/\*(?=[^\s*])([\s\S]*?[^\s*])\*/g, "<em>$1</em>");
  s = s.replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>");
  return s;
}
