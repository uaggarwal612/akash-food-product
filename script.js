/**
 * Real Rusk — B2B Wholesale Inquiry & UI Interactions
 * Akash Food Products, Meerut, India (Est. 1986)
 */

// Mirror any static fallback updates in index.html (see README.md).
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
 * Format a configured WhatsApp/phone number for readable display.
 */
function formatPhoneDisplay(phone) {
  const { raw, digits } = parsePhoneNumber(phone);
  if (!digits) return raw;
  if (/^91\d{10}$/.test(digits)) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return `+${digits}`;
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
 * Normalize selected SKU list and optional box quantities.
 */
function normalizeItems(data = {}) {
  const safeData = data && typeof data === "object" ? data : {};
  const quantities = {};

  if (
    safeData.quantities &&
    typeof safeData.quantities === "object" &&
    !Array.isArray(safeData.quantities)
  ) {
    for (const [rawId, rawQty] of Object.entries(safeData.quantities)) {
      const id = sanitizeText(rawId);
      const num = Number(rawQty);
      if (id && Number.isFinite(num) && num >= 1) {
        quantities[id] = Math.min(999, Math.floor(num));
      }
    }
  }

  const rusks = Array.isArray(safeData.rusks)
    ? Array.from(new Set(safeData.rusks.map(sanitizeText).filter(Boolean)))
    : [];

  return rusks.map((id) => ({
    id,
    boxes: Object.hasOwn(quantities, id) ? quantities[id] : null
  }));
}

/**
 * Validate B2B quote form fields.
 * Product selection and buyer details are optional so WhatsApp enquiry stays frictionless.
 */
function validateQuoteForm(data = {}) {
  const safeData = data && typeof data === "object" ? data : {};
  const items = normalizeItems(safeData);

  return {
    valid: true,
    errors: {},
    normalized: {
      buyerType: sanitizeText(safeData.buyerType) || "Retailer / Shop",
      name: sanitizeText(safeData.name),
      firm: sanitizeText(safeData.firm),
      city: sanitizeText(safeData.city),
      message: sanitizeText(safeData.message),
      items
    }
  };
}

/**
 * Build a concise, buyer-focused plain-text WhatsApp wholesale enquiry.
 */
function formatQuoteSummary(data = {}, config = SITE_CONFIG) {
  const safeData = data && typeof data === "object" ? data : {};
  const safeConfig = { ...SITE_CONFIG, ...(config && typeof config === "object" ? config : {}) };
  const catalog = Array.isArray(safeConfig.products) ? safeConfig.products : [];
  const productById = new Map(catalog.map((p) => [p.id, p]));

  const items = normalizeItems(safeData);
  const buyerType = sanitizeText(safeData.buyerType) || "Retailer / Shop";
  const name = sanitizeText(safeData.name);
  const firm = sanitizeText(safeData.firm);
  const city = sanitizeText(safeData.city);
  const message = sanitizeText(safeData.message);

  const lines = [`Hi ${safeConfig.brandName}, please share wholesale rates for:`];

  if (items.length > 0) {
    items.forEach(({ id, boxes }) => {
      const item = productById.get(id);
      const label = formatProductLabel(item, id);
      if (Number.isInteger(boxes) && boxes >= 1) {
        lines.push(`- ${label}: ${boxes} ${boxes === 1 ? "box" : "boxes"}`);
      } else {
        lines.push(`- ${label}`);
      }
    });
  } else {
    lines.push("- Please share full product catalog & rates");
  }

  lines.push(`Buyer Type: ${buyerType}`);
  if (firm) lines.push(`Firm / Shop: ${firm}`);
  if (name) lines.push(`Name: ${name}`);
  if (city) lines.push(`City: ${city}`);
  if (message) lines.push(`Notes: ${message}`);

  return lines.join("\n");
}

/**
 * Build a formatted https://wa.me/ URL with URL-encoded quote text.
 */
function buildWhatsAppUrl(data = {}, config = SITE_CONFIG) {
  const safeData = data && typeof data === "object" ? data : {};
  const safeConfig = { ...SITE_CONFIG, ...(config && typeof config === "object" ? config : {}) };
  const parsedNumber = parsePhoneNumber(safeConfig.whatsappNumber);
  if (!parsedNumber.valid) {
    throw new Error("Configured WhatsApp number must contain 10 to 15 digits.");
  }
  const summary = formatQuoteSummary(safeData, safeConfig);
  return `https://wa.me/${parsedNumber.digits}?text=${encodeURIComponent(summary)}`;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    SITE_CONFIG,
    sanitizeText,
    parsePhoneNumber,
    formatProductLabel,
    normalizeItems,
    validateQuoteForm,
    formatQuoteSummary,
    buildWhatsAppUrl
  };
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    const navToggle = document.getElementById("nav-toggle");
    const primaryNav = document.getElementById("primary-nav");
    const quoteForm = document.getElementById("quote-form");
    const formStatus = document.getElementById("form-status");
    const quoteTray = document.getElementById("quote-tray");
    const quoteTrayCount = document.getElementById("quote-tray-count");
    const selectedQuoteSummary = document.getElementById("selected-quote-summary");
    const selectedQuoteHeading = document.getElementById("selected-quote-heading");
    const clearQuoteSelectionBtn = document.getElementById("clear-quote-selection-btn");
    const selectedQuoteList = document.getElementById("selected-quote-list");
    const buyerTypeInput = document.getElementById("quote-buyer-type");
    const tilSelectionNote = document.getElementById("til-selection-note");

    const cardButtons = Array.from(document.querySelectorAll(".js-select-sku"));
    const tilVariantButtons = Array.from(document.querySelectorAll(".js-til-variant"));
    const productById = new Map(
      (Array.isArray(SITE_CONFIG.products) ? SITE_CONFIG.products : []).map((p) => [p.id, p])
    );
    const selectedSkus = new Set();

    const phoneInput = document.getElementById("quote-phone");
    const consentInput = document.getElementById("quote-consent");
    const sendOtpBtn = document.getElementById("send-otp-btn");
    const otpStep = document.getElementById("otp-step");
    const otpMeta = document.getElementById("otp-meta");
    const otpInput = document.getElementById("quote-otp");
    const verifyOtpBtn = document.getElementById("verify-otp-btn");
    const verifiedStep = document.getElementById("verified-step");
    const sendVerifiedBtn = document.getElementById("send-verified-btn");
    const manualWhatsappBtn = document.getElementById("manual-whatsapp-btn");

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

      const parsedWa = parsePhoneNumber(SITE_CONFIG.whatsappNumber);
      if (parsedWa.valid) {
        document.querySelectorAll("[data-whatsapp-direct]").forEach((link) => {
          link.setAttribute(
            "href",
            `https://wa.me/${parsedWa.digits}?text=${encodeURIComponent(
              `Hi ${SITE_CONFIG.brandName}, please share your wholesale rusk rates.`
            )}`
          );
        });
      }
    };

    const getFormData = () => ({
      buyerType: quoteForm && quoteForm.elements.buyerType ? quoteForm.elements.buyerType.value : "",
      name: quoteForm && quoteForm.elements.name ? quoteForm.elements.name.value : "",
      firm: quoteForm && quoteForm.elements.firm ? quoteForm.elements.firm.value : "",
      city: quoteForm && quoteForm.elements.city ? quoteForm.elements.city.value : "",
      message: quoteForm && quoteForm.elements.message ? quoteForm.elements.message.value : "",
      rusks: Array.from(selectedSkus),
      quantities: {}
    });

    const syncUiFromSelection = () => {
      cardButtons.forEach((btn) => {
        const skuId = btn.getAttribute("data-sku-id");
        const card = btn.closest(".product-card");
        const isTilCard = card && card.getAttribute("data-product-id") === "til";
        const isSelected = selectedSkus.has(skuId);

        btn.setAttribute("aria-pressed", String(isSelected));
        if (isTilCard) {
          const weight = skuId === "til-175" ? "175g" : "70g";
          btn.textContent = isSelected ? `${weight} In Quote` : `Add ${weight} to Quote`;
          const anyTilSelected = selectedSkus.has("til-70") || selectedSkus.has("til-175");
          card.classList.toggle("is-selected", anyTilSelected);
        } else {
          btn.textContent = isSelected ? "In Quote" : "Add to Quote";
          if (card) card.classList.toggle("is-selected", isSelected);
        }
      });

      tilVariantButtons.forEach((btn) => {
        const skuId = btn.getAttribute("data-sku-id");
        btn.classList.toggle("is-in-quote", Boolean(skuId && selectedSkus.has(skuId)));
      });

      if (tilSelectionNote) {
        const selectedTilWeights = [];
        if (selectedSkus.has("til-70")) selectedTilWeights.push("70g");
        if (selectedSkus.has("til-175")) selectedTilWeights.push("175g");
        tilSelectionNote.hidden = selectedTilWeights.length === 0;
        tilSelectionNote.textContent =
          selectedTilWeights.length > 0
            ? `Selected for quote: ${selectedTilWeights.join(", ")}`
            : "";
      }

      const count = selectedSkus.size;
      if (quoteTray && quoteTrayCount) {
        quoteTray.hidden = count === 0;
        quoteTrayCount.textContent =
          count === 1 ? "1 product selected for quote" : `${count} products selected for quote`;
      }

      if (selectedQuoteSummary) {
        selectedQuoteSummary.hidden = count === 0;
      }
      if (selectedQuoteHeading) {
        selectedQuoteHeading.textContent =
          count === 1 ? "Selected Products (1 item)" : `Selected Products (${count} items)`;
      }
      if (clearQuoteSelectionBtn) {
        clearQuoteSelectionBtn.hidden = count === 0;
      }
      if (selectedQuoteList) {
        if (typeof selectedQuoteList.replaceChildren === "function") {
          selectedQuoteList.replaceChildren();
        } else {
          while (selectedQuoteList.firstChild) {
            selectedQuoteList.removeChild(selectedQuoteList.firstChild);
          }
          if (Array.isArray(selectedQuoteList.children)) {
            selectedQuoteList.children.length = 0;
          }
        }
        selectedQuoteList.hidden = count === 0;

        selectedSkus.forEach((skuId) => {
          const product = productById.get(skuId);
          const label = formatProductLabel(product, skuId);
          const li = document.createElement("li");
          li.className = "selected-quote-item";

          const textSpan = document.createElement("span");
          textSpan.className = "selected-quote-name";
          textSpan.textContent = label;

          const removeBtn = document.createElement("button");
          removeBtn.type = "button";
          removeBtn.className = "selected-quote-remove";
          removeBtn.setAttribute("data-remove-sku", skuId);
          removeBtn.setAttribute("aria-label", `Remove ${label} from quote`);
          removeBtn.textContent = "Remove";
          removeBtn.addEventListener("click", () => {
            if (selectedSkus.delete(skuId)) {
              syncUiFromSelection();
              invalidateVerificationState(
                "Selected products changed — please request a new WhatsApp OTP."
              );
              const nextRemoveBtn =
                typeof selectedQuoteList.querySelector === "function"
                  ? selectedQuoteList.querySelector(".selected-quote-remove")
                  : null;
              if (nextRemoveBtn && typeof nextRemoveBtn.focus === "function") {
                nextRemoveBtn.focus();
              } else if (buyerTypeInput && typeof buyerTypeInput.focus === "function") {
                buyerTypeInput.focus();
              }
            }
          });

          li.appendChild(textSpan);
          li.appendChild(removeBtn);
          selectedQuoteList.appendChild(li);
        });
      }
    };

    const clearFieldError = (fieldName) => {
      const errorEl = document.getElementById(`error-${fieldName}`);
      if (errorEl) errorEl.textContent = "";
      const inputMap = {
        phone: phoneInput,
        consent: consentInput,
        otp: otpInput
      };
      const targetEl = inputMap[fieldName];
      if (targetEl) targetEl.removeAttribute("aria-invalid");
      if (
        formStatus &&
        (formStatus.classList.contains("is-error") || formStatus.classList.contains("is-success"))
      ) {
        formStatus.textContent = "";
        formStatus.className = "form-status";
      }
    };

    const setFieldError = (fieldName, message) => {
      const errorEl = document.getElementById(`error-${fieldName}`);
      if (errorEl) errorEl.textContent = message || "";
      const inputMap = {
        phone: phoneInput,
        consent: consentInput,
        otp: otpInput
      };
      const targetEl = inputMap[fieldName];
      if (targetEl) targetEl.setAttribute("aria-invalid", "true");
    };

    const validateBuyerPhone = (phone) => {
      const parsed = parsePhoneNumber(phone);
      if (!parsed.valid) {
        return {
          valid: false,
          error: "Enter a valid WhatsApp number with country code (e.g., +91 98765 43210)."
        };
      }
      if (parsed.digits.startsWith("0")) {
        return {
          valid: false,
          error: "Include your country code without a leading 0 (e.g., +91 98765 43210)."
        };
      }
      if (!parsed.raw.startsWith("+") && parsed.digits.length === 10) {
        return {
          valid: false,
          error: "Include your country code starting with + (e.g., +91 98765 43210)."
        };
      }
      return { valid: true, digits: parsed.digits };
    };

    const otpState = {
      challengeId: null,
      verificationToken: null,
      otpExpiresAt: 0,
      resendReadyAt: 0,
      verifiedExpiresAt: 0,
      pendingAction: null,
      timerId: null
    };

    const formatCountdown = (seconds) => {
      const mins = Math.floor(seconds / 60);
      const secs = seconds % 60;
      return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    };

    const stopOtpTimer = () => {
      if (otpState.timerId !== null && typeof clearInterval === "function") {
        clearInterval(otpState.timerId);
        otpState.timerId = null;
      }
    };

    const renderOtpUi = () => {
      const now = Date.now();
      const resendRemaining = Math.max(0, Math.ceil((otpState.resendReadyAt - now) / 1000));
      const otpRemaining = otpState.challengeId
        ? Math.max(0, Math.ceil((otpState.otpExpiresAt - now) / 1000))
        : 0;
      const verifiedRemaining = otpState.verificationToken
        ? Math.max(0, Math.ceil((otpState.verifiedExpiresAt - now) / 1000))
        : 0;

      if (otpState.challengeId && otpRemaining === 0) {
        otpState.challengeId = null;
        otpState.otpExpiresAt = 0;
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent = "Verification code expired. Please request a new WhatsApp OTP.";
        }
      }
      if (otpState.verificationToken && verifiedRemaining === 0) {
        otpState.verificationToken = null;
        if (verifiedStep) verifiedStep.hidden = true;
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent = "Verification expired. Please request a new WhatsApp OTP.";
        }
      }

      const isPending = Boolean(otpState.pendingAction);

      if (sendOtpBtn) {
        sendOtpBtn.disabled = isPending || resendRemaining > 0;
        if (otpState.pendingAction === "request") {
          sendOtpBtn.textContent = "Sending WhatsApp OTP...";
        } else if (resendRemaining > 0) {
          sendOtpBtn.textContent = `Resend OTP (${resendRemaining}s)`;
        } else if (otpState.challengeId || otpState.verificationToken) {
          sendOtpBtn.textContent = "Resend WhatsApp OTP";
        } else {
          sendOtpBtn.textContent = "Send WhatsApp OTP";
        }
      }

      if (otpStep) {
        const showOtpStep = Boolean(otpState.challengeId) && !otpState.verificationToken;
        otpStep.hidden = !showOtpStep;
        if (otpMeta) {
          if (showOtpStep && otpRemaining > 0) {
            otpMeta.textContent = `Code sent via WhatsApp. Expires in ${formatCountdown(otpRemaining)}.`;
          } else {
            otpMeta.textContent = "";
          }
        }
      }

      if (verifyOtpBtn) {
        verifyOtpBtn.disabled = isPending || !otpState.challengeId || otpRemaining === 0;
        verifyOtpBtn.textContent =
          otpState.pendingAction === "verify" ? "Verifying..." : "Verify OTP";
      }

      if (verifiedStep) {
        verifiedStep.hidden = !otpState.verificationToken;
      }

      if (sendVerifiedBtn) {
        sendVerifiedBtn.disabled = isPending || !otpState.verificationToken;
        sendVerifiedBtn.textContent =
          otpState.pendingAction === "send" ? "Sending Enquiry..." : "Send Verified Enquiry";
      }

      const needsTick =
        resendRemaining > 0 ||
        (Boolean(otpState.challengeId) && otpRemaining > 0) ||
        (Boolean(otpState.verificationToken) && verifiedRemaining > 0);

      if (!needsTick) {
        stopOtpTimer();
      } else if (otpState.timerId === null && typeof setInterval === "function") {
        otpState.timerId = setInterval(renderOtpUi, 1000);
      }
    };

    const invalidateVerificationState = (reasonMessage) => {
      const hadActiveState = Boolean(otpState.challengeId || otpState.verificationToken);
      otpState.challengeId = null;
      otpState.verificationToken = null;
      otpState.otpExpiresAt = 0;
      otpState.verifiedExpiresAt = 0;
      if (otpInput) otpInput.value = "";
      clearFieldError("otp");
      renderOtpUi();
      if (hadActiveState && formStatus && reasonMessage) {
        formStatus.className = "form-status";
        formStatus.textContent = reasonMessage;
      }
    };

    // Til Rusk pack weight switcher (70g <-> 175g)
    const tilProductImg = document.getElementById("til-product-img");
    const tilPackDisplay = document.getElementById("til-pack-display");
    const tilSelectBtn = document.getElementById("til-select-btn");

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
        if (tilSelectBtn) {
          const nextSku = btn.getAttribute("data-sku-id");
          if (nextSku) tilSelectBtn.setAttribute("data-sku-id", nextSku);
          syncUiFromSelection();
        }
      });
    });

    // Add/Remove optional product quick-picks WITHOUT scrolling away from catalogue
    cardButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const skuId = btn.getAttribute("data-sku-id");
        if (!skuId) return;

        if (selectedSkus.has(skuId)) {
          selectedSkus.delete(skuId);
        } else {
          selectedSkus.add(skuId);
        }
        syncUiFromSelection();
        invalidateVerificationState("Selected products changed — please request a new WhatsApp OTP.");
      });
    });

    if (clearQuoteSelectionBtn) {
      clearQuoteSelectionBtn.addEventListener("click", () => {
        if (selectedSkus.size === 0) return;
        selectedSkus.clear();
        syncUiFromSelection();
        invalidateVerificationState("Selected products changed — please request a new WhatsApp OTP.");
        if (buyerTypeInput && typeof buyerTypeInput.focus === "function") {
          buyerTypeInput.focus();
        }
      });
    }

    const openManualWhatsApp = () => {
      const data = getFormData();

      let whatsappUrl;
      try {
        whatsappUrl = buildWhatsAppUrl(data, SITE_CONFIG);
      } catch (_err) {
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent =
            "Could not open WhatsApp automatically. Please call +91 98972 43318 or +91 98970 02868 directly.";
        }
        return;
      }

      if (formStatus) {
        formStatus.className = "form-status";
        formStatus.textContent = "";
        const textNode = document.createTextNode(
          "Manual WhatsApp draft ready — tap Send inside WhatsApp to finish. If it did not open: "
        );
        const link = document.createElement("a");
        link.href = whatsappUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Open WhatsApp Quote";
        formStatus.appendChild(textNode);
        formStatus.appendChild(link);
      }

      window.open(whatsappUrl, "_blank", "noopener,noreferrer");
    };

    const postJson = async (url, payload) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      let data = null;
      try {
        data = await response.json();
      } catch (_err) {
        data = null;
      }
      return { ok: response.ok, status: response.status, data };
    };

    const handleRequestOtp = async () => {
      if (otpState.pendingAction) return;
      clearFieldError("phone");
      clearFieldError("consent");
      clearFieldError("otp");

      const draft = getFormData();

      const phone = phoneInput ? phoneInput.value : "";
      const phoneValidation = validateBuyerPhone(phone);
      if (!phoneValidation.valid) {
        setFieldError("phone", phoneValidation.error);
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent = phoneValidation.error;
        }
        if (phoneInput) phoneInput.focus();
        return;
      }

      const consent = Boolean(consentInput && consentInput.checked);
      if (!consent) {
        const msg = "Please confirm consent to receive your WhatsApp verification code.";
        setFieldError("consent", msg);
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent = msg;
        }
        if (consentInput) consentInput.focus();
        return;
      }

      otpState.pendingAction = "request";
      renderOtpUi();
      let shouldFocusOtp = false;

      try {
        const res = await postJson("/api/otp/request", { phone, consent: true, draft });
        if (res.ok && res.data && res.data.ok && res.data.challengeId) {
          otpState.challengeId = res.data.challengeId;
          otpState.verificationToken = null;
          otpState.otpExpiresAt = Date.now() + (res.data.expiresInSeconds ?? 300) * 1000;
          otpState.resendReadyAt = Date.now() + (res.data.resendCooldownSeconds ?? 60) * 1000;
          if (otpInput) otpInput.value = "";
          if (formStatus) {
            formStatus.className = "form-status";
            formStatus.textContent =
              "Verification code sent to your WhatsApp. Enter the 6-digit code below.";
          }
          shouldFocusOtp = true;
        } else {
          if (res.data && res.data.retryAfterSeconds) {
            otpState.resendReadyAt = Date.now() + res.data.retryAfterSeconds * 1000;
          }
          if (formStatus) {
            formStatus.className = "form-status is-error";
            formStatus.textContent =
              (res.data && res.data.error) ||
              "Unable to send WhatsApp OTP right now. You can use the Manual WhatsApp Fallback below.";
          }
        }
      } catch (_err) {
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent =
            "Network error while requesting OTP. Please try again or use Manual WhatsApp Fallback below.";
        }
      } finally {
        otpState.pendingAction = null;
        renderOtpUi();
        if (shouldFocusOtp && otpInput) otpInput.focus();
      }
    };

    const handleVerifyOtp = async () => {
      if (otpState.pendingAction) return;
      clearFieldError("otp");

      const otp = otpInput ? sanitizeText(otpInput.value) : "";
      if (!otpState.challengeId) {
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent = "Please request a WhatsApp OTP first.";
        }
        return;
      }
      if (!/^\d{6}$/.test(otp)) {
        setFieldError("otp", "Enter the 6-digit code sent to your WhatsApp.");
        if (otpInput) otpInput.focus();
        return;
      }

      const phone = phoneInput ? phoneInput.value : "";
      const draft = getFormData();
      otpState.pendingAction = "verify";
      renderOtpUi();

      try {
        const res = await postJson("/api/otp/verify", {
          challengeId: otpState.challengeId,
          otp,
          phone,
          draft
        });
        if (res.ok && res.data && res.data.ok && res.data.verificationToken) {
          otpState.verificationToken = res.data.verificationToken;
          otpState.challengeId = null;
          otpState.verifiedExpiresAt = Date.now() + (res.data.expiresInSeconds ?? 600) * 1000;
          if (formStatus) {
            formStatus.className = "form-status";
            formStatus.textContent =
              "WhatsApp verified. Click 'Send Verified Enquiry' to forward your quote.";
          }
        } else {
          if (res.status === 429) {
            otpState.challengeId = null;
            otpState.otpExpiresAt = 0;
            if (otpInput) otpInput.value = "";
          }
          const errMsg =
            (res.data && res.data.error) || "Invalid or expired verification code.";
          setFieldError("otp", errMsg);
          if (formStatus) {
            formStatus.className = "form-status is-error";
            formStatus.textContent = errMsg;
          }
        }
      } catch (_err) {
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent = "Network error while verifying code. Please try again.";
        }
      } finally {
        otpState.pendingAction = null;
        renderOtpUi();
      }
    };

    const handleSendVerifiedEnquiry = async () => {
      if (otpState.pendingAction) return;
      if (!otpState.verificationToken) {
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent = "Please verify your WhatsApp number before sending.";
        }
        return;
      }

      const phone = phoneInput ? phoneInput.value : "";
      const draft = getFormData();
      otpState.pendingAction = "send";
      renderOtpUi();

      try {
        const res = await postJson("/api/enquiry/send", {
          verificationToken: otpState.verificationToken,
          phone,
          draft
        });
        if (res.ok && res.data && res.data.ok && res.data.messageId) {
          otpState.verificationToken = null;
          otpState.challengeId = null;
          otpState.otpExpiresAt = 0;
          otpState.verifiedExpiresAt = 0;
          if (otpInput) otpInput.value = "";
          if (formStatus) {
            formStatus.className = "form-status is-success";
            formStatus.textContent = `Verified enquiry sent! Reference ID: ${res.data.messageId}. Our Meerut trade desk will reply on your WhatsApp shortly.`;
          }
        } else {
          otpState.verificationToken = null;
          otpState.verifiedExpiresAt = 0;
          if (formStatus) {
            formStatus.className = "form-status is-error";
            formStatus.textContent =
              (res.data && res.data.error) ||
              "Could not deliver verified enquiry. Please use Manual WhatsApp Fallback below.";
          }
        }
      } catch (_err) {
        if (formStatus) {
          formStatus.className = "form-status is-error";
          formStatus.textContent =
            "Network error while sending verified enquiry. Please try again or use Manual WhatsApp Fallback below.";
        }
      } finally {
        otpState.pendingAction = null;
        renderOtpUi();
      }
    };

    if (quoteForm) {
      ["buyerType", "city", "firm", "name", "message"].forEach((fieldName) => {
        const el = quoteForm.elements ? quoteForm.elements[fieldName] : null;
        if (el) {
          el.addEventListener("input", () =>
            invalidateVerificationState("Enquiry details changed — please request a new WhatsApp OTP.")
          );
          el.addEventListener("change", () =>
            invalidateVerificationState("Enquiry details changed — please request a new WhatsApp OTP.")
          );
        }
      });

      if (phoneInput) {
        phoneInput.addEventListener("input", () => {
          clearFieldError("phone");
          invalidateVerificationState("WhatsApp number changed — please request a new WhatsApp OTP.");
        });
      }

      if (consentInput) {
        consentInput.addEventListener("change", () => {
          clearFieldError("consent");
          if (!consentInput.checked) {
            invalidateVerificationState("Consent withdrawn — please confirm consent and request a new OTP.");
          }
        });
      }

      if (otpInput) {
        otpInput.addEventListener("input", () => clearFieldError("otp"));
      }

      if (sendOtpBtn) {
        sendOtpBtn.addEventListener("click", handleRequestOtp);
      }
      if (verifyOtpBtn) {
        verifyOtpBtn.addEventListener("click", handleVerifyOtp);
      }
      if (manualWhatsappBtn) {
        manualWhatsappBtn.addEventListener("click", openManualWhatsApp);
      }

      quoteForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!sendOtpBtn) {
          openManualWhatsApp();
          return;
        }
        if (otpState.verificationToken) {
          handleSendVerifiedEnquiry();
        } else if (otpState.challengeId) {
          handleVerifyOtp();
        } else {
          handleRequestOtp();
        }
      });
    }

    syncConfigToDom();
    syncUiFromSelection();
    renderOtpUi();
  });
}
