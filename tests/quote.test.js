const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SITE_CONFIG,
  sanitizeText,
  parsePhoneNumber,
  normalizeItems,
  validateQuoteForm,
  formatQuoteSummary,
  buildWhatsAppUrl
} = require("../script.js");

test("sanitizeText trims, strips control chars, and normalizes whitespace", () => {
  assert.equal(sanitizeText("  Akash\tFood\nProducts  "), "Akash Food Products");
  assert.equal(sanitizeText("Test\u0000\u0007Value"), "Test Value");
  assert.equal(sanitizeText(null), "");
  assert.equal(sanitizeText(undefined), "");
});

test("validateQuoteForm allows frictionless enquiry with just selected products and optional buyer info", () => {
  const result = validateQuoteForm({
    buyerType: "New Distributor",
    rusks: ["khus-khus", "til-175"],
    quantities: { "khus-khus": 3, "til-175": 5 }
  });

  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, {});
  assert.equal(result.normalized.buyerType, "New Distributor");
  assert.deepEqual(result.normalized.items, [
    { id: "khus-khus", boxes: 3 },
    { id: "til-175", boxes: 5 }
  ]);
});

test("validateQuoteForm rejects empty or invalid rusks selection", () => {
  for (const badInput of [null, undefined, {}, { rusks: [] }, { rusks: ["   "] }]) {
    const result = validateQuoteForm(badInput);
    assert.equal(result.valid, false);
    assert.ok(result.errors.rusks);
  }
});

test("formatQuoteSummary preserves exact Til 70g vs 175g weights and box counts without self-lecture", () => {
  const summary = formatQuoteSummary({
    buyerType: "Wholesaler / Bulk",
    firm: "Gupta Distributors",
    city: "Hapur",
    name: "Meera Gupta",
    rusks: ["til-70", "til-175", "bun"],
    quantities: { "til-70": 4, "til-175": 2, bun: 1 },
    message: "Please share Meerut dispatch schedule"
  });

  assert.match(summary, /Til Rusk 70g \(40 Packets \/ Box\): 4 boxes/);
  assert.match(summary, /Til Rusk 175g \(20 Packets \/ Box\): 2 boxes/);
  assert.match(summary, /Gold Rusk \(12 Packets \/ Box\): 1 box/);
  assert.match(summary, /Buyer Type: Wholesaler \/ Bulk/);
  assert.match(summary, /Firm \/ Shop: Gupta Distributors/);
  assert.match(summary, /City: Hapur/);
  assert.doesNotMatch(summary, /12714051000193/);
});

test("buildWhatsAppUrl creates a valid wa.me URL preserving Til 175g and box counts", () => {
  const url = buildWhatsAppUrl(
    {
      buyerType: "Retailer / Shop",
      city: "Muzaffarnagar",
      rusks: ["til-175", "elaichi"],
      quantities: { "til-175": 6, elaichi: 2 }
    },
    { ...SITE_CONFIG, whatsappNumber: "+91 98972-43318" }
  );

  assert.ok(url.startsWith("https://wa.me/919897243318?text="));
  const decoded = decodeURIComponent(url.split("?text=")[1]);
  assert.match(decoded, /Til Rusk 175g \(20 Packets \/ Box\): 6 boxes/);
  assert.match(decoded, /Elaichi Rusk \(20 Packets \/ Box\): 2 boxes/);
  assert.match(decoded, /City: Muzaffarnagar/);
});

test("formatQuoteSummary handles null/partial config and unknown IDs safely", () => {
  const partialSummary = formatQuoteSummary(
    { rusks: ["til-70", "til-70", "custom-pack"] },
    { whatsappNumber: "919812345678" }
  );
  assert.match(partialSummary, /Til Rusk 70g \(40 Packets \/ Box\): 1 box/);
  assert.match(partialSummary, /- custom-pack: 1 box/);
  assert.doesNotMatch(partialSummary, /undefined/);

  const nullSummary = formatQuoteSummary(null, null);
  assert.match(nullSummary, /Please share full product catalog & rates/);
});

test("buildWhatsAppUrl throws on empty or invalid configured whatsappNumber", () => {
  for (const bad of ["", "91XXXXXXXXXX", "9198000abc0000", "12345"]) {
    assert.throws(
      () => buildWhatsAppUrl({ rusks: ["til-70"] }, { ...SITE_CONFIG, whatsappNumber: bad }),
      /10 to 15 digits/
    );
  }
});

test("parsePhoneNumber and normalizeItems are exported and normalize inputs cleanly", () => {
  assert.deepEqual(parsePhoneNumber("+91 98972-43318"), {
    raw: "+91 98972-43318",
    digits: "919897243318",
    valid: true
  });
  assert.deepEqual(
    normalizeItems({
      rusks: ["til-175", "til-175", "khus-khus"],
      quantities: { "til-175": 4, "khus-khus": 1200 }
    }),
    [
      { id: "til-175", boxes: 4 },
      { id: "khus-khus", boxes: 999 }
    ]
  );
});
