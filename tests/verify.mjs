import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  SITE_CONFIG,
  validateQuoteForm,
  formatQuoteSummary,
  buildWhatsAppUrl
} = require("../script.js");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const INDEX_PATH = path.join(ROOT_DIR, "index.html");
const SCRIPT_PATH = path.join(ROOT_DIR, "script.js");
const ASSETS_DIR = path.join(ROOT_DIR, "assets");

const indexHtml = fs.readFileSync(INDEX_PATH, "utf8");
const scriptJs = fs.readFileSync(SCRIPT_PATH, "utf8");

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(`  ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(`  ${err instanceof Error ? err.message : String(err)}`);
  }
}

const OPEN_TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)\s*\/?>/g;
const ATTR_RE = /(?:^|\s)([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

function getBodyHtml(html) {
  const match = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return match ? match[1] : html;
}

function decodeBasicEntities(text) {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&middot;/gi, "·")
    .replace(/&ndash;/gi, "–");
}

function getVisibleText(html) {
  return decodeBasicEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(tag) {
  const attrs = new Map();
  const attrSource = tag.replace(/^<[^\s/>]+/, "").replace(/\s*\/?>$/, "");
  let match;
  ATTR_RE.lastIndex = 0;
  while ((match = ATTR_RE.exec(attrSource)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(name, value);
  }
  return attrs;
}

function getTags(html, tagName) {
  const target = tagName.toLowerCase();
  const tags = [];
  let match;
  OPEN_TAG_RE.lastIndex = 0;
  while ((match = OPEN_TAG_RE.exec(html)) !== null) {
    if (match[1].toLowerCase() === target) {
      tags.push(match[0]);
    }
  }
  return tags;
}

function getSingleAttr(tag, attrName) {
  const attrs = parseAttributes(tag);
  const key = attrName.toLowerCase();
  return attrs.has(key) ? attrs.get(key) : null;
}

function getAttributeValues(html, attrName) {
  const values = [];
  const key = attrName.toLowerCase();
  let match;
  OPEN_TAG_RE.lastIndex = 0;
  while ((match = OPEN_TAG_RE.exec(html)) !== null) {
    const attrs = parseAttributes(match[0]);
    if (attrs.has(key)) {
      values.push(attrs.get(key));
    }
  }
  return values;
}

function getTagElements(html, tagName) {
  const openRe = new RegExp(`<${tagName}(?=[\\s>])(?:[^>"']|"[^"]*"|'[^']*')*>`, "gi");
  const closeRe = new RegExp(`</${tagName}\\s*>`, "gi");
  const tokenRe = new RegExp(`${openRe.source}|${closeRe.source}`, "gi");
  const elements = [];
  const stack = [];
  let match;

  while ((match = tokenRe.exec(html)) !== null) {
    const token = match[0];
    if (token.startsWith("</")) {
      const start = stack.pop();
      if (start !== undefined) {
        elements.push(html.slice(start, match.index + token.length));
      }
    } else {
      stack.push(match.index);
    }
  }
  return elements;
}

function isExternalUrl(value) {
  return /^(https?:)?\/\//i.test(value.trim());
}

function isNonFileScheme(value) {
  return /^(mailto|tel|data|blob|javascript):/i.test(value.trim());
}

function isLocalResourceTarget(value) {
  const trimmed = value.trim();
  return (
    trimmed !== "" &&
    !isExternalUrl(trimmed) &&
    !trimmed.startsWith("#") &&
    !isNonFileScheme(trimmed)
  );
}

function resolveLocalTarget(rawTarget) {
  const cleanTarget = rawTarget.split(/[?#]/)[0].trim();
  const normalizedTarget = cleanTarget.replace(/^\/+/, "");
  const resolved = path.resolve(ROOT_DIR, normalizedTarget);
  assert.ok(
    resolved === ROOT_DIR || resolved.startsWith(ROOT_DIR + path.sep),
    `Local target escapes project root: ${rawTarget}`
  );
  return resolved;
}

function validateSvgXml(content, relPath) {
  const stripped = content
    .replace(/^\uFEFF/, "")
    .replace(/<\?xml[\s\S]*?\?>/i, "")
    .replace(/<!DOCTYPE[\s\S]*?>/i, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");

  assert.ok(!/<!--|<!\[CDATA\[/.test(stripped), `Unclosed comment or CDATA in ${relPath}`);
  assert.ok(
    !/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(stripped),
    `Unescaped '&' in ${relPath}`
  );

  const xmlTagRe = /<\/?([a-zA-Z_][\w.:-]*)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)\s*(\/?)>/g;
  const stack = [];
  let rootTag = null;
  let rootCount = 0;
  let lastIndex = 0;
  let match;

  while ((match = xmlTagRe.exec(stripped)) !== null) {
    const between = stripped.slice(lastIndex, match.index);
    if (stack.length === 0) {
      assert.equal(between.trim(), "", `Unexpected content outside root <svg> in ${relPath}`);
    }
    assert.ok(!between.includes("<") && !between.includes(">"), `Malformed tag syntax in ${relPath}`);
    lastIndex = xmlTagRe.lastIndex;

    const rawTag = match[0];
    const tagName = match[1];
    const selfClosing = match[3] === "/";

    if (rawTag.startsWith("</")) {
      const expected = stack.pop();
      assert.equal(expected, tagName, `Mismatched XML closing tag </${tagName}> in ${relPath}`);
    } else {
      if (stack.length === 0) {
        rootCount += 1;
        rootTag = rawTag;
        assert.equal(tagName, "svg", `Root element must be <svg> in ${relPath}, found <${tagName}>`);
      }
      if (!selfClosing) {
        stack.push(tagName);
      }
    }
  }

  assert.equal(stripped.slice(lastIndex).trim(), "", `Trailing content outside <svg> in ${relPath}`);
  assert.equal(rootCount, 1, `Expected exactly one root <svg> element in ${relPath}`);
  assert.equal(stack.length, 0, `Unclosed XML tags in ${relPath}: ${stack.join(", ")}`);

  const attrs = parseAttributes(rootTag);
  assert.equal(
    attrs.get("xmlns"),
    "http://www.w3.org/2000/svg",
    `SVG missing xmlns="http://www.w3.org/2000/svg": ${relPath}`
  );
  const viewBox = attrs.get("viewbox");
  assert.ok(viewBox, `SVG missing viewBox: ${relPath}`);
  const vbMatch = viewBox.match(
    /^\s*([-+]?(?:\d+\.?\d*|\.\d+))[\s,]+([-+]?(?:\d+\.?\d*|\.\d+))[\s,]+([-+]?(?:\d+\.?\d*|\.\d+))[\s,]+([-+]?(?:\d+\.?\d*|\.\d+))\s*$/
  );
  assert.ok(vbMatch, `Invalid viewBox "${viewBox}" in ${relPath}`);
  assert.ok(Number(vbMatch[3]) > 0 && Number(vbMatch[4]) > 0, `viewBox width/height must be > 0 in ${relPath}`);
}

const cleanHtml = stripHtmlComments(indexHtml);
const bodyHtml = getBodyHtml(cleanHtml);

// 1. Local files & SVGs
check("All local src and href targets in index.html exist and are non-empty", () => {
  const targets = [
    ...getAttributeValues(cleanHtml, "src"),
    ...getAttributeValues(cleanHtml, "href")
  ].filter(isLocalResourceTarget);

  assert.ok(targets.length > 0, "Expected at least one local src/href target in index.html");

  for (const rawTarget of targets) {
    const resolved = resolveLocalTarget(rawTarget);
    assert.ok(fs.existsSync(resolved), `Missing local target: ${rawTarget}`);
    const stat = fs.statSync(resolved);
    assert.ok(stat.isFile() && stat.size > 0, `Local target is empty or not a file: ${rawTarget}`);
  }
});

check("All referenced SVGs and assets/*.svg files are valid XML SVGs with xmlns and viewBox", () => {
  const referencedSvgs = [
    ...getAttributeValues(cleanHtml, "src"),
    ...getAttributeValues(cleanHtml, "href")
  ]
    .filter(isLocalResourceTarget)
    .map((target) => target.split(/[?#]/)[0])
    .filter((target) => target.toLowerCase().endsWith(".svg"))
    .map((target) => resolveLocalTarget(target));

  const assetSvgs = fs
    .readdirSync(ASSETS_DIR)
    .filter((name) => name.toLowerCase().endsWith(".svg"))
    .map((name) => path.join(ASSETS_DIR, name));

  const allSvgs = Array.from(new Set([...referencedSvgs, ...assetSvgs]));

  for (const svgPath of allSvgs) {
    const relPath = path.relative(ROOT_DIR, svgPath);
    assert.ok(fs.existsSync(svgPath), `Missing SVG file: ${relPath}`);
    const stat = fs.statSync(svgPath);
    assert.ok(stat.isFile() && stat.size > 0, `SVG file is empty: ${relPath}`);
    validateSvgXml(fs.readFileSync(svgPath, "utf8"), relPath);
  }
});

// 2. Required sections, brand strings, 4 rusks, and dietary/cert badges
check("Required HTML landmarks and section IDs are present in index.html body", () => {
  for (const tag of ["header", "nav", "footer"]) {
    assert.ok(getTags(bodyHtml, tag).length > 0, `index.html missing <${tag}> landmark`);
  }

  const mainTags = getTags(bodyHtml, "main");
  assert.ok(
    mainTags.some((tag) => getSingleAttr(tag, "id") === "main-content"),
    'index.html missing <main> with id="main-content"'
  );

  const formTags = getTags(bodyHtml, "form");
  assert.ok(
    formTags.some((tag) => getSingleAttr(tag, "id") === "quote-form"),
    'index.html missing <form> with id="quote-form"'
  );

  const bodyIds = new Set(getAttributeValues(bodyHtml, "id").map((id) => id.trim()));
  for (const requiredId of [
    "top",
    "our-rusks",
    "our-story",
    "testimonials",
    "faq",
    "request-quote",
    "contact",
    "quote-phone",
    "quote-consent",
    "send-otp-btn",
    "otp-step",
    "quote-otp",
    "verify-otp-btn",
    "verified-step",
    "send-verified-btn",
    "manual-whatsapp-btn"
  ]) {
    assert.ok(bodyIds.has(requiredId), `index.html missing required id="${requiredId}"`);
  }
});

check("Brand strings and dietary/certification badges are present in visible body text", () => {
  const visibleText = getVisibleText(bodyHtml);
  for (const text of [
    "Real Rusk",
    "Akash Food Products",
    "1986",
    "B 18 Udyog Puram, Meerut, 250002",
    "100% Veg",
    "No Eggs",
    "No Preservatives",
    "Contains Milk",
    "Made in India",
    "Pan-India",
    "12714051000193",
    "+91 98972 43318",
    "+91 98970 02868",
    "Sushil Aggarwal",
    "Rajeev Aggarwal",
    "AAHAR 2027",
    "Bharat Mandapam",
    "3-month shelf life",
    "within 3 working days",
    "replacement",
    "Ingredients:",
    "Nutrition"
  ]) {
    assert.ok(visibleText.includes(text), `Visible body text missing required string: ${text}`);
  }
});

check("All 5 product cards and 6 selectable SKUs match SITE_CONFIG.products, and quote form omits SKU fieldset", () => {
  const expectedCards = [
    { id: "khus-khus", name: "Khus Khus Rusk" },
    { id: "elaichi", name: "Elaichi Rusk" },
    { id: "til", name: "Til Rusk" },
    { id: "bun", name: "Gold Rusk" },
    { id: "classic", name: "Classic Rusk" }
  ];

  const expectedSkus = [
    { id: "khus-khus", name: "Khus Khus Rusk" },
    { id: "elaichi", name: "Elaichi Rusk" },
    { id: "til-70", name: "Til Rusk 70g" },
    { id: "til-175", name: "Til Rusk 175g" },
    { id: "bun", name: "Gold Rusk" },
    { id: "classic", name: "Classic Rusk" }
  ];

  const productCards = getTagElements(bodyHtml, "article").filter((el) => {
    const openTag = getTags(el, "article")[0] || "";
    return (getSingleAttr(openTag, "class") || "").split(/\s+/).includes("product-card");
  });
  assert.equal(productCards.length, expectedCards.length, "Expected 5 product cards in index.html");

  const cardSkuIds = new Set();
  for (const cardDef of expectedCards) {
    const card = productCards.find((el) => {
      const openTag = getTags(el, "article")[0] || "";
      return getSingleAttr(openTag, "data-product-id") === cardDef.id;
    });
    assert.ok(card, `Product card missing for data-product-id="${cardDef.id}"`);

    const titleEl = getTagElements(card, "h3").find((el) => {
      const openTag = getTags(el, "h3")[0] || "";
      return (getSingleAttr(openTag, "class") || "").split(/\s+/).includes("product-title");
    });
    assert.ok(titleEl && getVisibleText(titleEl) === cardDef.name, `Product card title mismatch for ${cardDef.id}`);

    const selectBtn = getTags(card, "button").find((tag) =>
      (getSingleAttr(tag, "class") || "").split(/\s+/).includes("js-select-sku")
    );
    assert.ok(selectBtn, `Select button missing for card ${cardDef.id}`);

    for (const btnTag of getTags(card, "button")) {
      const skuId = getSingleAttr(btnTag, "data-sku-id");
      if (skuId) cardSkuIds.add(skuId);
    }
  }

  // Verify old form SKU fieldset and steppers are removed, and remaining labels are renumbered cleanly
  const fieldsetEl = getTagElements(bodyHtml, "fieldset").find((el) => {
    const openTag = getTags(el, "fieldset")[0] || "";
    return getSingleAttr(openTag, "id") === "rusks-fieldset";
  });
  assert.equal(fieldsetEl, undefined, "#rusks-fieldset must be removed from index.html");
  assert.ok(!bodyHtml.includes("qty-stepper"), ".qty-stepper must be removed from index.html");
  assert.ok(
    !getVisibleText(bodyHtml).includes("Select Products & Box Quantity"),
    '"Select Products & Box Quantity" must be removed from index.html'
  );

  const labelTexts = getTagElements(bodyHtml, "label").map((el) => getVisibleText(el));
  for (const requiredLabel of [
    "1. Inquiry Type",
    "2. Your WhatsApp Number",
    "3. Enter 6-Digit WhatsApp Code"
  ]) {
    assert.ok(
      labelTexts.some((t) => t.includes(requiredLabel)),
      `index.html missing form label "${requiredLabel}"`
    );
  }

  assert.ok(Array.isArray(SITE_CONFIG.products), "SITE_CONFIG.products must be an array");
  const configById = new Map(SITE_CONFIG.products.map((p) => [p.id, p.name]));

  for (const sku of expectedSkus) {
    assert.ok(cardSkuIds.has(sku.id), `Product card button missing data-sku-id="${sku.id}"`);
    assert.equal(configById.get(sku.id), sku.name, `SITE_CONFIG.products mismatch for ${sku.id}`);
  }
});

// 3. Links & accessibility hygiene
check("No dead href='', href='#', duplicate IDs, or unsafe links; internal #anchors resolve", () => {
  const rawIds = getAttributeValues(cleanHtml, "id").map((id) => id.trim());
  const allIds = new Set();
  for (const id of rawIds) {
    assert.ok(id.length > 0, "Found empty id attribute in index.html");
    assert.ok(!allIds.has(id), `Duplicate id="${id}" in index.html`);
    allIds.add(id);
  }

  const allHrefs = getAttributeValues(cleanHtml, "href");
  assert.ok(allHrefs.length > 0, "Expected href attributes in index.html");

  for (const href of allHrefs) {
    const trimmed = href.trim();
    assert.notEqual(trimmed, "", "Found empty href='' in index.html");
    assert.notEqual(trimmed, "#", "Found dead href='#' in index.html");
    assert.ok(!/^javascript:/i.test(trimmed), `Unsafe javascript: href found: ${trimmed}`);
  }

  for (const tag of getTags(cleanHtml, "a")) {
    const href = getSingleAttr(tag, "href");
    assert.notEqual(href, null, `Anchor tag missing href: ${tag}`);
    const trimmed = href.trim();
    if (trimmed.startsWith("#")) {
      const targetId = decodeURIComponent(trimmed.slice(1));
      assert.ok(targetId.length > 0, `Dead '#' anchor in tag: ${tag}`);
      assert.ok(allIds.has(targetId), `Internal anchor #${targetId} does not match any id in index.html`);
    }
  }
});

check("Every <img> tag has alt (and non-logo content images have non-empty alt)", () => {
  const imgTags = getTags(bodyHtml, "img");
  assert.ok(imgTags.length > 0, "Expected at least one <img> tag in index.html");

  for (const tag of imgTags) {
    const alt = getSingleAttr(tag, "alt");
    assert.notEqual(alt, null, `<img> tag missing alt attribute: ${tag}`);
    const classes = (getSingleAttr(tag, "class") || "").split(/\s+/);
    if (!classes.includes("brand-logo")) {
      assert.ok(alt.trim().length > 0, `Content <img> tag has empty alt: ${tag}`);
    }
  }
});

function createMockElement(tagName, attrs = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const listeners = new Map();
  const classSet = new Set((attrMap.get("class") || "").split(/\s+/).filter(Boolean));
  const el = {
    tagName: tagName.toUpperCase(),
    textContent: "",
    value: attrMap.get("value") || "",
    checked: attrMap.has("checked"),
    children: [],
    style: {},
    elements: {},
    classList: {
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      contains: (c) => classSet.has(c),
      toggle: (c, force) => (force === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : force ? classSet.add(c) : classSet.delete(c))
    },
    get className() {
      return Array.from(classSet).join(" ");
    },
    set className(val) {
      classSet.clear();
      String(val).split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
    },
    getAttribute: (name) => (attrMap.has(name.toLowerCase()) ? attrMap.get(name.toLowerCase()) : null),
    setAttribute: (name, val) => attrMap.set(name.toLowerCase(), String(val)),
    removeAttribute: (name) => attrMap.delete(name.toLowerCase()),
    appendChild: (child) => {
      el.children.push(child);
      return child;
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent: (event) => {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    closest: () => null,
    focus: () => {}
  };
  for (const prop of ["href", "target", "rel"]) {
    Object.defineProperty(el, prop, {
      get: () => el.getAttribute(prop) || "",
      set: (val) => el.setAttribute(prop, val)
    });
  }
  return el;
}

check("External links in index.html and runtime script.js enforce rel='noopener noreferrer'", () => {
  for (const tag of getTags(cleanHtml, "a")) {
    const href = getSingleAttr(tag, "href") || "";
    if (isExternalUrl(href)) {
      const rel = (getSingleAttr(tag, "rel") || "").toLowerCase().split(/\s+/).filter(Boolean);
      assert.ok(
        rel.includes("noopener") && rel.includes("noreferrer"),
        `External <a> missing rel="noopener noreferrer": ${tag}`
      );
    }
  }

  // Execute script.js in a minimal DOM sandbox to verify manual WhatsApp fallback & OTP UI wiring
  const formStatus = createMockElement("div", { id: "form-status" });
  const phoneInput = createMockElement("input", { id: "quote-phone", value: "+91 98972 43318" });
  const consentInput = createMockElement("input", { id: "quote-consent", type: "checkbox" });
  consentInput.checked = true;
  const sendOtpBtn = createMockElement("button", { id: "send-otp-btn" });
  const otpStep = createMockElement("div", { id: "otp-step" });
  const otpMeta = createMockElement("p", { id: "otp-meta" });
  const otpInput = createMockElement("input", { id: "quote-otp" });
  const verifyOtpBtn = createMockElement("button", { id: "verify-otp-btn" });
  const verifiedStep = createMockElement("div", { id: "verified-step" });
  const sendVerifiedBtn = createMockElement("button", { id: "send-verified-btn" });
  const manualWhatsappBtn = createMockElement("button", { id: "manual-whatsapp-btn" });

  const quoteForm = createMockElement("form", { id: "quote-form" });
  quoteForm.elements = {
    buyerType: createMockElement("select", { value: "Wholesaler / Bulk" }),
    name: createMockElement("input", { value: "" }),
    firm: createMockElement("input"),
    city: createMockElement("input"),
    message: createMockElement("textarea")
  };
  quoteForm.elements.buyerType.value = "Wholesaler / Bulk";
  quoteForm.elements.firm.value = "Sharma Traders";
  quoteForm.elements.city.value = "Meerut";

  const byId = new Map([
    ["quote-form", quoteForm],
    ["form-status", formStatus],
    ["quote-phone", phoneInput],
    ["quote-consent", consentInput],
    ["send-otp-btn", sendOtpBtn],
    ["otp-step", otpStep],
    ["otp-meta", otpMeta],
    ["quote-otp", otpInput],
    ["verify-otp-btn", verifyOtpBtn],
    ["verified-step", verifiedStep],
    ["send-verified-btn", sendVerifiedBtn],
    ["manual-whatsapp-btn", manualWhatsappBtn]
  ]);
  const docListeners = new Map();
  const openCalls = [];

  const mockDocument = {
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: text }),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };
  const mockWindow = {
    open: (url, target, features) => openCalls.push({ url, target, features })
  };

  const context = vm.createContext({
    document: mockDocument,
    window: mockWindow,
    URLSearchParams,
    encodeURIComponent,
    Map,
    Set,
    Array,
    String,
    Date,
    Math,
    Number,
    Boolean,
    JSON
  });

  vm.runInContext(scriptJs, context);
  for (const fn of docListeners.get("DOMContentLoaded") || []) fn();

  // Verify manual fallback button works with no selected SKUs, sets target=_blank, rel=noopener noreferrer
  manualWhatsappBtn.dispatchEvent({ type: "click" });
  assert.equal(openCalls.length, 1);
  assert.ok(openCalls[0].url.startsWith("https://wa.me/"));
  const decodedOpenUrl = decodeURIComponent(openCalls[0].url.split("?text=")[1]);
  assert.match(decodedOpenUrl, /Please share full product catalog & rates/);
  assert.equal(openCalls[0].target, "_blank");
  const openFeatures = String(openCalls[0].features || "").toLowerCase().split(/[\s,]+/);
  assert.ok(openFeatures.includes("noopener") && openFeatures.includes("noreferrer"));

  const fallbackLink = formStatus.children.find((child) => child.tagName === "A");
  assert.ok(fallbackLink, "Manual fallback did not append WhatsApp link to #form-status");
  assert.equal(fallbackLink.getAttribute("href"), openCalls[0].url);
  assert.equal(fallbackLink.getAttribute("target"), "_blank");
  const fallbackRel = (fallbackLink.getAttribute("rel") || "").toLowerCase().split(/\s+/);
  assert.ok(fallbackRel.includes("noopener") && fallbackRel.includes("noreferrer"));
});

// 4. Core JS quote-builder & validation logic
check("validateQuoteForm accepts empty or omitted rusks inputs without errors", () => {
  for (const input of [null, undefined, "til", 42, { rusks: [] }, { rusks: ["  ", "\t"] }]) {
    const res = validateQuoteForm(input);
    assert.equal(res.valid, true);
    assert.deepEqual(res.errors, {});
    assert.deepEqual(res.normalized.items, []);
  }
});

check("formatQuoteSummary preserves Til 70g vs 175g, optional quantities, and handles null/empty defaults", () => {
  const summary = formatQuoteSummary({
    buyerType: "New Distributor",
    firm: "Verma Agencies",
    city: "Meerut",
    rusks: ["khus-khus", "til-70", "til-175", "til-70", "bun", "custom-pack"],
    quantities: { "khus-khus": 2, "til-70": 4, "til-175": 3, bun: 1 }
  });

  assert.match(summary, /Khus Khus Rusk \(350g\): 2 boxes/);
  assert.match(summary, /Til Rusk 70g: 4 boxes/);
  assert.match(summary, /Til Rusk 175g: 3 boxes/);
  assert.match(summary, /Gold Rusk \(300g\): 1 box/);
  assert.match(summary, /- custom-pack$/m);
  assert.ok(!summary.includes("custom-pack: 1 box"));
  assert.match(summary, /Buyer Type: New Distributor/);

  // Quick-picks with quantities: {} must not fabricate ": 1 box"
  const quickPickSummary = formatQuoteSummary({
    buyerType: "Retailer / Shop",
    rusks: ["khus-khus", "til-70"],
    quantities: {}
  });
  assert.match(quickPickSummary, /- Khus Khus Rusk \(350g\)$/m);
  assert.match(quickPickSummary, /- Til Rusk 70g$/m);
  assert.ok(!quickPickSummary.includes("1 box"));

  // Omitted rusks with non-empty quantities must match backend ("Full catalog")
  const omittedRusksSummary = formatQuoteSummary({
    rusks: undefined,
    quantities: { "til-175": 5 }
  });
  assert.match(omittedRusksSummary, /Please share full product catalog & rates/);
  assert.deepEqual(
    validateQuoteForm({ rusks: undefined, quantities: { "til-175": 5 } }).normalized.items,
    []
  );

  const nullSummary = formatQuoteSummary(null, null);
  assert.match(nullSummary, /Please share full product catalog & rates/);
});

check("buildWhatsAppUrl safely encodes URLs and throws on invalid whatsappNumber", () => {
  const payload = {
    buyerType: "Wholesaler / Bulk",
    name: 'A & B? #1 = "Test" \'Quote\'',
    firm: "Rusk & Co.\tMeerut\nTraders",
    city: "Meerut + NCR",
    rusks: ["khus-khus", "elaichi", "til-175", "bun"],
    quantities: { "khus-khus": 5, elaichi: 2, "til-175": 10, bun: 1 },
    message: "Rate? #wholesale & GST=5%\tPlease reply\nASAP"
  };

  const url = buildWhatsAppUrl(payload, SITE_CONFIG);
  const parsed = new URL(url);

  assert.equal(parsed.origin, "https://wa.me");
  assert.equal(parsed.pathname, `/${SITE_CONFIG.whatsappNumber}`);
  assert.equal(parsed.hash, "");
  assert.deepEqual(Array.from(parsed.searchParams.keys()), ["text"]);

  const decodedText = parsed.searchParams.get("text");
  assert.equal(decodedText, formatQuoteSummary(payload, SITE_CONFIG));
  assert.ok(decodedText.includes('A & B? #1 = "Test" \'Quote\''));
  assert.ok(decodedText.includes("Rusk & Co. Meerut Traders"));
  assert.ok(decodedText.includes("Meerut + NCR"));
  assert.ok(decodedText.includes("Til Rusk 175g: 10 boxes"));
  assert.ok(decodedText.includes("Rate? #wholesale & GST=5% Please reply ASAP"));

  for (const badNumber of ["", "91XXXXXXXXXX", "12345"]) {
    assert.throws(
      () => buildWhatsAppUrl(payload, { ...SITE_CONFIG, whatsappNumber: badNumber }),
      /10 to 15 digits/
    );
  }
});

// 5. WhatsApp number field, consent, OTP UI states & manual fallback
check("index.html renders WhatsApp phone, consent, hidden OTP/verified steps, and manual fallback", () => {
  const inputTags = getTags(bodyHtml, "input");
  const phoneTag = inputTags.find((t) => getSingleAttr(t, "id") === "quote-phone");
  assert.ok(phoneTag, "Missing #quote-phone input");
  assert.equal(getSingleAttr(phoneTag, "type"), "tel");

  const consentTag = inputTags.find((t) => getSingleAttr(t, "id") === "quote-consent");
  assert.ok(consentTag, "Missing #quote-consent input");
  assert.equal(getSingleAttr(consentTag, "type"), "checkbox");

  const otpInputTag = inputTags.find((t) => getSingleAttr(t, "id") === "quote-otp");
  assert.ok(otpInputTag, "Missing #quote-otp input");
  assert.equal(getSingleAttr(otpInputTag, "maxlength"), "6");

  const divTags = getTags(bodyHtml, "div");
  const otpStepTag = divTags.find((t) => getSingleAttr(t, "id") === "otp-step");
  const verifiedStepTag = divTags.find((t) => getSingleAttr(t, "id") === "verified-step");
  assert.ok(otpStepTag && getSingleAttr(otpStepTag, "hidden") !== null, "#otp-step must start hidden");
  assert.ok(verifiedStepTag && getSingleAttr(verifiedStepTag, "hidden") !== null, "#verified-step must start hidden");

  const bodyIds = new Set(getAttributeValues(bodyHtml, "id").map((id) => id.trim()));
  for (const id of ["error-phone", "error-consent", "error-otp", "otp-meta", "manual-whatsapp-btn"]) {
    assert.ok(bodyIds.has(id), `index.html missing id="${id}"`);
  }
});

await checkAsync("Runtime WhatsApp phone validation, consent check, OTP UI states, and manual fallback", async () => {
  const formStatus = createMockElement("div", { id: "form-status" });
  const errorPhone = createMockElement("p", { id: "error-phone" });
  const errorConsent = createMockElement("p", { id: "error-consent" });
  const errorOtp = createMockElement("p", { id: "error-otp" });
  const tilCard = createMockElement("article", { class: "product-card", "data-product-id": "til" });
  const tilProductImg = createMockElement("img", {
    id: "til-product-img",
    src: "assets/real-til-wala-rusk-small.png",
    alt: "Real Til Rusk 70g retail packet"
  });
  const tilPackDisplay = createMockElement("span", { id: "til-pack-display" });
  tilPackDisplay.textContent = "40 Packets / Box";
  const tilBtn70 = createMockElement("button", {
    class: "variant-btn js-til-variant",
    "data-sku-id": "til-70",
    "data-img-src": "assets/real-til-wala-rusk-small.png",
    "data-img-alt": "Real Til Rusk 70g retail packet",
    "data-pack-label": "40 Packets / Box",
    "aria-pressed": "true"
  });
  const tilBtn175 = createMockElement("button", {
    class: "variant-btn js-til-variant",
    "data-sku-id": "til-175",
    "data-img-src": "assets/real-till-toast-big.png",
    "data-img-alt": "Real Til Rusk 175g retail packet",
    "data-pack-label": "20 Packets / Box",
    "aria-pressed": "false"
  });
  const tilSelectBtn = createMockElement("button", {
    id: "til-select-btn",
    class: "btn btn-outline product-select-btn js-select-sku",
    "data-sku-id": "til-70",
    "aria-pressed": "false"
  });
  tilSelectBtn.closest = () => tilCard;
  const tilSelectionNote = createMockElement("p", { id: "til-selection-note" });
  tilSelectionNote.hidden = true;

  const khusCard = createMockElement("article", { class: "product-card", "data-product-id": "khus-khus" });
  const khusSelectBtn = createMockElement("button", {
    class: "btn btn-outline product-select-btn js-select-sku",
    "data-sku-id": "khus-khus",
    "aria-pressed": "false"
  });
  khusSelectBtn.closest = () => khusCard;

  const quoteTray = createMockElement("div", { id: "quote-tray" });
  quoteTray.hidden = true;
  const quoteTrayCount = createMockElement("span", { id: "quote-tray-count" });
  const selectedQuoteSummary = createMockElement("div", { id: "selected-quote-summary" });
  selectedQuoteSummary.hidden = true;
  const selectedQuoteHeading = createMockElement("span", { id: "selected-quote-heading" });
  const clearQuoteSelectionBtn = createMockElement("button", { id: "clear-quote-selection-btn" });
  clearQuoteSelectionBtn.hidden = true;
  const selectedQuoteList = createMockElement("ul", { id: "selected-quote-list" });
  selectedQuoteList.hidden = true;
  const buyerTypeSelect = createMockElement("select", { id: "quote-buyer-type", value: "Wholesaler / Bulk" });
  const phoneInput = createMockElement("input", { id: "quote-phone", value: "" });
  const consentInput = createMockElement("input", { id: "quote-consent", type: "checkbox" });
  const sendOtpBtn = createMockElement("button", { id: "send-otp-btn" });
  const otpStep = createMockElement("div", { id: "otp-step" });
  otpStep.hidden = true;
  const otpMeta = createMockElement("p", { id: "otp-meta" });
  const otpInput = createMockElement("input", { id: "quote-otp" });
  const verifyOtpBtn = createMockElement("button", { id: "verify-otp-btn" });
  const verifiedStep = createMockElement("div", { id: "verified-step" });
  verifiedStep.hidden = true;
  const sendVerifiedBtn = createMockElement("button", { id: "send-verified-btn" });
  const manualWhatsappBtn = createMockElement("button", { id: "manual-whatsapp-btn" });

  const quoteForm = createMockElement("form", { id: "quote-form" });
  quoteForm.elements = {
    buyerType: buyerTypeSelect,
    name: createMockElement("input"),
    firm: createMockElement("input"),
    city: createMockElement("input", { value: "Meerut" }),
    message: createMockElement("textarea")
  };

  const byId = new Map([
    ["quote-form", quoteForm],
    ["quote-buyer-type", buyerTypeSelect],
    ["form-status", formStatus],
    ["quote-tray", quoteTray],
    ["quote-tray-count", quoteTrayCount],
    ["til-product-img", tilProductImg],
    ["til-pack-display", tilPackDisplay],
    ["til-select-btn", tilSelectBtn],
    ["til-selection-note", tilSelectionNote],
    ["selected-quote-summary", selectedQuoteSummary],
    ["selected-quote-heading", selectedQuoteHeading],
    ["clear-quote-selection-btn", clearQuoteSelectionBtn],
    ["selected-quote-list", selectedQuoteList],
    ["error-phone", errorPhone],
    ["error-consent", errorConsent],
    ["error-otp", errorOtp],
    ["quote-phone", phoneInput],
    ["quote-consent", consentInput],
    ["send-otp-btn", sendOtpBtn],
    ["otp-step", otpStep],
    ["otp-meta", otpMeta],
    ["quote-otp", otpInput],
    ["verify-otp-btn", verifyOtpBtn],
    ["verified-step", verifiedStep],
    ["send-verified-btn", sendVerifiedBtn],
    ["manual-whatsapp-btn", manualWhatsappBtn]
  ]);
  const docListeners = new Map();
  const fetchCalls = [];
  const openCalls = [];

  const context = vm.createContext({
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel === ".js-select-sku") return [tilSelectBtn, khusSelectBtn];
        if (sel === ".js-til-variant") return [tilBtn70, tilBtn175];
        return [];
      },
      createElement: (tag) => createMockElement(tag),
      createTextNode: (t) => ({ nodeType: 3, textContent: t }),
      addEventListener: (t, fn) => {
        if (!docListeners.has(t)) docListeners.set(t, []);
        docListeners.get(t).push(fn);
      }
    },
    window: {
      open: (url, target, features) => openCalls.push({ url, target, features })
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, body: JSON.parse(init.body) });
      if (url === "/api/otp/request") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, challengeId: "ch-verify-1", expiresInSeconds: 300, resendCooldownSeconds: 60 };
          }
        };
      }
      if (url === "/api/otp/verify") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, verificationToken: "vt-verify-1", expiresInSeconds: 600 };
          }
        };
      }
      if (url === "/api/enquiry/send") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, messageId: "wamid.verify.1" };
          }
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
    setInterval: () => 1,
    clearInterval: () => {},
    URLSearchParams,
    encodeURIComponent,
    Map,
    Set,
    Array,
    String,
    Date,
    Math,
    Number,
    Boolean,
    JSON
  });

  vm.runInContext(scriptJs, context);
  for (const fn of docListeners.get("DOMContentLoaded") || []) fn();

  // Invalid phone numbers rejected before fetch
  for (const badPhone of ["9876543210", "09876543210", "+91-abc-12345"]) {
    phoneInput.value = badPhone;
    sendOtpBtn.dispatchEvent({ type: "click" });
    assert.equal(fetchCalls.length, 0);
    assert.ok(errorPhone.textContent.length > 0, `Expected phone error for ${badPhone}`);
    assert.equal(phoneInput.getAttribute("aria-invalid"), "true");
  }

  // Valid phone but unchecked consent rejected before fetch
  phoneInput.value = "+91 98765 43210";
  phoneInput.dispatchEvent({ type: "input" });
  assert.equal(errorPhone.textContent, "");
  consentInput.checked = false;
  sendOtpBtn.dispatchEvent({ type: "click" });
  assert.equal(fetchCalls.length, 0);
  assert.ok(errorConsent.textContent.length > 0, "Expected consent error when unchecked");
  assert.equal(consentInput.getAttribute("aria-invalid"), "true");

  // Til 70g <-> 175g toggle state sync
  tilBtn175.dispatchEvent({ type: "click" });
  assert.equal(tilBtn175.getAttribute("aria-pressed"), "true");
  assert.equal(tilBtn70.getAttribute("aria-pressed"), "false");
  assert.equal(tilProductImg.getAttribute("src"), "assets/real-till-toast-big.png");
  assert.equal(tilProductImg.getAttribute("alt"), "Real Til Rusk 175g retail packet");
  assert.equal(tilPackDisplay.textContent, "20 Packets / Box");
  assert.equal(tilSelectBtn.getAttribute("data-sku-id"), "til-175");
  assert.equal(tilSelectBtn.textContent, "Add 175g to Quote");

  // Select til-175, then toggle back to 70g: card remains .is-selected and note + summary reveal til-175
  tilSelectBtn.dispatchEvent({ type: "click" });
  assert.equal(tilSelectBtn.getAttribute("aria-pressed"), "true");
  assert.equal(tilSelectBtn.textContent, "175g In Quote");
  assert.equal(tilCard.classList.contains("is-selected"), true);
  assert.equal(quoteTray.hidden, false);
  assert.equal(quoteTrayCount.textContent, "1 product selected for quote");
  assert.equal(tilBtn175.classList.contains("is-in-quote"), true);

  tilBtn70.dispatchEvent({ type: "click" });
  assert.equal(tilSelectBtn.getAttribute("data-sku-id"), "til-70");
  assert.equal(tilSelectBtn.getAttribute("aria-pressed"), "false");
  assert.equal(tilSelectBtn.textContent, "Add 70g to Quote");
  assert.equal(tilCard.classList.contains("is-selected"), true);
  assert.equal(tilSelectionNote.hidden, false);
  assert.equal(tilSelectionNote.textContent, "Selected for quote: 175g");

  // Select second product card (khus-khus) and verify tray pluralization + in-form summary
  khusSelectBtn.dispatchEvent({ type: "click" });
  assert.equal(khusSelectBtn.getAttribute("aria-pressed"), "true");
  assert.equal(khusCard.classList.contains("is-selected"), true);
  assert.equal(quoteTrayCount.textContent, "2 products selected for quote");
  assert.equal(selectedQuoteSummary.hidden, false);
  assert.equal(selectedQuoteHeading.textContent, "Selected Products (2 items)");
  assert.equal(clearQuoteSelectionBtn.hidden, false);
  assert.equal(selectedQuoteList.hidden, false);
  assert.equal(selectedQuoteList.children.length, 2);

  // Manual fallback with selected SKUs omits fabricated ": 1 box" and omits packet counts
  manualWhatsappBtn.dispatchEvent({ type: "click" });
  assert.equal(openCalls.length, 1);
  assert.ok(openCalls[0].url.startsWith("https://wa.me/"));
  const manualWithSkusText = decodeURIComponent(openCalls[0].url.split("?text=")[1]);
  assert.match(manualWithSkusText, /- Til Rusk 175g$/m);
  assert.match(manualWithSkusText, /- Khus Khus Rusk \(350g\)$/m);
  assert.ok(!manualWithSkusText.includes("1 box"));
  assert.ok(!manualWithSkusText.includes("Packets / Box"));

  // Clear all via #clear-quote-selection-btn and verify manual fallback reverts to full catalog
  clearQuoteSelectionBtn.dispatchEvent({ type: "click" });
  assert.equal(quoteTray.hidden, true);
  assert.equal(tilCard.classList.contains("is-selected"), false);
  assert.equal(khusCard.classList.contains("is-selected"), false);
  assert.equal(tilSelectionNote.hidden, true);
  assert.equal(selectedQuoteSummary.hidden, true);
  assert.equal(selectedQuoteList.hidden, true);

  manualWhatsappBtn.dispatchEvent({ type: "click" });
  assert.equal(openCalls.length, 2);
  assert.match(decodeURIComponent(openCalls[1].url.split("?text=")[1]), /Please share full product catalog & rates/);

  // Check consent and drive OTP UI states: request -> active otpStep -> invalidation from otpStep
  consentInput.checked = true;
  consentInput.dispatchEvent({ type: "change" });
  sendOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls[0].url, "/api/otp/request");
  assert.deepEqual(fetchCalls[0].body.draft.rusks, []);
  assert.equal(otpStep.hidden, false);
  assert.equal(verifiedStep.hidden, true);

  // Clicking a .js-select-sku while otpStep is active invalidates otpStep
  otpInput.value = "999999";
  tilSelectBtn.dispatchEvent({ type: "click" });
  assert.equal(otpStep.hidden, true);
  assert.equal(otpInput.value, "");
  assert.equal(tilSelectBtn.getAttribute("aria-pressed"), "true");

  // Re-request OTP with til-70 selected, verify, then test invalidation from verifiedStep via Remove button
  sendOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  otpInput.value = "123456";
  verifyOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls[2].url, "/api/otp/verify");
  assert.deepEqual(fetchCalls[2].body.draft.rusks, ["til-70"]);
  assert.equal(otpStep.hidden, true);
  assert.equal(verifiedStep.hidden, false);

  // Removing via in-form Remove button invalidates verifiedStep
  const firstRemoveBtn = selectedQuoteList.children[0].children[1];
  firstRemoveBtn.dispatchEvent({ type: "click" });
  assert.equal(verifiedStep.hidden, true);
  assert.equal(quoteTray.hidden, true);

  // Select til-175 + khus-khus, re-verify, and submit non-empty draft.rusks through /api/enquiry/send
  tilBtn175.dispatchEvent({ type: "click" });
  tilSelectBtn.dispatchEvent({ type: "click" });
  khusSelectBtn.dispatchEvent({ type: "click" });

  sendOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  otpInput.value = "123456";
  verifyOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  quoteForm.dispatchEvent({ type: "submit", preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 10));
  const lastCall = fetchCalls[fetchCalls.length - 1];
  assert.equal(lastCall.url, "/api/enquiry/send");
  assert.deepEqual(lastCall.body.draft.rusks, ["til-175", "khus-khus"]);
  assert.deepEqual(lastCall.body.draft.quantities, {});
  assert.equal(formStatus.classList.contains("is-success"), true);
  assert.match(formStatus.textContent, /wamid\.verify\.1/);
});

const total = passed + failed;
console.log(`\nSummary: ${passed}/${total} checks passed${failed ? `, ${failed} failed` : ""}.`);
if (failed > 0) {
  process.exit(1);
}
