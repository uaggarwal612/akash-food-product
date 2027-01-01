# Real Rusk (Akash Food Products)

Static B2B wholesale website for **Real Rusk** (Akash Food Products, Meerut, Est. 1986) with direct WhatsApp chat links.

## Structure

- `index.html` — Semantic static wholesale catalogue, AAHAR 2027 notice, company story, testimonials, FAQ, direct WhatsApp links, and factory contact footer.
- `styles.css` — Responsive burgundy, warm white, and gold theme (`#7F1D24`, `#FCFBF8`, `#C48E24`).
- `script.js` — `SITE_CONFIG` synchronization, mobile navigation toggle, Til Rusk `70g` / `175g` variant switcher, and `buildWhatsAppUrl` helper.
- `assets/` — Product photos, owner portraits, and brand SVG logo.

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
