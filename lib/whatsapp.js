/**
 * Meta WhatsApp Cloud API client using built-in fetch (zero npm dependencies).
 */

const { SITE_CONFIG, sanitizeText, parsePhoneNumber, formatProductLabel } = require("../script.js");

const PRODUCT_BY_ID = new Map(
  (Array.isArray(SITE_CONFIG.products) ? SITE_CONFIG.products : []).map((p) => [p.id, p])
);

/**
 * Flatten newlines, tabs, and repeated whitespace for Meta template parameters,
 * ensuring a non-empty string within Meta's parameter limits.
 */
function flattenTemplateParam(value, fallback = "-", maxLength = 900) {
  const cleaned = sanitizeText(value);
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLength);
}

/**
 * Format canonical items into a single-line summary for Meta template params.
 */
function formatItemsParam(items) {
  const parts = (Array.isArray(items) ? items : []).map(({ id, boxes }) => {
    const product = PRODUCT_BY_ID.get(id);
    const label = formatProductLabel(product, id);
    if (Number.isInteger(boxes) && boxes >= 1) {
      return `${label}: ${boxes} ${boxes === 1 ? "box" : "boxes"}`;
    }
    return label;
  });
  return flattenTemplateParam(parts.join("; "), "Full catalog");
}

const DEFAULT_WA_TIMEOUT_MS = 10000;

function getWhatsAppConfig(overrides = {}, { requireInbox = true } = {}) {
  const env = process.env;
  let businessInboxDigits = "";
  if (requireInbox || overrides.businessInboxNumber !== undefined) {
    const rawInbox =
      overrides.businessInboxNumber ?? env.BUSINESS_WA_INBOX_NUMBER ?? SITE_CONFIG.whatsappNumber;
    const parsedInbox = parsePhoneNumber(rawInbox);
    if (!parsedInbox.valid || parsedInbox.digits.startsWith("0")) {
      throw new Error("BUSINESS_WA_INBOX_NUMBER must contain a valid country code and 10-15 digits.");
    }
    businessInboxDigits = parsedInbox.digits;
  }

  const rawIncludeBtn = String(env.WHATSAPP_OTP_INCLUDE_BUTTON ?? "true").trim().toLowerCase();

  return {
    accessToken: overrides.accessToken ?? env.WHATSAPP_ACCESS_TOKEN ?? "",
    phoneNumberId: overrides.phoneNumberId ?? env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    apiVersion: overrides.apiVersion ?? env.WHATSAPP_API_VERSION ?? "v21.0",
    otpTemplateName: overrides.otpTemplateName ?? env.WHATSAPP_OTP_TEMPLATE_NAME ?? "real_rusk_otp",
    otpTemplateLang: overrides.otpTemplateLang ?? env.WHATSAPP_OTP_TEMPLATE_LANG ?? "en_US",
    otpIncludeButton:
      overrides.otpIncludeButton !== undefined
        ? Boolean(overrides.otpIncludeButton)
        : rawIncludeBtn !== "false" && rawIncludeBtn !== "0",
    enquiryTemplateName:
      overrides.enquiryTemplateName ?? env.WHATSAPP_ENQUIRY_TEMPLATE_NAME ?? "real_rusk_wholesale_enquiry",
    enquiryTemplateLang: overrides.enquiryTemplateLang ?? env.WHATSAPP_ENQUIRY_TEMPLATE_LANG ?? "en",
    businessInboxDigits
  };
}

function createWhatsAppClient(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const parsedTimeout = Number(options.timeoutMs);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_WA_TIMEOUT_MS;

  function assertReady(mode = "otp") {
    const cfg = getWhatsAppConfig(options, { requireInbox: mode === "enquiry" });
    if (!cfg.accessToken || !cfg.phoneNumberId) {
      throw new Error("WhatsApp Cloud API credentials are not configured.");
    }
    if (typeof fetchImpl !== "function") {
      throw new Error("Global fetch is required for WhatsApp Cloud API client.");
    }
    return cfg;
  }

  async function sendTemplateMessage({ to, templateName, languageCode, components, cfg }) {
    const endpoint = `https://graph.facebook.com/${encodeURIComponent(cfg.apiVersion)}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "template",
        template: {
          name: templateName,
          language: { code: languageCode },
          components
        }
      }),
      signal: options.signal || AbortSignal.timeout(timeoutMs)
    });

    let data = null;
    try {
      data = await res.json();
    } catch (_err) {
      data = null;
    }

    const messageId = data && Array.isArray(data.messages) && data.messages[0] ? data.messages[0].id : null;
    if (!res.ok || !messageId) {
      const err = new Error("WhatsApp delivery rejected by upstream provider.");
      err.status = res.status || 502;
      throw err;
    }

    return { messageId };
  }

  return {
    assertReady,

    async sendOtpTemplate({ phoneDigits, otp }) {
      const cfg = assertReady("otp");
      const otpParam = flattenTemplateParam(otp, "000000", 16);
      const components = [
        {
          type: "body",
          parameters: [{ type: "text", text: otpParam }]
        }
      ];

      if (cfg.otpIncludeButton) {
        components.push({
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: otpParam }]
        });
      }

      return sendTemplateMessage({
        to: phoneDigits,
        templateName: cfg.otpTemplateName,
        languageCode: cfg.otpTemplateLang,
        components,
        cfg
      });
    },

    async sendEnquiryTemplate({ phoneDigits, draft }) {
      const cfg = assertReady("enquiry");
      const parameters = [
        { type: "text", text: flattenTemplateParam(`+${phoneDigits}`, "-") },
        { type: "text", text: flattenTemplateParam(draft.buyerType, "Retailer / Shop") },
        { type: "text", text: flattenTemplateParam(draft.firm, "Not provided") },
        { type: "text", text: flattenTemplateParam(draft.name, "Not provided") },
        { type: "text", text: flattenTemplateParam(draft.city, "Not provided") },
        { type: "text", text: formatItemsParam(draft.items) },
        { type: "text", text: flattenTemplateParam(draft.message, "None") }
      ];

      return sendTemplateMessage({
        to: cfg.businessInboxDigits,
        templateName: cfg.enquiryTemplateName,
        languageCode: cfg.enquiryTemplateLang,
        components: [{ type: "body", parameters }],
        cfg
      });
    }
  };
}

module.exports = {
  flattenTemplateParam,
  formatItemsParam,
  getWhatsAppConfig,
  createWhatsAppClient
};
