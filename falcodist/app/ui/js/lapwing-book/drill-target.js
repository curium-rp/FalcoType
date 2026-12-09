// Pure drill-link matching and lesson-heading resolution for the Lapwing book
// (js/lapwing-book/book.js). Uses a pre-order DOM walk so it runs identically
// in browsers and Node test fixtures.

export function drillFileFromAnchor(a, baseHref = location.href) {
  try {
    const href = a?.getAttribute?.("href");
    if (!href) return "";
    const base = new URL(baseHref);
    const url = new URL(href, base);
    const match = url.origin === base.origin && url.pathname.match(/\/practice\/([^/]+\.txt)$/);
    return match ? decodeURIComponent(match[1]) : "";
  } catch {
    return "";
  }
}

const isUsefulLinksHeading = (h) => !!h && h.textContent.trim().toLowerCase() === "useful links";
const isGenericPracticeHeading = (h) => /^(section\s+)?practice(\s+material)?\s*:?$/i.test(h.textContent.trim());
const headingLevel = (h) => Number(h.tagName.slice(1));
const hasExternalAnchor = (h) => [...h.querySelectorAll("a")].some((a) => !a.classList.contains("header"));

function collectNodes(root) {
  const headings = [];
  const anchors = [];
  const order = new Map();
  let seq = 0;
  const walk = (node) => {
    for (const child of node?.children || []) {
      order.set(child, ++seq);
      if (/^H[1-6]$/.test(child.tagName) && child.id) headings.push(child);
      if (child.tagName === "A" && child.getAttribute("href")) anchors.push(child);
      walk(child);
    }
  };
  walk(root);
  return { headings, anchors, order };
}

// Resolves a clicked drill link to the chapter section it belongs to (never
// "Useful links" or generic "Section practice" / "Practice material").
export function resolveDrillTarget(wrap, file, link, { fallbackTitle = "", baseHref = location.href } = {}) {
  const { headings, anchors, order } = collectNodes(wrap);
  const headingsBefore = (el) => {
    const pos = order.get(el) ?? Infinity;
    return headings.filter((h) => (order.get(h) ?? Infinity) < pos);
  };
  const h2Before = (el) => headingsBefore(el).filter((h) => h.tagName === "H2").pop();
  const h1 = headings.find((h) => h.tagName === "H1");
  const chapter = (h1?.textContent || fallbackTitle).split(":")[0].trim();

  let anchorLink = link;
  if (isUsefulLinksHeading(h2Before(link))) {
    const matches = anchors.filter(
      (a) => drillFileFromAnchor(a, baseHref) === file && !isUsefulLinksHeading(h2Before(a)),
    );
    anchorLink = matches.length ? matches[matches.length - 1] : null;
  }

  let targetHeading = null;
  let place = "";
  if (anchorLink) {
    const before = headingsBefore(anchorLink);
    const near = before[before.length - 1] || null;
    if (near && near !== h1 && (isGenericPracticeHeading(near) || hasExternalAnchor(near))) {
      const level = headingLevel(near);
      targetHeading = before.filter((h) => h !== h1 && headingLevel(h) < level).pop() || near;
    } else {
      targetHeading = near && near !== h1 ? near : null;
    }
    place = targetHeading ? targetHeading.textContent.trim() : "";
  } else {
    targetHeading = h2Before(link) || null;
    place = link.textContent.trim();
  }

  const label = !place
    ? chapter
    : chapter && place.toLowerCase().startsWith(chapter.toLowerCase())
      ? place
      : `${chapter} · ${place}`;

  return {
    section: targetHeading && targetHeading !== h1 ? targetHeading.id : "",
    label,
  };
}
