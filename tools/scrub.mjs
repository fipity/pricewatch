// Text-level scrubbing for fixtures headed to a public repo. Used by
// capture-fixture.mjs, and by scrub-fixtures.mjs on pages saved by hand from a browser.
export function scrub(html) {
  return html
    // Location guessed from the server's IP ("Delivering to <suburb> <postcode>").
    .replace(/(Deliver(?:ing)? to\s+)[A-Z][A-Za-z' -]{1,40}?\s\d{4}\b/g, '$1Sydney 2000')
    // Chat widgets carry per-visit session ids in their config attributes.
    .replace(/<chat-messenger\b[\s\S]*?<\/chat-messenger>/g, '')
    .replace(/(&quot;|")(\w*session\w*)\1:\1[^&"]{8,}\1/gi, '$1$2$1:$1REDACTED$1')
    // Signed-in name ("Hello, Jane").
    .replace(/(Hello,\s+)(?!sign in)[A-Z][a-z]+/g, '$1Shopper');
}
