// Trims a rendered page for a public repo: other scripts, styles, tracking
// attributes, hidden inputs and query strings are removed. JSON-LD and the
// product markup stay. keep (optional): keep only these parts of <body> (plus
// their ancestors), e.g. a search page's result cards.
export const trimPage = (page, keep) => page.evaluate((keep) => {
  const kept = keep ? [...document.querySelectorAll(keep)] : [];
  if (keep) {
    const prune = (el) => { for (const c of [...el.children]) { if (kept.includes(c)) continue; if (kept.some((k) => c.contains(k))) prune(c); else c.remove(); } };
    if (kept.length) prune(document.body);
  }
  const drop = 'script:not([type="application/ld+json"]), style, link:not([rel="canonical"]), noscript, svg, iframe, template, video, audio, canvas, object, embed, input[type="hidden"], nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';
  // A header or nav that holds the kept cards (a search overlay) stays.
  // Page-level header/nav/footer go; a card's own <footer> (often its price) stays.
  const structural = (e) => /^(NAV|HEADER|FOOTER)$/.test(e.tagName) || /^(navigation|banner|contentinfo)$/.test(e.getAttribute('role') ?? '');
  document.querySelectorAll(drop).forEach((e) => {
    if (kept.some((k) => e.contains(k)) || (structural(e) && kept.some((k) => k.contains(e)))) return;
    try { e.remove(); } catch {}
  }); // some pages mutate mid-capture
  document.querySelectorAll('meta').forEach((m) => {
    const k = m.getAttribute('property') || m.getAttribute('name') || m.getAttribute('itemprop') || m.getAttribute('charset') && 'charset';
    if (!k || !/^(og:|product:|description$|charset$|price|availability|priceCurrency)/i.test(k)) m.remove();
  });
  // data-* attributes that extractors and search readers select on.
  const keepData = /test|price|stock|avail|automation|sku|product|locator|ref|search|asin|component|cnstrc|type|index|cy|identifier|surface/i;
  for (const el of document.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const n = a.name;
      if (n === 'style' || n === 'srcset' || n === 'sizes' || n.startsWith('on') || n === 'nonce' || n === 'integrity' ||
          (n.startsWith('data-') && !keepData.test(n)) || (n.startsWith('data-') && a.value.length > 200)) el.removeAttribute(n);
    }
    for (const n of ['href', 'action']) {
      const v = el.getAttribute(n);
      if (v && n !== 'src' && !(el.tagName === 'LINK')) { try { const u = new URL(v, location.href); u.search = ''; u.hash = ''; el.setAttribute(n, u.href); } catch {} }
    }
  }
  // Links inside links can exist in a script-built page but not in parsed HTML:
  // re-parsing would split them and move card content around. Inner ones become spans.
  for (const inner of [...document.querySelectorAll('a a')]) {
    const span = document.createElement('span');
    for (const at of inner.attributes) if (at.name !== 'href') span.setAttribute(at.name, at.value);
    span.append(...inner.childNodes);
    inner.replaceWith(span);
  }
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
  const comments = []; while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.remove());
  return '<!DOCTYPE html>\n' + document.documentElement.outerHTML.replace(/\n\s*\n+/g, '\n');
}, keep);
