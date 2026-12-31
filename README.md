## Opening Locally

Serve the directory over a local HTTP server:

```bash
python3 -m http.server 8080
```

Then visit `http://localhost:8080`.

## Running Tests

Requires Node.js 18+:

```bash
node tests/verify.mjs
node --test tests/quote.test.js
```

## Editable Placeholders Before Launch

Search for `[Placeholder]` across `index.html` and `script.js`:

2. **Ingredients & Nutrition (`index.html`):** Replace the per-product `[Placeholder]` ingredients and nutrition facts inside each `<details class="product-details">` block.