# Real Rusk (Akash Food Products)

Static B2B wholesale website for **Real Rusk** (Akash Food Products, Meerut, Est. 1986) with direct WhatsApp chat links.

## Structure

- `index.html` — Semantic static wholesale catalogue, AAHAR 2027 notice, company story, testimonials, FAQ, direct WhatsApp links, and factory contact footer, plus SEO meta tags, Open Graph/Twitter cards, and JSON-LD structured data.
- `styles.css` — Responsive burgundy, warm white, and gold theme (`#7F1D24`, `#FCFBF8`, `#C48E24`).
- `script.js` — `SITE_CONFIG` synchronization, mobile navigation toggle, Til Rusk `70g` / `175g` variant switcher, and `buildWhatsAppUrl` helper.
- `robots.txt` — Search engine crawl directive pointing to the XML sitemap.
- `sitemap.xml` — XML sitemap for `https://akashfoodproducts.com/`.
- `assets/` — Product photos, owner portraits, and brand SVG logo.

## Configuration & Mirroring

`SITE_CONFIG` in `script.js` updates runtime DOM elements via `syncConfigToDom()`, but `index.html` also includes static HTML fallbacks and an inline JSON-LD `<script type="application/ld+json">` block (business address, hours, `mapsUrl`, phone numbers, and all 6 SKUs) that `syncConfigToDom()` does not rewrite. When updating `SITE_CONFIG`, mirror those changes in `index.html` (both static text/links and JSON-LD); `tests/verify.mjs` cross-checks them against `SITE_CONFIG`.

## Local Preview & Tests

Requires Node.js 20+. Run all verification and unit tests with:

```bash
npm test
```

Or run the suites individually:

```bash
npm run test:verify
npm run test:unit
```
