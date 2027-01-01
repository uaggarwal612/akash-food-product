/**
 * Core WhatsApp OTP & verified wholesale enquiry service,
 * shared validation, canonical hashing, and HTTP request helpers.
 */

const crypto = require("node:crypto");
const { SITE_CONFIG, sanitizeText, parsePhoneNumber, normalizeItems } = require("../script.js");
const { getStore } = require("./store.js");
const { createWhatsAppClient } = require("./whatsapp.js");

const MAX_BODY_BYTES = 16 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_SKU_IDS = new Set(
  (Array.isArray(SITE_CONFIG.products) ? SITE_CONFIG.products : []).map((p) => p.id)
);

const TEXT_LIMITS = {
  buyerType: 60,
  city: 100,
  firm: 120,
  name: 100,
  message: 500
};

function readIntEnv(name, fallback, overrides = {}, min = 0, camelName = null) {
  const rawOverride =
    camelName && overrides[camelName] !== undefined ? overrides[camelName] : overrides[name];
  const raw = rawOverride !== undefined ? rawOverride : process.env[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= min ? Math.floor(parsed) : fallback;
}

function getServiceConfig(overrides = {}) {
  return {
    otpHmacSecret: overrides.otpHmacSecret ?? overrides.OTP_HMAC_SECRET ?? process.env.OTP_HMAC_SECRET ?? "",
    otpTtlSeconds: readIntEnv("OTP_TTL_SECONDS", 300, overrides, 1, "otpTtlSeconds"),
    otpMaxAttempts: readIntEnv("OTP_MAX_ATTEMPTS", 5, overrides, 1, "otpMaxAttempts"),
    resendCooldownSeconds: readIntEnv(
      "OTP_RESEND_COOLDOWN_SECONDS",
      60,
      overrides,
      0,
      "resendCooldownSeconds"
    ),
    rateLimitPhonePerHour: readIntEnv(
      "OTP_RATE_LIMIT_PHONE_PER_HOUR",
      5,
      overrides,
      1,
      "rateLimitPhonePerHour"
    ),
    rateLimitIpPerHour: readIntEnv(
      "OTP_RATE_LIMIT_IP_PER_HOUR",
      10,
      overrides,
      1,
      "rateLimitIpPerHour"
    ),
    verificationTokenTtlSeconds: readIntEnv(
      "VERIFICATION_TOKEN_TTL_SECONDS",
      600,
      overrides,
      1,
      "verificationTokenTtlSeconds"
    ),
    metaVerifyToken: overrides.metaVerifyToken ?? overrides.META_VERIFY_TOKEN ?? process.env.META_VERIFY_TOKEN ?? "",
    metaAppSecret: overrides.metaAppSecret ?? overrides.META_APP_SECRET ?? process.env.META_APP_SECRET ?? ""
  };
}

/**
 * Validate buyer WhatsApp number: require country code + 10-15 digits.
 * Reject bare 10-digit numbers without '+' and reject leading '0'.
 */
function validatePhoneInput(phone) {
  if (typeof phone !== "string") {
    return { valid: false, error: "Please enter a valid WhatsApp number with country code (e.g., +91 98765 43210)." };
  }
  const parsed = parsePhoneNumber(phone);
  if (!parsed.valid) {
    return { valid: false, error: "Please enter a valid WhatsApp number with country code (e.g., +91 98765 43210)." };
  }
  if (parsed.digits.startsWith("0")) {
    return { valid: false, error: "Include your country code without a leading 0 (e.g., +91 98765 43210)." };
  }
  if (!parsed.raw.startsWith("+") && parsed.digits.length === 10) {
    return { valid: false, error: "Please include your country code starting with + (e.g., +91 98765 43210)." };
  }
  return { valid: true, digits: parsed.digits };
}

/**
 * Validate & canonicalize a quote draft, returning a deterministic SHA-256 draftHash.
 */
function validateAndCanonicalizeDraft(rawDraft) {
  if (!rawDraft || typeof rawDraft !== "object" || Array.isArray(rawDraft)) {
    return { valid: false, error: "Invalid enquiry draft." };
  }

  let rawRusks;
  if (rawDraft.rusks === undefined || rawDraft.rusks === null) {
    rawRusks = [];
  } else if (Array.isArray(rawDraft.rusks)) {
    rawRusks = rawDraft.rusks;
  } else {
    return { valid: false, error: "Invalid enquiry draft." };
  }

  if (
    rawDraft.quantities !== undefined &&
    rawDraft.quantities !== null &&
    (typeof rawDraft.quantities !== "object" || Array.isArray(rawDraft.quantities))
  ) {
    return { valid: false, error: "Invalid enquiry draft." };
  }

  const quantities =
    rawDraft.quantities && typeof rawDraft.quantities === "object"
      ? rawDraft.quantities
      : {};

  for (const rawId of rawRusks) {
    if (typeof rawId !== "string") {
      return { valid: false, error: "One or more selected products are invalid." };
    }
    const id = sanitizeText(rawId);
    if (!id || !VALID_SKU_IDS.has(id)) {
      return { valid: false, error: "One or more selected products are invalid." };
    }
  }

  for (const [rawKey, rawQty] of Object.entries(quantities)) {
    const id = sanitizeText(rawKey);
    if (!VALID_SKU_IDS.has(id)) continue;
    const isWholeInput =
      (typeof rawQty === "number" && Number.isInteger(rawQty)) ||
      (typeof rawQty === "string" && /^\d+$/.test(rawQty.trim()));
    const qtyNum = isWholeInput ? Number(rawQty) : NaN;
    if (!Number.isInteger(qtyNum) || qtyNum < 1 || qtyNum > 999) {
      return { valid: false, error: "Box quantity must be a whole number between 1 and 999." };
    }
  }

  for (const field of ["buyerType", "city", "firm", "name", "message"]) {
    const val = rawDraft[field];
    if (val !== undefined && val !== null && typeof val !== "string") {
      return { valid: false, error: "Invalid enquiry field format." };
    }
  }

  const normalizedItems = normalizeItems({ rusks: rawRusks, quantities })
    .filter((item) => VALID_SKU_IDS.has(item.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  const buyerType = sanitizeText(rawDraft.buyerType) || "Retailer / Shop";
  const city = sanitizeText(rawDraft.city);
  const firm = sanitizeText(rawDraft.firm);
  const name = sanitizeText(rawDraft.name);
  const message = sanitizeText(rawDraft.message);

  if (
    buyerType.length > TEXT_LIMITS.buyerType ||
    city.length > TEXT_LIMITS.city ||
    firm.length > TEXT_LIMITS.firm ||
    name.length > TEXT_LIMITS.name ||
    message.length > TEXT_LIMITS.message
  ) {
    return { valid: false, error: "One or more text fields exceed the maximum allowed length." };
  }

  const canonicalDraft = {
    buyerType,
    city,
    firm,
    items: normalizedItems,
    message,
    name
  };

  const draftHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalDraft))
    .digest("hex");

  return { valid: true, draft: canonicalDraft, draftHash };
}

function computeOtpHmac({ secret, challengeId, phoneDigits, draftHash, otp }) {
  if (!secret) {
    throw new Error("OTP_HMAC_SECRET is required.");
  }
  return crypto
    .createHmac("sha256", secret)
    .update(`${challengeId}:${phoneDigits}:${draftHash}:${otp}`)
    .digest("hex");
}

function timingSafeEqualText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashKeyPart(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function hmacKeyPart(secret, value) {
  return crypto.createHmac("sha256", secret).update(String(value)).digest("hex");
}

function challengeKey(challengeId) {
  return `otp:challenge:${challengeId}`;
}

function tokenKey(token) {
  return `otp:vtoken:${hashKeyPart(token)}`;
}

function createOtpService(deps = {}) {
  const getActiveStore = () => deps.store || getStore();
  const getActiveWa = () => deps.whatsapp || createWhatsAppClient();
  const getCfg = () => getServiceConfig(deps.config);
  const generateOtp = deps.generateOtp || (() => String(crypto.randomInt(0, 1000000)).padStart(6, "0"));

  return {
    async requestOtp({ phone, draft, consent, clientIp }) {
      if (consent !== true) {
        return { status: 400, body: { ok: false, error: "WhatsApp verification consent is required." } };
      }

      const phoneCheck = validatePhoneInput(phone);
      if (!phoneCheck.valid) {
        return { status: 400, body: { ok: false, error: phoneCheck.error } };
      }

      const draftCheck = validateAndCanonicalizeDraft(draft);
      if (!draftCheck.valid) {
        return { status: 400, body: { ok: false, error: draftCheck.error } };
      }

      const cfg = getCfg();
      if (!cfg.otpHmacSecret) {
        return { status: 500, body: { ok: false, error: "Service configuration error." } };
      }

      let store;
      let wa;
      try {
        store = getActiveStore();
        wa = getActiveWa();
        if (typeof wa.assertReady === "function") {
          wa.assertReady("otp");
        }
      } catch (_err) {
        return { status: 500, body: { ok: false, error: "Service configuration error." } };
      }

      const cooldownKey = `otp:cd:${hmacKeyPart(cfg.otpHmacSecret, phoneCheck.digits)}`;
      const phoneKey = `otp:rl:phone:${hmacKeyPart(cfg.otpHmacSecret, phoneCheck.digits)}`;
      const ipKey = `otp:rl:ip:${hmacKeyPart(cfg.otpHmacSecret, clientIp || "unknown")}`;

      const rateCheck = await store.acquireOtpRateLimit({
        phoneKey,
        ipKey,
        cooldownKey,
        phoneLimit: cfg.rateLimitPhonePerHour,
        ipLimit: cfg.rateLimitIpPerHour,
        windowSeconds: 3600,
        cooldownSeconds: cfg.resendCooldownSeconds
      });

      if (!rateCheck.ok) {
        const message =
          rateCheck.reason === "cooldown"
            ? `Please wait ${rateCheck.retryAfterSeconds}s before requesting another code.`
            : "Too many verification requests. Please wait before trying again.";
        return {
          status: 429,
          headers: { "Retry-After": String(rateCheck.retryAfterSeconds) },
          body: {
            ok: false,
            error: message,
            retryAfterSeconds: rateCheck.retryAfterSeconds
          }
        };
      }

      const challengeId = crypto.randomUUID();
      const otp = generateOtp();
      const otpHmac = computeOtpHmac({
        secret: cfg.otpHmacSecret,
        challengeId,
        phoneDigits: phoneCheck.digits,
        draftHash: draftCheck.draftHash,
        otp
      });

      const cKey = challengeKey(challengeId);
      try {
        await store.saveChallenge(
          cKey,
          {
            challengeId,
            phoneDigits: phoneCheck.digits,
            draftHash: draftCheck.draftHash,
            otpHmac,
            attempts: 0,
            used: false
          },
          cfg.otpTtlSeconds
        );
      } catch (_err) {
        await Promise.allSettled([store.releaseCooldown(cooldownKey)]);
        return {
          status: 500,
          body: { ok: false, error: "Unable to process verification request right now." }
        };
      }

      try {
        await wa.sendOtpTemplate({ phoneDigits: phoneCheck.digits, otp });
      } catch (_err) {
        await Promise.allSettled([
          store.deleteChallenge(cKey),
          store.releaseCooldown(cooldownKey)
        ]);
        return {
          status: 502,
          body: {
            ok: false,
            error: "Unable to send WhatsApp verification code right now. Please try again or use manual WhatsApp below."
          }
        };
      }

      return {
        status: 200,
        body: {
          ok: true,
          challengeId,
          expiresInSeconds: cfg.otpTtlSeconds,
          resendCooldownSeconds: cfg.resendCooldownSeconds
        }
      };
    },

    async verifyOtp({ challengeId, otp, phone, draft }) {
      const cleanChallengeId = typeof challengeId === "string" ? challengeId.trim() : "";
      const cleanOtp = typeof otp === "string" ? otp.trim() : "";

      if (!cleanChallengeId || !/^\d{6}$/.test(cleanOtp)) {
        return { status: 400, body: { ok: false, error: "Please enter a valid 6-digit verification code." } };
      }

      const phoneCheck = validatePhoneInput(phone);
      if (!phoneCheck.valid) {
        return { status: 400, body: { ok: false, error: phoneCheck.error } };
      }

      const draftCheck = validateAndCanonicalizeDraft(draft);
      if (!draftCheck.valid) {
        return { status: 400, body: { ok: false, error: draftCheck.error } };
      }

      if (!UUID_RE.test(cleanChallengeId)) {
        return { status: 400, body: { ok: false, error: "Verification code expired or invalid. Please request a new code." } };
      }

      const cfg = getCfg();
      if (!cfg.otpHmacSecret) {
        return { status: 500, body: { ok: false, error: "Service configuration error." } };
      }

      const store = getActiveStore();
      const cKey = challengeKey(cleanChallengeId);
      const reserved = await store.reserveChallengeAttempt(
        cKey,
        phoneCheck.digits,
        draftCheck.draftHash,
        cfg.otpMaxAttempts
      );

      if (reserved.status === "NOT_FOUND") {
        return { status: 400, body: { ok: false, error: "Verification code expired or invalid. Please request a new code." } };
      }
      if (reserved.status === "USED") {
        return { status: 400, body: { ok: false, error: "This verification code has already been used. Please request a new code." } };
      }
      if (reserved.status === "MISMATCH") {
        return {
          status: 400,
          body: { ok: false, error: "Enquiry details or WhatsApp number changed. Please request a new verification code." }
        };
      }
      if (reserved.status === "MAX_ATTEMPTS") {
        return { status: 429, body: { ok: false, error: "Too many incorrect attempts. Please request a new verification code." } };
      }

      const expectedHmac = computeOtpHmac({
        secret: cfg.otpHmacSecret,
        challengeId: cleanChallengeId,
        phoneDigits: phoneCheck.digits,
        draftHash: draftCheck.draftHash,
        otp: cleanOtp
      });

      if (!timingSafeEqualText(reserved.otpHmac, expectedHmac)) {
        if (reserved.attempts >= cfg.otpMaxAttempts) {
          return { status: 429, body: { ok: false, error: "Too many incorrect attempts. Please request a new verification code." } };
        }
        const remaining = Math.max(0, cfg.otpMaxAttempts - reserved.attempts);
        return {
          status: 400,
          body: {
            ok: false,
            error: `Incorrect verification code. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} remaining.`
          }
        };
      }

      const consumed = await store.consumeChallenge(
        cKey,
        phoneCheck.digits,
        draftCheck.draftHash,
        cfg.otpMaxAttempts
      );

      if (consumed.status !== "OK") {
        if (consumed.status === "MAX_ATTEMPTS") {
          return { status: 429, body: { ok: false, error: "Too many incorrect attempts. Please request a new verification code." } };
        }
        return { status: 400, body: { ok: false, error: "Verification code expired or already used. Please request a new code." } };
      }

      const verificationToken = crypto.randomBytes(32).toString("hex");
      await store.saveVerificationToken(
        tokenKey(verificationToken),
        {
          phoneDigits: phoneCheck.digits,
          draftHash: draftCheck.draftHash,
          used: false
        },
        cfg.verificationTokenTtlSeconds
      );

      return {
        status: 200,
        body: {
          ok: true,
          verificationToken,
          expiresInSeconds: cfg.verificationTokenTtlSeconds
        }
      };
    },

    async sendVerifiedEnquiry({ verificationToken, phone, draft }) {
      const cleanToken = typeof verificationToken === "string" ? verificationToken.trim() : "";
      if (!cleanToken) {
        return { status: 401, body: { ok: false, error: "WhatsApp verification is required before sending." } };
      }

      const phoneCheck = validatePhoneInput(phone);
      if (!phoneCheck.valid) {
        return { status: 400, body: { ok: false, error: phoneCheck.error } };
      }

      const draftCheck = validateAndCanonicalizeDraft(draft);
      if (!draftCheck.valid) {
        return { status: 400, body: { ok: false, error: draftCheck.error } };
      }

      let store;
      let wa;
      try {
        store = getActiveStore();
        wa = getActiveWa();
        if (typeof wa.assertReady === "function") {
          wa.assertReady("enquiry");
        }
      } catch (_err) {
        return { status: 500, body: { ok: false, error: "Service configuration error." } };
      }

      // Atomically consume token BEFORE calling Meta so concurrent retries cannot duplicate.
      const consumed = await store.consumeVerificationToken(
        tokenKey(cleanToken),
        phoneCheck.digits,
        draftCheck.draftHash
      );

      if (consumed.status === "NOT_FOUND") {
        return { status: 401, body: { ok: false, error: "Verification expired or invalid. Please verify your WhatsApp number again." } };
      }
      if (consumed.status === "USED") {
        return { status: 409, body: { ok: false, error: "This verified enquiry has already been submitted." } };
      }
      if (consumed.status === "MISMATCH") {
        return { status: 400, body: { ok: false, error: "Enquiry details or phone number changed after verification. Please verify again." } };
      }

      try {
        const result = await wa.sendEnquiryTemplate({
          phoneDigits: phoneCheck.digits,
          draft: draftCheck.draft
        });
        return {
          status: 200,
          body: { ok: true, messageId: result.messageId }
        };
      } catch (_err) {
        return {
          status: 502,
          body: {
            ok: false,
            error: "Unable to forward verified enquiry right now. Please use the manual WhatsApp link below."
          }
        };
      }
    }
  };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function assertContentLength(req, maxBytes) {
  const contentLengthHeader = req && req.headers ? req.headers["content-length"] : undefined;
  if (contentLengthHeader !== undefined) {
    const len = Number(contentLengthHeader);
    if (Number.isFinite(len) && len > maxBytes) {
      throw new HttpError(413, "Request payload too large.");
    }
  }
}

async function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  assertContentLength(req, maxBytes);

  if (req && Buffer.isBuffer(req.rawBody)) {
    if (req.rawBody.length > maxBytes) throw new HttpError(413, "Request payload too large.");
    return req.rawBody;
  }
  if (req && typeof req.rawBody === "string") {
    const buf = Buffer.from(req.rawBody, "utf8");
    if (buf.length > maxBytes) throw new HttpError(413, "Request payload too large.");
    return buf;
  }

  if (!req || typeof req.on !== "function") {
    return Buffer.alloc(0);
  }
  if (req.readableEnded) {
    throw new HttpError(400, "Raw request body stream is unavailable.");
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        if (typeof req.destroy === "function") req.destroy();
        reject(new HttpError(413, "Request payload too large."));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on("error", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "Failed to read request body."));
    });
  });
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  assertContentLength(req, maxBytes);

  let preParsedBody;
  try {
    preParsedBody = req ? req.body : undefined;
  } catch (_err) {
    throw new HttpError(400, "Malformed JSON request body.");
  }

  if (preParsedBody !== undefined && preParsedBody !== null) {
    if (typeof preParsedBody === "object" && !Buffer.isBuffer(preParsedBody)) {
      if (Array.isArray(preParsedBody)) {
        throw new HttpError(400, "Request body must be a JSON object.");
      }
      const serializedLen = Buffer.byteLength(JSON.stringify(preParsedBody), "utf8");
      if (serializedLen > maxBytes) {
        throw new HttpError(413, "Request payload too large.");
      }
      return preParsedBody;
    }

    const rawText = (Buffer.isBuffer(preParsedBody) ? preParsedBody : Buffer.from(String(preParsedBody), "utf8"));
    if (rawText.length > maxBytes) {
      throw new HttpError(413, "Request payload too large.");
    }
    const trimmed = rawText.toString("utf8").trim();
    if (!trimmed) {
      throw new HttpError(400, "Request body is required.");
    }
    let parsedFromBody;
    try {
      parsedFromBody = JSON.parse(trimmed);
    } catch (_err) {
      throw new HttpError(400, "Malformed JSON request body.");
    }
    if (!parsedFromBody || typeof parsedFromBody !== "object" || Array.isArray(parsedFromBody)) {
      throw new HttpError(400, "Request body must be a JSON object.");
    }
    return parsedFromBody;
  }

  const rawBuf = await readRawBody(req, maxBytes);
  const rawText = rawBuf.toString("utf8").trim();
  if (!rawText) {
    throw new HttpError(400, "Request body is required.");
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (_err) {
    throw new HttpError(400, "Malformed JSON request body.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  return parsed;
}

function getClientIp(req) {
  const headers = (req && req.headers) || {};
  const vercelIp = headers["x-vercel-forwarded-for"];
  if (typeof vercelIp === "string" && vercelIp.trim()) {
    return vercelIp.split(",")[0].trim();
  }
  if (typeof headers["x-real-ip"] === "string" && headers["x-real-ip"].trim()) {
    return headers["x-real-ip"].trim();
  }
  const xff = headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  return (req && req.socket && req.socket.remoteAddress) || "unknown";
}

function sendJson(res, status, body, extraHeaders = {}) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  };

  if (typeof res.writeHead === "function") {
    res.writeHead(status, headers);
  } else if (typeof res.status === "function" && typeof res.setHeader === "function") {
    res.status(status);
    for (const [k, v] of Object.entries(headers)) {
      res.setHeader(k, v);
    }
  }

  const payload = JSON.stringify(body);
  if (typeof res.end === "function") {
    res.end(payload);
  } else if (typeof res.json === "function") {
    res.json(body);
  }
}

module.exports = {
  MAX_BODY_BYTES,
  TEXT_LIMITS,
  HttpError,
  getServiceConfig,
  validatePhoneInput,
  validateAndCanonicalizeDraft,
  computeOtpHmac,
  timingSafeEqualText,
  createOtpService,
  readRawBody,
  readJsonBody,
  getClientIp,
  sendJson
};
