/**
 * Real Rusk — Static B2B Wholesale Website & Direct WhatsApp Links
 * Akash Food Products, Meerut, India (Est. 1986)
 */

// Mirror any updates to business info, phones, or SKUs in both the static HTML fallbacks and JSON-LD block in index.html (see README.md).
const SITE_CONFIG = {
  brandName: "Real Rusk",
  parentCompany: "Akash Food Products",
  establishedYear: 1986,
  city: "Meerut, Uttar Pradesh, India",
  whatsappNumber: "919897243318",
  secondaryPhone: "919897002868",
  address: "B 18 Udyog Puram, Meerut, 250002",
  mapsUrl: "https://maps.app.goo.gl/RBaekZF2xC74uYab9",
  fssaiLicense: "Lic. No. 12714051000193",
  businessHours: "Mon - Sat: 9:00 AM - 6:30 PM IST",
  products: [
    {
      id: "khus-khus",
      name: "Khus Khus Rusk",
      weight: "350g",
      packSizes: "12 Packets / Box"
    },
    {
      id: "elaichi",
      name: "Elaichi Rusk",
      weight: "350g",
      packSizes: "20 Packets / Box"
    },
    {
      id: "til-70",
      name: "Til Rusk 70g",
      weight: "70g",
      packSizes: "40 Packets / Box"
    },
    {
      id: "til-175",
      name: "Til Rusk 175g",
      weight: "175g",
      packSizes: "20 Packets / Box"
    },
    {
      id: "bun",
      name: "Gold Rusk",
      weight: "300g",
      packSizes: "12 Packets / Box"
    },
    {
      id: "classic",
      name: "Classic Rusk",
      weight: "225g",
      packSizes: "20 Packets / Box"
    }
  ]
};

/**
 * Strip ASCII control characters and collapse extraneous whitespace.
 */
function sanitizeText(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parse a phone string allowing optional leading '+' and 10-15 digits.
 */
function parsePhoneNumber(phone) {
  const raw = sanitizeText(phone);
  const withoutLeadingPlus = raw.replace(/^\+/, "");
  const hasValidChars = /^[\d\s\-()]+$/.test(withoutLeadingPlus);
  const digits = hasValidChars ? withoutLeadingPlus.replace(/[\s\-()]/g, "") : "";
  return {
    raw,
    digits,
    valid: hasValidChars && /^\d{10,15}$/.test(digits)
  };
}

/**
 * Format a product label with its pack weight when not already in the name.
 */
function formatProductLabel(product, fallbackId = "") {
  if (!product) return sanitizeText(fallbackId);
  const weightLabel =
    product.weight && !product.name.includes(product.weight) ? ` (${product.weight})` : "";
  return `${product.name}${weightLabel}`;
}

/**
 * Build a direct https://wa.me/ URL for a specific SKU, custom message, or general wholesale catalog.
 */
function buildWhatsAppUrl(skuId = "", config = SITE_CONFIG, customMessage = "") {
  const safeConfig = { ...SITE_CONFIG, ...(config && typeof config === "object" ? config : {}) };
  const parsedNumber = parsePhoneNumber(safeConfig.whatsappNumber);
  if (!parsedNumber.valid) {
    throw new Error("Configured WhatsApp number must contain 10 to 15 digits.");
  }

  const cleanSkuId = sanitizeText(skuId);
  const catalog = Array.isArray(safeConfig.products) ? safeConfig.products : [];
  const product = cleanSkuId ? catalog.find((p) => p && p.id === cleanSkuId) : null;
  const brandName = sanitizeText(safeConfig.brandName) || SITE_CONFIG.brandName;
  const cleanMessage = sanitizeText(customMessage);

  const text = product
    ? `Hi ${brandName}, please share wholesale rates for ${formatProductLabel(product, cleanSkuId)}.`
    : cleanMessage
      ? `Hi ${brandName}, ${cleanMessage}`
      : `Hi ${brandName}, please share your wholesale rusk rates.`;

  return `https://wa.me/${parsedNumber.digits}?text=${encodeURIComponent(text)}`;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    SITE_CONFIG,
    sanitizeText,
    parsePhoneNumber,
    formatProductLabel,
    buildWhatsAppUrl
  };
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    const navToggle = document.getElementById("nav-toggle");
    const primaryNav = document.getElementById("primary-nav");
    const tilVariantButtons = Array.from(document.querySelectorAll(".js-til-variant"));
    const productById = new Map(
      (Array.isArray(SITE_CONFIG.products) ? SITE_CONFIG.products : []).map((p) => [p.id, p])
    );

    // Mobile navigation toggle
    if (navToggle && primaryNav) {
      const setMenuOpen = (isOpen) => {
        navToggle.setAttribute("aria-expanded", String(isOpen));
        primaryNav.classList.toggle("is-open", isOpen);
      };

      navToggle.addEventListener("click", () => {
        const expanded = navToggle.getAttribute("aria-expanded") === "true";
        setMenuOpen(!expanded);
      });

      primaryNav.addEventListener("click", (event) => {
        if (event.target.closest("a")) {
          setMenuOpen(false);
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && navToggle.getAttribute("aria-expanded") === "true") {
          setMenuOpen(false);
          if (navToggle.offsetParent !== null) {
            navToggle.focus();
          }
        }
      });

      document.addEventListener("click", (event) => {
        if (
          navToggle.getAttribute("aria-expanded") === "true" &&
          !primaryNav.contains(event.target) &&
          !navToggle.contains(event.target)
        ) {
          setMenuOpen(false);
        }
      });

      if (typeof window !== "undefined" && window.matchMedia) {
        const desktopMq = window.matchMedia("(min-width: 921px)");
        const closeOnDesktop = (mq) => {
          if (mq.matches) setMenuOpen(false);
        };
        if (desktopMq.addEventListener) {
          desktopMq.addEventListener("change", closeOnDesktop);
        }
      }
    }

    const syncConfigToDom = () => {
      const configValues = {
        fssaiLicense: SITE_CONFIG.fssaiLicense,
        address: SITE_CONFIG.address,
        businessHours: SITE_CONFIG.businessHours
      };

      document.querySelectorAll("[data-config]").forEach((el) => {
        const key = el.getAttribute("data-config");
        if (configValues[key] !== undefined) {
          el.textContent = configValues[key];
        }
      });

      document.querySelectorAll("[data-sku-pack]").forEach((el) => {
        const item = productById.get(el.getAttribute("data-sku-pack"));
        if (item && item.packSizes) {
          el.textContent = item.packSizes;
        }
      });

      if (SITE_CONFIG.mapsUrl) {
        document.querySelectorAll("[data-maps-link]").forEach((link) => {
          link.setAttribute("href", SITE_CONFIG.mapsUrl);
        });
      }

      if (parsePhoneNumber(SITE_CONFIG.whatsappNumber).valid) {
        const directUrl = buildWhatsAppUrl("", SITE_CONFIG);
        document.querySelectorAll("[data-whatsapp-direct]").forEach((link) => {
          link.setAttribute("href", directUrl);
        });

        document.querySelectorAll("[data-whatsapp-sku]").forEach((link) => {
          const skuId = link.getAttribute("data-whatsapp-sku") || "";
          link.setAttribute("href", buildWhatsAppUrl(skuId, SITE_CONFIG));
        });

        document.querySelectorAll("[data-whatsapp-message]").forEach((link) => {
          const msg = link.getAttribute("data-whatsapp-message") || "";
          link.setAttribute("href", buildWhatsAppUrl("", SITE_CONFIG, msg));
        });
      }
    };

    // Til Rusk pack weight switcher (70g <-> 175g)
    const tilProductImg = document.getElementById("til-product-img");
    const tilPackDisplay = document.getElementById("til-pack-display");
    const tilWhatsappLink = document.getElementById("til-whatsapp-link");

    tilVariantButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        tilVariantButtons.forEach((other) => {
          other.setAttribute("aria-pressed", String(other === btn));
        });
        if (tilProductImg) {
          const nextSrc = btn.getAttribute("data-img-src");
          const nextAlt = btn.getAttribute("data-img-alt");
          if (nextSrc) tilProductImg.setAttribute("src", nextSrc);
          if (nextAlt) tilProductImg.setAttribute("alt", nextAlt);
        }
        if (tilPackDisplay) {
          const nextPack = btn.getAttribute("data-pack-label");
          if (nextPack) tilPackDisplay.textContent = nextPack;
        }
        if (tilWhatsappLink) {
          const nextSku = btn.getAttribute("data-sku-id");
          if (nextSku) {
            tilWhatsappLink.setAttribute("data-whatsapp-sku", nextSku);
            if (parsePhoneNumber(SITE_CONFIG.whatsappNumber).valid) {
              tilWhatsappLink.setAttribute("href", buildWhatsAppUrl(nextSku, SITE_CONFIG));
            }
            const weight = nextSku === "til-175" ? "175g" : "70g";
            tilWhatsappLink.textContent = `Enquire ${weight} on WhatsApp`;
          }
        }
      });
    });

    syncConfigToDom();
  });
}
