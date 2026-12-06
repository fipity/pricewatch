// Text-level scrubbing for fixtures headed to a public repo. Used by
// capture-fixture.mjs, and by scrub-fixtures.mjs on pages saved by hand from a browser.

// Places a store picked from the server's IP: "your store" names, delivery
// suburbs and postcodes. Each pattern's first group is kept, the second is the
// place, which is then replaced everywhere it appears on the page.
const PLACES = [
  // Super Retail Group (BCF, Rebel, Supercheap Auto): "My store: BCF <suburb>".
  /(class="my-store-name">)([^<]{2,60})</g,
  // ...and the store list's "<store> (Your store)" / "(Nearest store with stock)" entry.
  /(class="store-name">\s*<span>)([^<]{2,60})<\/span>\s*<span class="your-store">/g,
  // Target: header location buttons ("Target <suburb>", "<suburb>, <postcode>").
  /(data-testid="htgi-location-link"[^>]*>)([^<]{2,60})</g,
  // Appliances Online: delivery suburb.
  /(class="suburb">)([^<]{2,60})</g,
  // IKEA: "In stock in IKEA <store>", "Click and collect at IKEA <store>".
  /(class="lower-funnel-fragments-link">IKEA )([^<]{2,40})</g,
  // ...and its search cards: "In stock at <store>".
  /(class="plp-status__label">(?:In stock|Out of stock|Low stock|Only a few left) at )([^<]{2,40})</g,
];

export function scrub(html) {
  const places = new Set();
  for (const re of PLACES) for (const m of html.matchAll(re)) places.add(m[2].trim());
  for (const p of [...places].sort((a, b) => b.length - a.length)) {
    if (p.length < 3) continue;
    html = html.split(p).join(/\d{4}/.test(p) ? 'Sydney, 2000' : 'Sydney');
    // Store-page links carry the same place as a slug: /stores/details/rebel-<suburb>.
    const slug = p.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (slug.length > 3) html = html.split(slug).join('sydney');
  }
  return html
    // Location guessed from the server's IP ("Delivering to <suburb> <postcode>").
    .replace(/(Deliver(?:ing)? to\s+)[A-Z][A-Za-z' -]{1,40}?\s\d{4}\b/g, '$1Sydney 2000')
    // Appliances Online: "<suburb> <STATE> <postcode>" span.
    .replace(/(class="postcode">(?:&nbsp;|\s)*)[A-Z]{2,3}\s\d{4}/g, '$1NSW 2000')
    // Myer: the postcode guessed for delivery and the store picker.
    .replace(/(data-automation="(?:delivery|store)-postcode">)\d{4}/g, '$12000')
    .replace(/(Delivery to <span[^>]*>)\d{4}/g, '$12000')
    // IKEA: "Home delivery to <postcode>".
    .replace(/(Home delivery to <a[^>]*>)\d{4}/g, '$12000')
    // Chat widgets carry per-visit session ids in their config attributes.
    .replace(/<chat-messenger\b[\s\S]*?<\/chat-messenger>/g, '')
    .replace(/(&quot;|")(\w*session\w*)\1:\1[^&"]{8,}\1/gi, '$1$2$1:$1REDACTED$1')
    // Signed-in name ("Hello, Jane").
    .replace(/(Hello,\s+)(?!sign in)[A-Z][a-z]+/g, '$1Shopper');
}
