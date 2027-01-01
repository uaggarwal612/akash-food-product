const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SITE_CONFIG,
  sanitizeText,
  parsePhoneNumber,
  formatProductLabel,
  buildWhatsAppUrl
} = require("../script.js");

test("sanitizeText trims, strips control chars, and normalizes whitespace", () => {
  assert.equal(sanitizeText("  Akash\tFood\nProducts  "), "Akash Food Products");
  assert.equal(sanitizeText("Test\u0000\u0007Value"), "Test Value");
  assert.equal(sanitizeText(null), "");
  assert.equal(sanitizeText(undefined), "");
});

test("parsePhoneNumber normalizes and validates 10 to 15 digit phone numbers", () => {
  assert.deepEqual(parsePhoneNumber("+91 98972-43318"), {
    raw: "+91 98972-43318",
    digits: "919897243318",
    valid: true
  });
  assert.deepEqual(parsePhoneNumber("9876543210"), {
    raw: "9876543210",
    digits: "9876543210",
    valid: true
  });
  assert.equal(parsePhoneNumber("12345").valid, false);
  assert.equal(parsePhoneNumber("+91-abc-12345").valid, false);
});

test("formatProductLabel appends pack weight only when not already in name", () => {
  assert.equal(
    formatProductLabel({ id: "khus-khus", name: "Khus Khus Rusk", weight: "350g" }),
    "Khus Khus Rusk (350g)"
  );
  assert.equal(
    formatProductLabel({ id: "til-70", name: "Til Rusk 70g", weight: "70g" }),
    "Til Rusk 70g"
  );
  assert.equal(
    formatProductLabel({ id: "til-175", name: "Til Rusk 175g", weight: "175g" }),
    "Til Rusk 175g"
  );
  assert.equal(formatProductLabel(null, "custom-sku"), "custom-sku");
});

test("buildWhatsAppUrl returns general wholesale rates link when SKU is omitted or unknown", () => {
  for (const sku of ["", null, undefined, "unknown-sku"]) {
    const url = buildWhatsAppUrl(sku);
    assert.ok(url.startsWith(`https://wa.me/${SITE_CONFIG.whatsappNumber}?text=`));
    const decoded = decodeURIComponent(url.split("?text=")[1]);
    assert.equal(decoded, "Hi Real Rusk, please share your wholesale rusk rates.");
  }
});

test("buildWhatsAppUrl builds exact product enquiry URLs for all configured SKUs", () => {
  const expectedLabels = {
    "khus-khus": "Khus Khus Rusk (350g)",
    elaichi: "Elaichi Rusk (350g)",
    "til-70": "Til Rusk 70g",
    "til-175": "Til Rusk 175g",
    bun: "Gold Rusk (300g)",
    classic: "Classic Rusk (225g)"
  };

  for (const [skuId, label] of Object.entries(expectedLabels)) {
    const url = buildWhatsAppUrl(skuId, {
      ...SITE_CONFIG,
      whatsappNumber: "+91 98972-43318"
    });
    assert.ok(url.startsWith("https://wa.me/919897243318?text="));
    const decoded = decodeURIComponent(url.split("?text=")[1]);
    assert.equal(decoded, `Hi Real Rusk, please share wholesale rates for ${label}.`);
  }
});

test("buildWhatsAppUrl handles partial and null config safely", () => {
  const partialUrl = buildWhatsAppUrl("til-175", { whatsappNumber: "919812345678" });
  assert.ok(partialUrl.startsWith("https://wa.me/919812345678?text="));
  assert.equal(
    decodeURIComponent(partialUrl.split("?text=")[1]),
    "Hi Real Rusk, please share wholesale rates for Til Rusk 175g."
  );

  const defaultUrl = buildWhatsAppUrl("bun", null);
  assert.ok(defaultUrl.startsWith(`https://wa.me/${SITE_CONFIG.whatsappNumber}?text=`));
  assert.equal(
    decodeURIComponent(defaultUrl.split("?text=")[1]),
    "Hi Real Rusk, please share wholesale rates for Gold Rusk (300g)."
  );
});

test("buildWhatsAppUrl throws on empty or invalid configured whatsappNumber", () => {
  for (const bad of ["", "91XXXXXXXXXX", "9198000abc0000", "12345"]) {
    assert.throws(
      () => buildWhatsAppUrl("til-70", { ...SITE_CONFIG, whatsappNumber: bad }),
      /10 to 15 digits/
    );
  }
});
