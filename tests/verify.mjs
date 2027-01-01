import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { SITE_CONFIG, buildWhatsAppUrl } = require("../script.js");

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

// 1. Local files, SVGs & static-site directory checks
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

check("Backend directories api/ and lib/ do not exist in pure static site", () => {
  assert.equal(fs.existsSync(path.join(ROOT_DIR, "api")), false, "api/ directory must not exist");
  assert.equal(fs.existsSync(path.join(ROOT_DIR, "lib")), false, "lib/ directory must not exist");
});

// 2. Landmarks, required sections, removed form/OTP elements, and brand strings
check("Required HTML landmarks and section IDs are present, and form/OTP/tray elements are removed", () => {
  for (const tag of ["header", "nav", "footer"]) {
    assert.ok(getTags(bodyHtml, tag).length > 0, `index.html missing <${tag}> landmark`);
  }

  const mainTags = getTags(bodyHtml, "main");
  assert.ok(
    mainTags.some((tag) => getSingleAttr(tag, "id") === "main-content"),
    'index.html missing <main> with id="main-content"'
  );

  assert.equal(getTags(indexHtml, "form").length, 0, "index.html must not contain any <form> tag");
  for (const forbidden of ["quote-form", "otp-step", "verified-step", "quote-tray", "send-otp-btn"]) {
    assert.equal(
      indexHtml.includes(forbidden),
      false,
      `index.html must not contain removed identifier "${forbidden}"`
    );
  }

  const bodyIds = new Set(getAttributeValues(bodyHtml, "id").map((id) => id.trim()));
  for (const requiredId of [
    "top",
    "our-rusks",
    "our-story",
    "testimonials",
    "faq",
    "enquire",
    "contact",
    "til-whatsapp-link"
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

// 3. Product catalogue & direct WhatsApp SKU links
check("All 5 product cards and 6 SKUs match SITE_CONFIG.products with direct wa.me links", () => {
  const expectedCards = [
    { id: "khus-khus", name: "Khus Khus Rusk", defaultSku: "khus-khus" },
    { id: "elaichi", name: "Elaichi Rusk", defaultSku: "elaichi" },
    { id: "til", name: "Til Rusk", defaultSku: "til-70" },
    { id: "bun", name: "Gold Rusk", defaultSku: "bun" },
    { id: "classic", name: "Classic Rusk", defaultSku: "classic" }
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

  const foundSkuIds = new Set();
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

    const waAnchor = getTags(card, "a").find((tag) => getSingleAttr(tag, "data-whatsapp-sku") !== null);
    assert.ok(waAnchor, `Direct WhatsApp anchor [data-whatsapp-sku] missing for card ${cardDef.id}`);

    const anchorSku = getSingleAttr(waAnchor, "data-whatsapp-sku");
    assert.equal(anchorSku, cardDef.defaultSku, `Unexpected data-whatsapp-sku on ${cardDef.id}`);
    foundSkuIds.add(anchorSku);

    const href = getSingleAttr(waAnchor, "href") || "";
    assert.ok(href.startsWith(`https://wa.me/${SITE_CONFIG.whatsappNumber}?text=`), `Card ${cardDef.id} anchor must link to wa.me`);
    assert.equal(getSingleAttr(waAnchor, "target"), "_blank", `Card ${cardDef.id} anchor missing target="_blank"`);
    const rel = (getSingleAttr(waAnchor, "rel") || "").toLowerCase().split(/\s+/);
    assert.ok(rel.includes("noopener") && rel.includes("noreferrer"), `Card ${cardDef.id} anchor missing rel="noopener noreferrer"`);

    for (const btnTag of getTags(card, "button")) {
      const skuId = getSingleAttr(btnTag, "data-sku-id");
      if (skuId) foundSkuIds.add(skuId);
    }
  }

  assert.ok(Array.isArray(SITE_CONFIG.products), "SITE_CONFIG.products must be an array");
  const configById = new Map(SITE_CONFIG.products.map((p) => [p.id, p.name]));

  for (const sku of expectedSkus) {
    assert.ok(foundSkuIds.has(sku.id), `Catalogue missing SKU "${sku.id}"`);
    assert.equal(configById.get(sku.id), sku.name, `SITE_CONFIG.products mismatch for ${sku.id}`);
  }
});

// 4. Links & accessibility hygiene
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
    if (isExternalUrl(trimmed)) {
      const rel = (getSingleAttr(tag, "rel") || "").toLowerCase().split(/\s+/).filter(Boolean);
      assert.ok(
        rel.includes("noopener") && rel.includes("noreferrer"),
        `External <a> missing rel="noopener noreferrer": ${tag}`
      );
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

// 5. Runtime DOM behavior in VM sandbox
function createMockElement(tagName, attrs = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const listeners = new Map();
  const classSet = new Set((attrMap.get("class") || "").split(/\s+/).filter(Boolean));
  const el = {
    tagName: tagName.toUpperCase(),
    textContent: "",
    classList: {
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      contains: (c) => classSet.has(c),
      toggle: (c, force) =>
        force === undefined
          ? classSet.has(c)
            ? classSet.delete(c)
            : classSet.add(c)
          : force
            ? classSet.add(c)
            : classSet.delete(c)
    },
    getAttribute: (name) => (attrMap.has(name.toLowerCase()) ? attrMap.get(name.toLowerCase()) : null),
    setAttribute: (name, val) => attrMap.set(name.toLowerCase(), String(val)),
    removeAttribute: (name) => attrMap.delete(name.toLowerCase()),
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
  return el;
}

check("Runtime DOMContentLoaded wires syncConfigToDom and Til 70g <-> 175g variant switching", () => {
  const tilProductImg = createMockElement("img", {
    id: "til-product-img",
    src: "assets/real-til-wala-rusk-small.png",
    alt: "Real Til Rusk 70g retail packet"
  });
  const tilPackDisplay = createMockElement("span", { id: "til-pack-display" });
  tilPackDisplay.textContent = "40 Packets / Box";

  const tilWhatsappLink = createMockElement("a", {
    id: "til-whatsapp-link",
    href: "https://wa.me/919897243318",
    "data-whatsapp-sku": "til-70"
  });
  tilWhatsappLink.textContent = "Enquire 70g on WhatsApp";

  const directLink = createMockElement("a", {
    href: "https://wa.me/old",
    "data-whatsapp-direct": ""
  });
  const khusLink = createMockElement("a", {
    href: "https://wa.me/old",
    "data-whatsapp-sku": "khus-khus"
  });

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

  const byId = new Map([
    ["til-product-img", tilProductImg],
    ["til-pack-display", tilPackDisplay],
    ["til-whatsapp-link", tilWhatsappLink]
  ]);
  const docListeners = new Map();

  const context = vm.createContext({
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelectorAll: (sel) => {
        if (sel === ".js-til-variant") return [tilBtn70, tilBtn175];
        if (sel === "[data-whatsapp-direct]") return [directLink];
        if (sel === "[data-whatsapp-sku]") return [khusLink, tilWhatsappLink];
        return [];
      },
      addEventListener: (type, fn) => {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      }
    },
    window: {},
    encodeURIComponent,
    Map,
    Array,
    String,
    Boolean
  });

  vm.runInContext(scriptJs, context);
  for (const fn of docListeners.get("DOMContentLoaded") || []) fn();

  assert.equal(directLink.getAttribute("href"), buildWhatsAppUrl(""));
  assert.equal(khusLink.getAttribute("href"), buildWhatsAppUrl("khus-khus"));
  assert.equal(tilWhatsappLink.getAttribute("href"), buildWhatsAppUrl("til-70"));

  // Switch Til Rusk to 175g
  tilBtn175.dispatchEvent({ type: "click" });
  assert.equal(tilBtn175.getAttribute("aria-pressed"), "true");
  assert.equal(tilBtn70.getAttribute("aria-pressed"), "false");
  assert.equal(tilProductImg.getAttribute("src"), "assets/real-till-toast-big.png");
  assert.equal(tilProductImg.getAttribute("alt"), "Real Til Rusk 175g retail packet");
  assert.equal(tilPackDisplay.textContent, "20 Packets / Box");
  assert.equal(tilWhatsappLink.getAttribute("data-whatsapp-sku"), "til-175");
  assert.equal(tilWhatsappLink.getAttribute("href"), buildWhatsAppUrl("til-175"));
  assert.equal(tilWhatsappLink.textContent, "Enquire 175g on WhatsApp");

  // Switch Til Rusk back to 70g
  tilBtn70.dispatchEvent({ type: "click" });
  assert.equal(tilBtn70.getAttribute("aria-pressed"), "true");
  assert.equal(tilBtn175.getAttribute("aria-pressed"), "false");
  assert.equal(tilProductImg.getAttribute("src"), "assets/real-til-wala-rusk-small.png");
  assert.equal(tilProductImg.getAttribute("alt"), "Real Til Rusk 70g retail packet");
  assert.equal(tilPackDisplay.textContent, "40 Packets / Box");
  assert.equal(tilWhatsappLink.getAttribute("data-whatsapp-sku"), "til-70");
  assert.equal(tilWhatsappLink.getAttribute("href"), buildWhatsAppUrl("til-70"));
  assert.equal(tilWhatsappLink.textContent, "Enquire 70g on WhatsApp");
});

const total = passed + failed;
console.log(`\nSummary: ${passed}/${total} checks passed${failed ? `, ${failed} failed` : ""}.`);
if (failed > 0) {
  process.exit(1);
}
