const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");

const { createUpstashStore, createMemoryStore } = require("../lib/store.js");
const { flattenTemplateParam, formatItemsParam, createWhatsAppClient } = require("../lib/whatsapp.js");
const { normalizeItems } = require("../script.js");
const {
  validatePhoneInput,
  validateAndCanonicalizeDraft,
  computeOtpHmac,
  createOtpService,
  getServiceConfig,
  readJsonBody,
  getClientIp
} = require("../lib/otp-service.js");
const requestHandler = require("../api/otp/request.js");
const verifyHandler = require("../api/otp/verify.js");
const sendHandler = require("../api/enquiry/send.js");
const webhookHandler = require("../api/webhooks/whatsapp.js");

const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_VERIFY_TOKEN = "meta-verify-secret-token";
const TEST_APP_SECRET = "meta-app-secret-for-hmac";

function makeValidDraft(overrides = {}) {
  return {
    buyerType: "Wholesaler / Bulk",
    city: "Meerut",
    firm: "Sharma Traders",
    name: "Rajesh Sharma",
    message: "Please share dispatch rates\nand GST invoice info",
    rusks: ["til-175", "khus-khus"],
    quantities: { "til-175": 5, "khus-khus": 2 },
    ...overrides
  };
}

function makeMockReq({ method = "POST", url = "/", headers = {}, body = null, rawBody = null } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  req.socket = { remoteAddress: "203.0.113.10" };
  req.destroy = () => {};

  if (rawBody !== null) {
    process.nextTick(() => {
      req.emit("data", Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody)));
      req.emit("end");
    });
  } else if (body !== null) {
    const serialized = typeof body === "string" ? body : JSON.stringify(body);
    process.nextTick(() => {
      req.emit("data", Buffer.from(serialized));
      req.emit("end");
    });
  } else {
    process.nextTick(() => req.emit("end"));
  }
  return req;
}

function makeMockRes() {
  const res = {
    statusCode: 0,
    headers: {},
    bodyText: "",
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
      );
    },
    end(chunk = "") {
      this.bodyText += String(chunk);
    },
    json() {
      return JSON.parse(this.bodyText);
    }
  };
  return res;
}

function createHarness(options = {}) {
  let currentNow = options.startNow ?? 1_700_000_000_000;
  const store = createMemoryStore({ now: () => currentNow });
  const sentCalls = [];
  let otpFail = Boolean(options.otpFail);
  let enquiryFail = Boolean(options.enquiryFail);
  let msgSeq = 0;

  const whatsapp = {
    async sendOtpTemplate(args) {
      sentCalls.push({ type: "otp", ...args });
      if (otpFail) {
        const err = new Error("Upstream error with WHATSAPP_ACCESS_TOKEN=secret-token");
        err.status = 400;
        throw err;
      }
      msgSeq += 1;
      return { messageId: `wamid.otp.${msgSeq}` };
    },
    async sendEnquiryTemplate(args) {
      sentCalls.push({ type: "enquiry", ...args });
      if (enquiryFail) {
        const err = new Error("Upstream enquiry delivery failed");
        err.status = 502;
        throw err;
      }
      msgSeq += 1;
      return { messageId: `wamid.enq.${msgSeq}` };
    }
  };

  let fixedOtp = options.fixedOtp || "482913";
  const service = createOtpService({
    store,
    whatsapp,
    generateOtp: () => fixedOtp,
    config: {
      otpHmacSecret: TEST_SECRET,
      OTP_TTL_SECONDS: 300,
      OTP_MAX_ATTEMPTS: 5,
      OTP_RESEND_COOLDOWN_SECONDS: 60,
      OTP_RATE_LIMIT_PHONE_PER_HOUR: 5,
      OTP_RATE_LIMIT_IP_PER_HOUR: 10,
      VERIFICATION_TOKEN_TTL_SECONDS: 600,
      ...(options.config || {})
    }
  });

  return {
    store,
    sentCalls,
    service,
    reqHandler: requestHandler.createHandler({ service }),
    verHandler: verifyHandler.createHandler({ service }),
    sndHandler: sendHandler.createHandler({ service }),
    advanceSeconds(sec) {
      currentNow += sec * 1000;
    },
    setOtpFail(val) {
      otpFail = val;
    },
    setEnquiryFail(val) {
      enquiryFail = val;
    },
    setFixedOtp(val) {
      fixedOtp = val;
    }
  };
}

test("createUpstashStore throws when env vars are missing (no auto-fallback)", async () => {
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  const prevKvUrl = process.env.KV_REST_API_URL;
  const prevKvTok = process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  try {
    assert.throws(() => createUpstashStore(), /UPSTASH_REDIS_REST_URL/);

    process.env.KV_REST_API_URL = "https://kv-fallback.upstash.io/";
    process.env.KV_REST_API_TOKEN = "kv-token";
    const calls = [];
    const storeFromKv = createUpstashStore({
      fetchImpl: async (url, init) => {
        calls.push({ url, auth: init.headers.Authorization });
        return { ok: true, async json() { return { result: "OK" }; } };
      }
    });
    await storeFromKv.saveChallenge("k1", { a: 1 }, 60);
    assert.deepEqual(calls, [{ url: "https://kv-fallback.upstash.io", auth: "Bearer kv-token" }]);
  } finally {
    if (prevUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (prevTok !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = prevTok;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
    if (prevKvUrl !== undefined) process.env.KV_REST_API_URL = prevKvUrl;
    else delete process.env.KV_REST_API_URL;
    if (prevKvTok !== undefined) process.env.KV_REST_API_TOKEN = prevKvTok;
    else delete process.env.KV_REST_API_TOKEN;
  }
});

test("createUpstashStore sends REST commands with Bearer token and handles errors", async () => {
  const calls = [];
  const store = createUpstashStore({
    url: "https://example.upstash.io/",
    token: "upstash-secret",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        async json() {
          return { result: ["OK", "0"] };
        }
      };
    }
  });

  const rl = await store.acquireOtpRateLimit({
    phoneKey: "p",
    ipKey: "i",
    cooldownKey: "c",
    phoneLimit: 5,
    ipLimit: 10,
    windowSeconds: 3600,
    cooldownSeconds: 60
  });
  assert.deepEqual(rl, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://example.upstash.io");
  assert.equal(calls[0].init.headers.Authorization, "Bearer upstash-secret");
  const cmd = JSON.parse(calls[0].init.body);
  assert.equal(cmd[0], "EVAL");
  assert.equal(cmd[2], "3");
});

test("validatePhoneInput enforces country code + 10-15 digits and rejects bare 10-digit, leading 0, or invalid chars", () => {
  assert.deepEqual(validatePhoneInput("+91 98765 43210"), { valid: true, digits: "919876543210" });
  assert.deepEqual(validatePhoneInput("+1 (415) 555-2671"), { valid: true, digits: "14155552671" });
  assert.deepEqual(validatePhoneInput("919876543210"), { valid: true, digits: "919876543210" });

  for (const bad of [
    "9876543210",
    "09876543210",
    "+0919876543210",
    "12345",
    "+1234567890123456",
    "+91-98765-abc10",
    "+919876543210!",
    "919876543210 ext 1",
    "",
    null
  ]) {
    assert.equal(validatePhoneInput(bad).valid, false, `Expected invalid for ${String(bad)}`);
  }
});

test("validateAndCanonicalizeDraft validates SKUs, box quantities 1..999, text limits, and deterministic draftHash", () => {
  const a = validateAndCanonicalizeDraft(makeValidDraft({ rusks: ["til-175", "khus-khus"] }));
  const b = validateAndCanonicalizeDraft(
    makeValidDraft({
      rusks: ["khus-khus", "til-175", "til-175"],
      message: "Please  share dispatch\trates  and GST invoice info"
    })
  );
  assert.equal(a.valid, true);
  assert.equal(b.valid, true);
  assert.equal(a.draftHash, b.draftHash);

  const c = validateAndCanonicalizeDraft(
    makeValidDraft({ quantities: { "til-175": 6, "khus-khus": 2 } })
  );
  assert.notEqual(a.draftHash, c.draftHash);

  const emptyRusks = validateAndCanonicalizeDraft(makeValidDraft({ rusks: [] }));
  const emptyRusksNoQty = validateAndCanonicalizeDraft(
    makeValidDraft({ rusks: [], quantities: {} })
  );
  const omittedRusks = validateAndCanonicalizeDraft(makeValidDraft({ rusks: undefined }));
  const nullRusks = validateAndCanonicalizeDraft(makeValidDraft({ rusks: null }));
  assert.equal(emptyRusks.valid, true);
  assert.equal(emptyRusksNoQty.valid, true);
  assert.equal(omittedRusks.valid, true);
  assert.equal(nullRusks.valid, true);
  assert.deepEqual(emptyRusks.draft.items, []);
  assert.equal(emptyRusks.draftHash, omittedRusks.draftHash);
  assert.equal(emptyRusks.draftHash, nullRusks.draftHash);
  assert.equal(emptyRusks.draftHash, emptyRusksNoQty.draftHash);

  // Frontend normalizeItems aligns with backend for omitted/null rusks + non-empty quantities
  assert.deepEqual(normalizeItems({ rusks: undefined, quantities: { "til-175": 5 } }), []);
  assert.deepEqual(normalizeItems({ rusks: null, quantities: { "til-175": 5 } }), []);
  // Quick-picks with quantities: {} preserve boxes: null and do not fabricate ": 1 box"
  assert.deepEqual(normalizeItems({ rusks: ["til-175"], quantities: {} }), [
    { id: "til-175", boxes: null }
  ]);
  assert.equal(
    formatItemsParam([{ id: "til-175", boxes: null }]),
    "Til Rusk 175g"
  );
  assert.equal(
    formatItemsParam([{ id: "til-175", boxes: 1 }]),
    "Til Rusk 175g: 1 box"
  );

  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: null })).valid, true);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ rusks: "til-175" })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ rusks: ["   "] })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: [] })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: "5" })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: 5 })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ rusks: ["unknown-sku"] })).valid, false);
  assert.equal(
    validateAndCanonicalizeDraft(makeValidDraft({ rusks: [], quantities: { "til-175": 0 } })).valid,
    false
  );
  assert.equal(
    validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": 0 } })).valid,
    false
  );
  assert.equal(
    validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": 1000 } })).valid,
    false
  );
  assert.equal(
    validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": 1.5 } })).valid,
    false
  );
  assert.equal(
    validateAndCanonicalizeDraft(makeValidDraft({ message: "x".repeat(501) })).valid,
    false
  );
});

test("computeOtpHmac binds challengeId, phoneDigits, draftHash, and otp", () => {
  const h1 = computeOtpHmac({
    secret: TEST_SECRET,
    challengeId: "ch-1",
    phoneDigits: "919876543210",
    draftHash: "hash-a",
    otp: "123456"
  });
  const h2 = computeOtpHmac({
    secret: TEST_SECRET,
    challengeId: "ch-1",
    phoneDigits: "919876543210",
    draftHash: "hash-b",
    otp: "123456"
  });
  assert.equal(h1.length, 64);
  assert.notEqual(h1, h2);
});

test("Meta WhatsApp client flattens newlines/tabs/multi-spaces, respects button toggle, and sends to inbox", async () => {
  const requests = [];
  const client = createWhatsAppClient({
    accessToken: "meta-token",
    phoneNumberId: "123456789",
    apiVersion: "v21.0",
    otpTemplateName: "real_rusk_otp",
    otpTemplateLang: "en_US",
    otpIncludeButton: true,
    enquiryTemplateName: "real_rusk_wholesale_enquiry",
    enquiryTemplateLang: "en",
    businessInboxNumber: "919897243318",
    fetchImpl: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body), headers: init.headers });
      return {
        ok: true,
        status: 200,
        async json() {
          return { messages: [{ id: "wamid.mock.1" }] };
        }
      };
    }
  });

  await client.sendOtpTemplate({ phoneDigits: "919876543210", otp: "654321" });
  assert.equal(requests[0].url, "https://graph.facebook.com/v21.0/123456789/messages");
  assert.equal(requests[0].body.to, "919876543210");
  assert.equal(requests[0].body.template.components.length, 2);
  assert.equal(requests[0].body.template.components[1].type, "button");

  const enqRes = await client.sendEnquiryTemplate({
    phoneDigits: "919876543210",
    draft: {
      buyerType: "Wholesaler / Bulk",
      firm: "",
      name: "  Rajesh\t\nSharma  ",
      city: "Meerut",
      items: [{ id: "til-175", boxes: 5 }],
      message: "Line1\nLine2\t\tLine3    end"
    }
  });

  assert.equal(enqRes.messageId, "wamid.mock.1");
  assert.equal(requests[1].body.to, "919897243318");
  const params = requests[1].body.template.components[0].parameters.map((p) => p.text);
  for (const p of params) {
    assert.ok(p.length > 0);
    assert.ok(!/[\r\n\t]/.test(p));
    assert.ok(!/\s{2,}/.test(p));
  }
  assert.equal(params[2], "Not provided");
  assert.equal(params[6], "Line1 Line2 Line3 end");
  assert.equal(flattenTemplateParam(" \n\t ", "-"), "-");

  const clientNoBtn = createWhatsAppClient({
    accessToken: "meta-token",
    phoneNumberId: "123456789",
    otpIncludeButton: false,
    fetchImpl: async (_url, init) => {
      requests.push({ body: JSON.parse(init.body) });
      return { ok: true, status: 200, async json() { return { messages: [{ id: "wamid.2" }] }; } };
    }
  });
  await clientNoBtn.sendOtpTemplate({ phoneDigits: "919876543210", otp: "111222" });
  assert.equal(requests[2].body.template.components.length, 1);
});

test("HTTP endpoints enforce method, 16KB body cap, malformed JSON rejection, and consent === true", async () => {
  const h = createHarness();

  // Wrong HTTP method
  {
    const req = makeMockReq({ method: "GET" });
    const res = makeMockRes();
    await h.reqHandler(req, res);
    assert.equal(res.statusCode, 405);
  }

  // Body > 16KB
  {
    const req = makeMockReq({
      method: "POST",
      rawBody: JSON.stringify({ pad: "a".repeat(17 * 1024) })
    });
    const res = makeMockRes();
    await h.reqHandler(req, res);
    assert.equal(res.statusCode, 413);
  }

  // Malformed JSON
  {
    const req = makeMockReq({ method: "POST", rawBody: "{bad json" });
    const res = makeMockRes();
    await h.reqHandler(req, res);
    assert.equal(res.statusCode, 400);
  }

  // Missing consent === true
  {
    const req = makeMockReq({
      method: "POST",
      body: { phone: "+919876543210", consent: "true", draft: makeValidDraft() }
    });
    const res = makeMockRes();
    await h.reqHandler(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().ok, false);
  }
});

test("Full OTP request -> verify -> send happy path & concurrent replay protection", async () => {
  const h = createHarness();
  const phone = "+91 98765 43210";
  const draft = makeValidDraft();

  // 1. Request OTP
  const req1 = makeMockReq({ body: { phone, consent: true, draft } });
  const res1 = makeMockRes();
  await h.reqHandler(req1, res1);
  assert.equal(res1.statusCode, 200);
  const body1 = res1.json();
  assert.equal(body1.ok, true);
  assert.ok(body1.challengeId);
  assert.equal(body1.expiresInSeconds, 300);
  assert.equal(body1.resendCooldownSeconds, 60);

  // 2. Verify OTP
  const req2 = makeMockReq({
    body: { challengeId: body1.challengeId, otp: "482913", phone, draft }
  });
  const res2 = makeMockRes();
  await h.verHandler(req2, res2);
  assert.equal(res2.statusCode, 200);
  const body2 = res2.json();
  assert.equal(body2.ok, true);
  assert.ok(body2.verificationToken);
  assert.equal(body2.expiresInSeconds, 600);

  // Reusing same OTP challenge must fail
  const req2Replay = makeMockReq({
    body: { challengeId: body1.challengeId, otp: "482913", phone, draft }
  });
  const res2Replay = makeMockRes();
  await h.verHandler(req2Replay, res2Replay);
  assert.equal(res2Replay.statusCode, 400);

  // 3. Concurrent /api/enquiry/send with same verificationToken: only ONE succeeds & calls Meta
  const rA = makeMockReq({ body: { verificationToken: body2.verificationToken, phone, draft } });
  const sA = makeMockRes();
  const rB = makeMockReq({ body: { verificationToken: body2.verificationToken, phone, draft } });
  const sB = makeMockRes();
  await Promise.all([h.sndHandler(rA, sA), h.sndHandler(rB, sB)]);

  const statuses = [sA.statusCode, sB.statusCode].sort();
  assert.deepEqual(statuses, [200, 409]);
  const enquirySends = h.sentCalls.filter((c) => c.type === "enquiry");
  assert.equal(enquirySends.length, 1);
  const okBody = sA.statusCode === 200 ? sA.json() : sB.json();
  assert.equal(okBody.ok, true);
  assert.ok(okBody.messageId);
});

test("OTP expiry, max attempts (5), draft/phone binding, and verification token expiry", async () => {
  // Expiry test
  {
    const h = createHarness();
    const draft = makeValidDraft();
    const phone = "+919876543210";

    const r1 = makeMockRes();
    await h.reqHandler(makeMockReq({ body: { phone, consent: true, draft } }), r1);
    const { challengeId } = r1.json();

    h.advanceSeconds(301);
    const r2 = makeMockRes();
    await h.verHandler(makeMockReq({ body: { challengeId, otp: "482913", phone, draft } }), r2);
    assert.equal(r2.statusCode, 400);
  }

  // Max attempts test (5 wrong attempts locks challenge)
  {
    const h = createHarness();
    const draft = makeValidDraft();
    const phone = "+919876543210";

    const r1 = makeMockRes();
    await h.reqHandler(makeMockReq({ body: { phone, consent: true, draft } }), r1);
    const { challengeId } = r1.json();

    for (let i = 1; i <= 5; i += 1) {
      const rBad = makeMockRes();
      await h.verHandler(makeMockReq({ body: { challengeId, otp: "000000", phone, draft } }), rBad);
      assert.equal(rBad.statusCode, i < 5 ? 400 : 429);
    }

    // Even the right OTP is now blocked
    const rGoodAfterLock = makeMockRes();
    await h.verHandler(
      makeMockReq({ body: { challengeId, otp: "482913", phone, draft } }),
      rGoodAfterLock
    );
    assert.equal(rGoodAfterLock.statusCode, 429);
  }

  // Draft & phone binding + verificationToken expiry
  {
    const h = createHarness();
    const draft = makeValidDraft();
    const phone = "+919876543210";

    const r1 = makeMockRes();
    await h.reqHandler(makeMockReq({ body: { phone, consent: true, draft } }), r1);
    const { challengeId } = r1.json();

    // Verify fails if draft changed
    const rMismatchVerify = makeMockRes();
    await h.verHandler(
      makeMockReq({
        body: {
          challengeId,
          otp: "482913",
          phone,
          draft: makeValidDraft({ quantities: { "til-175": 99, "khus-khus": 2 } })
        }
      }),
      rMismatchVerify
    );
    assert.equal(rMismatchVerify.statusCode, 400);

    // Verify succeeds with matching draft
    const r2 = makeMockRes();
    await h.verHandler(makeMockReq({ body: { challengeId, otp: "482913", phone, draft } }), r2);
    const { verificationToken } = r2.json();

    // Send fails if phone or draft changed after verification
    const rMismatchSend = makeMockRes();
    await h.sndHandler(
      makeMockReq({
        body: {
          verificationToken,
          phone: "+919811111111",
          draft
        }
      }),
      rMismatchSend
    );
    assert.equal(rMismatchSend.statusCode, 400);

    // Advance past 600s verification token TTL
    h.advanceSeconds(601);
    const rExpiredSend = makeMockRes();
    await h.sndHandler(makeMockReq({ body: { verificationToken, phone, draft } }), rExpiredSend);
    assert.equal(rExpiredSend.statusCode, 401);
  }
});

test("Resend cooldown (60s), phone rate limit (5/hr), IP rate limit (10/hr), and safe Meta failure handling", async () => {
  const h = createHarness();
  const draft = makeValidDraft();

  // Meta failure on OTP request: generic error, no secret/token leak, cooldown released
  h.setOtpFail(true);
  const rFail = makeMockRes();
  await h.reqHandler(
    makeMockReq({ body: { phone: "+919876543210", consent: true, draft } }),
    rFail
  );
  assert.equal(rFail.statusCode, 502);
  assert.ok(!rFail.bodyText.includes("secret-token"));
  assert.ok(!rFail.bodyText.includes("WHATSAPP_ACCESS_TOKEN"));

  // Immediate retry succeeds once Meta recovers because cooldown was released
  h.setOtpFail(false);
  const rOk = makeMockRes();
  await h.reqHandler(
    makeMockReq({ body: { phone: "+919876543210", consent: true, draft } }),
    rOk
  );
  assert.equal(rOk.statusCode, 200);

  // Cooldown blocks immediate second request within 60s
  const rCd = makeMockRes();
  await h.reqHandler(
    makeMockReq({ body: { phone: "+919876543210", consent: true, draft } }),
    rCd
  );
  assert.equal(rCd.statusCode, 429);
  assert.ok(Number(rCd.headers["retry-after"]) > 0);

  // Phone hourly limit: 5/hr (already 2 counted above: 1 failed + 1 succeeded; 3 more allowed after cooldowns)
  for (let i = 0; i < 3; i += 1) {
    h.advanceSeconds(61);
    const r = makeMockRes();
    await h.reqHandler(
      makeMockReq({ body: { phone: "+919876543210", consent: true, draft } }),
      r
    );
    assert.equal(r.statusCode, 200);
  }
  h.advanceSeconds(61);
  const rPhoneLimit = makeMockRes();
  await h.reqHandler(
    makeMockReq({ body: { phone: "+919876543210", consent: true, draft } }),
    rPhoneLimit
  );
  assert.equal(rPhoneLimit.statusCode, 429);

  // IP hourly limit: 10/hr across different phones (5 already used from 203.0.113.10)
  for (let i = 0; i < 5; i += 1) {
    const r = makeMockRes();
    await h.reqHandler(
      makeMockReq({ body: { phone: `+91987650000${i}`, consent: true, draft } }),
      r
    );
    assert.equal(r.statusCode, 200);
  }
  const rIpLimit = makeMockRes();
  await h.reqHandler(
    makeMockReq({ body: { phone: "+919876500099", consent: true, draft } }),
    rIpLimit
  );
  assert.equal(rIpLimit.statusCode, 429);

  // Meta failure on enquiry/send returns 502 and never returns ok:true
  const h2 = createHarness({ enquiryFail: true });
  const reqOtp = makeMockRes();
  await h2.reqHandler(
    makeMockReq({ body: { phone: "+919811122233", consent: true, draft } }),
    reqOtp
  );
  const verOtp = makeMockRes();
  await h2.verHandler(
    makeMockReq({ body: { challengeId: reqOtp.json().challengeId, otp: "482913", phone: "+919811122233", draft } }),
    verOtp
  );
  const sndRes = makeMockRes();
  await h2.sndHandler(
    makeMockReq({ body: { verificationToken: verOtp.json().verificationToken, phone: "+919811122233", draft } }),
    sndRes
  );
  assert.equal(sndRes.statusCode, 502);
  assert.equal(sndRes.json().ok, false);
});

test("WhatsApp webhook verifies subscribe token and X-Hub-Signature-256 without logging PII", async () => {
  const logs = [];
  const handler = webhookHandler.createHandler({
    config: {
      metaVerifyToken: TEST_VERIFY_TOKEN,
      metaAppSecret: TEST_APP_SECRET
    },
    log: (entry) => logs.push(entry)
  });

  // GET valid verification
  {
    const req = makeMockReq({
      method: "GET",
      url: `/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=challenge_123`
    });
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.bodyText, "challenge_123");
  }

  // GET invalid token
  {
    const req = makeMockReq({
      method: "GET",
      url: "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge_123"
    });
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 403);
  }

  // POST invalid signature
  const payloadStr = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              statuses: [
                {
                  id: "wamid.status.1",
                  status: "delivered",
                  timestamp: "1700000123",
                  recipient_id: "919876543210",
                  errors: [{ code: 131047 }]
                }
              ]
            }
          }
        ]
      }
    ]
  });

  {
    const req = makeMockReq({
      method: "POST",
      rawBody: payloadStr,
      headers: { "x-hub-signature-256": "sha256=deadbeef" }
    });
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 401);
  }

  // POST valid signature logs status without PII
  {
    const sig =
      "sha256=" +
      crypto.createHmac("sha256", TEST_APP_SECRET).update(Buffer.from(payloadStr, "utf8")).digest("hex");
    const req = makeMockReq({
      method: "POST",
      rawBody: payloadStr,
      headers: { "x-hub-signature-256": sig }
    });
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().ok, true);
    assert.equal(logs.length, 1);
    const serializedLog = JSON.stringify(logs[0]);
    assert.ok(serializedLog.includes("wamid.status.1"));
    assert.ok(serializedLog.includes("delivered"));
    assert.ok(!serializedLog.includes("919876543210"));
    assert.ok(!serializedLog.includes("recipient_id"));
  }
});

test("Frontend script.js OTP flow transitions states, invalidates on changes, and shows success only after /api/enquiry/send", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const { EventEmitter } = require("node:events");
  const scriptSrc = fs.readFileSync(path.join(__dirname, "..", "script.js"), "utf8");

  function makeEl(tag, attrs = {}) {
    const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const emitter = new EventEmitter();
    const classSet = new Set();
    return {
      tagName: tag.toUpperCase(),
      value: attrs.value || "",
      checked: Boolean(attrs.checked),
      hidden: Boolean(attrs.hidden),
      disabled: false,
      textContent: "",
      children: [],
      elements: {},
      classList: {
        add: (c) => classSet.add(c),
        remove: (c) => classSet.delete(c),
        contains: (c) => classSet.has(c),
        toggle: (c, f) => (f === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : f ? classSet.add(c) : classSet.delete(c))
      },
      get className() {
        return Array.from(classSet).join(" ");
      },
      set className(val) {
        classSet.clear();
        String(val).split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
      },
      getAttribute: (n) => (attrMap.has(n.toLowerCase()) ? attrMap.get(n.toLowerCase()) : null),
      setAttribute: (n, v) => attrMap.set(n.toLowerCase(), String(v)),
      removeAttribute: (n) => attrMap.delete(n.toLowerCase()),
      appendChild: (c) => c,
      addEventListener: (t, fn) => emitter.on(t, fn),
      dispatchEvent: (e) => emitter.emit(e.type, e),
      closest: () => null,
      focus: () => {}
    };
  }

  const formStatus = makeEl("div", { id: "form-status" });
  const tilCardBtn = makeEl("button", { class: "btn btn-outline product-select-btn js-select-sku", "data-sku-id": "til-175" });
  const phoneInput = makeEl("input", { id: "quote-phone", value: "+91 98765 43210" });
  const consentInput = makeEl("input", { id: "quote-consent", type: "checkbox" });
  consentInput.checked = true;
  const sendOtpBtn = makeEl("button", { id: "send-otp-btn" });
  const otpStep = makeEl("div", { id: "otp-step", hidden: true });
  const otpMeta = makeEl("p", { id: "otp-meta" });
  const otpInput = makeEl("input", { id: "quote-otp" });
  const verifyOtpBtn = makeEl("button", { id: "verify-otp-btn" });
  const verifiedStep = makeEl("div", { id: "verified-step", hidden: true });
  const sendVerifiedBtn = makeEl("button", { id: "send-verified-btn" });
  const quoteForm = makeEl("form", { id: "quote-form" });
  quoteForm.elements = {
    buyerType: makeEl("select", { value: "Wholesaler / Bulk" }),
    name: makeEl("input"),
    firm: makeEl("input"),
    city: makeEl("input", { value: "Meerut" }),
    message: makeEl("textarea")
  };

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
    ["send-verified-btn", sendVerifiedBtn]
  ]);
  const docEmitter = new EventEmitter();
  const fetchCalls = [];

  const context = vm.createContext({
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel === ".js-select-sku") return [tilCardBtn];
        return [];
      },
      createElement: (tag) => makeEl(tag),
      createTextNode: (t) => ({ nodeType: 3, textContent: t }),
      addEventListener: (t, fn) => docEmitter.on(t, fn)
    },
    window: { open: () => {} },
    fetch: async (url, init) => {
      fetchCalls.push({ url, body: JSON.parse(init.body) });
      if (url === "/api/otp/request") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, challengeId: "ch-ui-1", expiresInSeconds: 300, resendCooldownSeconds: 60 };
          }
        };
      }
      if (url === "/api/otp/verify") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, verificationToken: "vt-ui-1", expiresInSeconds: 600 };
          }
        };
      }
      if (url === "/api/enquiry/send") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, messageId: "wamid.ui.999" };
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

  vm.runInContext(scriptSrc, context);
  docEmitter.emit("DOMContentLoaded");

  // Step 1: Request OTP
  sendOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "/api/otp/request");
  assert.equal(otpStep.hidden, false);
  assert.equal(verifiedStep.hidden, true);
  assert.ok(!formStatus.classList.contains("is-success"));

  // Editing phone invalidates active OTP state
  phoneInput.value = "+91 98765 00000";
  phoneInput.dispatchEvent({ type: "input" });
  assert.equal(otpStep.hidden, true);

  // Request again and verify OTP
  sendOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  otpInput.value = "123456";
  verifyOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(otpStep.hidden, true);
  assert.equal(verifiedStep.hidden, false);
  assert.ok(!formStatus.classList.contains("is-success"));

  // Send Verified Enquiry
  quoteForm.dispatchEvent({ type: "submit", preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls[fetchCalls.length - 1].url, "/api/enquiry/send");
  assert.equal(formStatus.classList.contains("is-success"), true);
  assert.match(formStatus.textContent, /wamid\.ui\.999/);
});

test("Regression: webhook ignores pre-parsed req.body, exports bodyParser:false, and enforces raw stream HMAC", async () => {
  assert.equal(webhookHandler.config.api.bodyParser, false);

  const handler = webhookHandler.createHandler({
    config: { metaAppSecret: TEST_APP_SECRET }
  });

  // Raw JSON contains escaped slash and extra whitespace that JSON.stringify(req.body) would alter
  const rawPayload = '{ "object": "whatsapp_business_account", "url": "https:\\/\\/example.com", "entry": [] }';
  const sig =
    "sha256=" +
    crypto.createHmac("sha256", TEST_APP_SECRET).update(Buffer.from(rawPayload, "utf8")).digest("hex");

  const req = makeMockReq({
    method: "POST",
    rawBody: rawPayload,
    headers: { "x-hub-signature-256": sig, "X-Content-Type-Options": "nosniff" }
  });
  Object.defineProperty(req, "body", {
    get() {
      throw new Error("req.body must not be accessed for webhook signature verification");
    }
  });

  const res = makeMockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["x-content-type-options"], "nosniff");
});

test("Regression: concurrent /api/otp/verify burst cannot bypass OTP_MAX_ATTEMPTS", async () => {
  const h = createHarness();
  const phone = "+919876543210";
  const draft = makeValidDraft();

  const rReq = makeMockRes();
  await h.reqHandler(makeMockReq({ body: { phone, consent: true, draft } }), rReq);
  const { challengeId } = rReq.json();

  // Fire 10 concurrent wrong guesses simultaneously; max attempts is 5
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => {
      const res = makeMockRes();
      return h.verHandler(
        makeMockReq({ body: { challengeId, otp: String(i).padStart(6, "0"), phone, draft } }),
        res
      ).then(() => res.statusCode);
    })
  );

  const fourHundreds = results.filter((s) => s === 400).length;
  const fourTwentyNines = results.filter((s) => s === 429).length;
  assert.equal(fourHundreds, 4);
  assert.equal(fourTwentyNines, 6);

  // Even the correct OTP is now locked
  const rAfter = makeMockRes();
  await h.verHandler(makeMockReq({ body: { challengeId, otp: "482913", phone, draft } }), rAfter);
  assert.equal(rAfter.statusCode, 429);

  // 5th attempt succeeds if it is the correct OTP
  h.advanceSeconds(61);
  const rReq2 = makeMockRes();
  await h.reqHandler(makeMockReq({ body: { phone, consent: true, draft } }), rReq2);
  const ch2 = rReq2.json().challengeId;
  for (let i = 0; i < 4; i += 1) {
    const rBad = makeMockRes();
    await h.verHandler(makeMockReq({ body: { challengeId: ch2, otp: "000000", phone, draft } }), rBad);
    assert.equal(rBad.statusCode, 400);
  }
  const rFifthGood = makeMockRes();
  await h.verHandler(makeMockReq({ body: { challengeId: ch2, otp: "482913", phone, draft } }), rFifthGood);
  assert.equal(rFifthGood.statusCode, 200);
});

test("Regression: missing Meta credentials fail before burning rate limits or verification tokens, and fetch uses timeout signals", async () => {
  const prevTok = process.env.WHATSAPP_ACCESS_TOKEN;
  const prevId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const prevInbox = process.env.BUSINESS_WA_INBOX_NUMBER;
  const prevBtn = process.env.WHATSAPP_OTP_INCLUDE_BUTTON;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  process.env.BUSINESS_WA_INBOX_NUMBER = "invalid";
  process.env.WHATSAPP_OTP_INCLUDE_BUTTON = "false ";

  try {
    const store = createMemoryStore();
    const waReal = createWhatsAppClient({
      fetchImpl: async () => {
        throw new Error("Should not fetch without credentials");
      }
    });
    const svc = createOtpService({
      store,
      whatsapp: waReal,
      generateOtp: () => "111222",
      config: { otpHmacSecret: TEST_SECRET }
    });

    const draft = makeValidDraft();
    const phone = "+919876543210";

    // Should return 500 without incrementing phone/IP rate limits
    for (let i = 0; i < 12; i += 1) {
      const r = await svc.requestOtp({ phone, consent: true, draft, clientIp: "1.2.3.4" });
      assert.equal(r.status, 500);
    }

    // Valid token should NOT be burned if enquiry client lacks credentials
    await store.saveVerificationToken(
      crypto.createHash("sha256").update("tok-1").digest("hex").replace(/^/, "otp:vtoken:"),
      { phoneDigits: "919876543210", draftHash: validateAndCanonicalizeDraft(draft).draftHash, used: false },
      600
    );
    const sendRes = await svc.sendVerifiedEnquiry({ verificationToken: "tok-1", phone, draft });
    assert.equal(sendRes.status, 500);

    // sendOtpTemplate ignores invalid BUSINESS_WA_INBOX_NUMBER and trims WHATSAPP_OTP_INCLUDE_BUTTON="false "
    let seenSignal = null;
    let sentBody = null;
    const waOtp = createWhatsAppClient({
      accessToken: "tok",
      phoneNumberId: "123",
      fetchImpl: async (_url, init) => {
        seenSignal = init.signal;
        sentBody = JSON.parse(init.body);
        return { ok: true, status: 200, async json() { return { messages: [{ id: "wamid.1" }] }; } };
      }
    });
    await waOtp.sendOtpTemplate({ phoneDigits: "919876543210", otp: "111222" });
    assert.ok(seenSignal instanceof AbortSignal);
    assert.equal(sentBody.template.components.length, 1);
  } finally {
    if (prevTok !== undefined) process.env.WHATSAPP_ACCESS_TOKEN = prevTok;
    else delete process.env.WHATSAPP_ACCESS_TOKEN;
    if (prevId !== undefined) process.env.WHATSAPP_PHONE_NUMBER_ID = prevId;
    else delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (prevInbox !== undefined) process.env.BUSINESS_WA_INBOX_NUMBER = prevInbox;
    else delete process.env.BUSINESS_WA_INBOX_NUMBER;
    if (prevBtn !== undefined) process.env.WHATSAPP_OTP_INCLUDE_BUTTON = prevBtn;
    else delete process.env.WHATSAPP_OTP_INCLUDE_BUTTON;
  }
});

test("Regression: strict draft validation, config min bounds, IP header precedence, and readJsonBody guards", async () => {
  // Permissive coercion rejected
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": true } })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": [5] } })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": "5.0" } })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": "5" } })).valid, true);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ city: { bad: 1 } })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ rusks: [123] })).valid, false);

  // Config min bounds & camelCase overrides
  const cfg = getServiceConfig({
    OTP_TTL_SECONDS: 0,
    OTP_MAX_ATTEMPTS: 0,
    VERIFICATION_TOKEN_TTL_SECONDS: 0,
    OTP_RESEND_COOLDOWN_SECONDS: 0,
    otpMaxAttempts: 7
  });
  assert.equal(cfg.otpTtlSeconds, 300);
  assert.equal(cfg.otpMaxAttempts, 7);
  assert.equal(cfg.verificationTokenTtlSeconds, 600);
  assert.equal(cfg.resendCooldownSeconds, 0);

  // IP precedence: x-vercel-forwarded-for > x-real-ip > x-forwarded-for
  assert.equal(
    getClientIp({
      headers: {
        "x-forwarded-for": "9.9.9.9",
        "x-real-ip": "8.8.8.8",
        "x-vercel-forwarded-for": "7.7.7.7, 10.0.0.1"
      }
    }),
    "7.7.7.7"
  );
  assert.equal(
    getClientIp({ headers: { "x-forwarded-for": "9.9.9.9", "x-real-ip": "8.8.8.8" } }),
    "8.8.8.8"
  );

  // readJsonBody enforces content-length before reading req.body and catches throwing getters
  await assert.rejects(
    () => readJsonBody({ headers: { "content-length": String(20 * 1024) }, body: { a: 1 } }),
    (err) => err.status === 413
  );
  await assert.rejects(
    () =>
      readJsonBody({
        headers: {},
        get body() {
          throw new SyntaxError("Bad JSON");
        }
      }),
    (err) => err.status === 400
  );
});

test("Regression: frontend clears verificationToken on 502, clears challengeId on 429, clears otp error on input, and focuses visible otpInput", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const { EventEmitter } = require("node:events");
  const scriptSrc = fs.readFileSync(path.join(__dirname, "..", "script.js"), "utf8");

  let otpFocusedWhileVisible = false;
  function makeEl(tag, attrs = {}) {
    const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const emitter = new EventEmitter();
    const classSet = new Set();
    return {
      tagName: tag.toUpperCase(),
      value: attrs.value || "",
      checked: Boolean(attrs.checked),
      hidden: Boolean(attrs.hidden),
      disabled: false,
      textContent: "",
      elements: {},
      classList: {
        add: (c) => classSet.add(c),
        remove: (c) => classSet.delete(c),
        contains: (c) => classSet.has(c),
        toggle: (c, f) => (f === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : f ? classSet.add(c) : classSet.delete(c))
      },
      get className() {
        return Array.from(classSet).join(" ");
      },
      set className(val) {
        classSet.clear();
        String(val).split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
      },
      getAttribute: (n) => (attrMap.has(n.toLowerCase()) ? attrMap.get(n.toLowerCase()) : null),
      setAttribute: (n, v) => attrMap.set(n.toLowerCase(), String(v)),
      removeAttribute: (n) => attrMap.delete(n.toLowerCase()),
      appendChild: (c) => c,
      addEventListener: (t, fn) => emitter.on(t, fn),
      dispatchEvent: (e) => emitter.emit(e.type, e),
      closest: () => null,
      focus: () => {}
    };
  }

  const formStatus = makeEl("div", { id: "form-status" });
  const errorOtp = makeEl("p", { id: "error-otp" });
  const tilCardBtn = makeEl("button", { class: "btn btn-outline product-select-btn js-select-sku", "data-sku-id": "til-175" });
  const phoneInput = makeEl("input", { id: "quote-phone", value: "+91 98765 43210" });
  const consentInput = makeEl("input", { id: "quote-consent", type: "checkbox" });
  consentInput.checked = true;
  const sendOtpBtn = makeEl("button", { id: "send-otp-btn" });
  const otpStep = makeEl("div", { id: "otp-step", hidden: true });
  const otpInput = makeEl("input", { id: "quote-otp" });
  otpInput.focus = () => {
    otpFocusedWhileVisible = otpStep.hidden === false;
  };
  const verifyOtpBtn = makeEl("button", { id: "verify-otp-btn" });
  const verifiedStep = makeEl("div", { id: "verified-step", hidden: true });
  const sendVerifiedBtn = makeEl("button", { id: "send-verified-btn" });
  const quoteForm = makeEl("form", { id: "quote-form" });
  quoteForm.elements = {
    buyerType: makeEl("select", { value: "Wholesaler / Bulk" }),
    name: makeEl("input"),
    firm: makeEl("input"),
    city: makeEl("input"),
    message: makeEl("textarea")
  };

  const byId = new Map([
    ["quote-form", quoteForm],
    ["form-status", formStatus],
    ["error-otp", errorOtp],
    ["quote-phone", phoneInput],
    ["quote-consent", consentInput],
    ["send-otp-btn", sendOtpBtn],
    ["otp-step", otpStep],
    ["quote-otp", otpInput],
    ["verify-otp-btn", verifyOtpBtn],
    ["verified-step", verifiedStep],
    ["send-verified-btn", sendVerifiedBtn]
  ]);
  const docEmitter = new EventEmitter();
  let verifyStatus = 429;

  const context = vm.createContext({
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel === ".js-select-sku") return [tilCardBtn];
        return [];
      },
      createElement: (tag) => makeEl(tag),
      createTextNode: (t) => ({ nodeType: 3, textContent: t }),
      addEventListener: (t, fn) => docEmitter.on(t, fn)
    },
    window: { open: () => {} },
    fetch: async (url) => {
      if (url === "/api/otp/request") {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, challengeId: "ch-ui-2", expiresInSeconds: 300, resendCooldownSeconds: 60 };
          }
        };
      }
      if (url === "/api/otp/verify") {
        if (verifyStatus === 429) {
          return {
            ok: false,
            status: 429,
            async json() {
              return { ok: false, error: "Too many incorrect attempts." };
            }
          };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, verificationToken: "vt-ui-2", expiresInSeconds: 600 };
          }
        };
      }
      if (url === "/api/enquiry/send") {
        return {
          ok: false,
          status: 502,
          async json() {
            return { ok: false, error: "Upstream failure" };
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

  vm.runInContext(scriptSrc, context);
  docEmitter.emit("DOMContentLoaded");

  // 1. Request OTP focuses otpInput after otpStep becomes visible
  sendOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(otpFocusedWhileVisible, true);

  // 2. Verify 429 hides otpStep and clears error on input
  otpInput.value = "000000";
  verifyOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(otpStep.hidden, true);
  assert.equal(errorOtp.textContent, "Too many incorrect attempts.");
  otpInput.dispatchEvent({ type: "input" });
  assert.equal(errorOtp.textContent, "");

  // 3. Verify 200 then Send 502 clears verificationToken and hides verifiedStep
  verifyStatus = 200;
  sendOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  otpInput.value = "123456";
  verifyOtpBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(verifiedStep.hidden, false);

  quoteForm.dispatchEvent({ type: "submit", preventDefault: () => {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(verifiedStep.hidden, true);
  assert.equal(formStatus.classList.contains("is-error"), true);
});

test("OTP generation uses 6 digits and store persists only HMAC hash (never plaintext)", async () => {
  const baseStore = createMemoryStore();
  const savedChallenges = [];
  const wrappedStore = {
    ...baseStore,
    async saveChallenge(key, data, ttl) {
      savedChallenges.push({ key, data: JSON.parse(JSON.stringify(data)), ttl });
      return baseStore.saveChallenge(key, data, ttl);
    }
  };

  const sentOtps = [];
  const service = createOtpService({
    store: wrappedStore,
    whatsapp: {
      async sendOtpTemplate({ otp }) {
        sentOtps.push(otp);
        return { messageId: "wamid.otp.gen" };
      },
      async sendEnquiryTemplate() {
        return { messageId: "wamid.enq.gen" };
      }
    },
    config: { otpHmacSecret: TEST_SECRET, resendCooldownSeconds: 0 }
  });

  const draft = makeValidDraft();
  for (let i = 0; i < 3; i += 1) {
    const res = await service.requestOtp({
      phone: "+91 98765 43210",
      consent: true,
      draft,
      clientIp: "198.51.100.1"
    });
    assert.equal(res.status, 200);
    const otp = sentOtps[i];
    assert.match(otp, /^\d{6}$/);

    const saved = savedChallenges[i].data;
    assert.equal(saved.otp, undefined);
    assert.match(saved.otpHmac, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(saved).includes(otp));
    assert.equal(
      saved.otpHmac,
      computeOtpHmac({
        secret: TEST_SECRET,
        challengeId: res.body.challengeId,
        phoneDigits: "919876543210",
        draftHash: validateAndCanonicalizeDraft(draft).draftHash,
        otp
      })
    );
  }
});

test("Draft binding rejects changing SKU, qty, contact, or phone after OTP request and after verification", async () => {
  const h = createHarness();
  const phone = "+91 98765 43210";
  const draft = makeValidDraft();

  const rReq = makeMockRes();
  await h.reqHandler(makeMockReq({ body: { phone, consent: true, draft } }), rReq);
  const { challengeId } = rReq.json();

  // Changing SKU, qty, contact fields, or phone before /api/otp/verify must reject
  const mutations = [
    { label: "sku", phone, draft: makeValidDraft({ rusks: ["elaichi"] }) },
    { label: "qty", phone, draft: makeValidDraft({ quantities: { "til-175": 9, "khus-khus": 2 } }) },
    { label: "contact-name", phone, draft: makeValidDraft({ name: "Different Name" }) },
    { label: "contact-firm", phone, draft: makeValidDraft({ firm: "Other Firm" }) },
    { label: "contact-city", phone, draft: makeValidDraft({ city: "Delhi" }) },
    { label: "phone", phone: "+91 98111 11111", draft }
  ];

  for (const m of mutations) {
    const rBad = makeMockRes();
    await h.verHandler(
      makeMockReq({ body: { challengeId, otp: "482913", phone: m.phone, draft: m.draft } }),
      rBad
    );
    assert.equal(rBad.statusCode, 400, `Expected verify 400 on mutated ${m.label}`);
  }

  // Fresh challenge -> verify with original phone + draft
  h.advanceSeconds(61);
  const rReq2 = makeMockRes();
  await h.reqHandler(makeMockReq({ body: { phone, consent: true, draft } }), rReq2);
  const rVer = makeMockRes();
  await h.verHandler(
    makeMockReq({ body: { challengeId: rReq2.json().challengeId, otp: "482913", phone, draft } }),
    rVer
  );
  assert.equal(rVer.statusCode, 200);
  const { verificationToken } = rVer.json();

  // Changing SKU, qty, contact fields, or phone before /api/enquiry/send must reject
  for (const m of mutations) {
    const rBadSend = makeMockRes();
    await h.sndHandler(
      makeMockReq({ body: { verificationToken, phone: m.phone, draft: m.draft } }),
      rBadSend
    );
    assert.equal(rBadSend.statusCode, 400, `Expected send 400 on mutated ${m.label}`);
  }

  // Missing or unknown token rejected with 401
  const rMissingTok = makeMockRes();
  await h.sndHandler(makeMockReq({ body: { phone, draft } }), rMissingTok);
  assert.equal(rMissingTok.statusCode, 401);

  const rUnknownTok = makeMockRes();
  await h.sndHandler(makeMockReq({ body: { verificationToken: "unknown-token", phone, draft } }), rUnknownTok);
  assert.equal(rUnknownTok.statusCode, 401);

  // Original verified payload succeeds once, then sequential replay returns 409
  const rSendOk = makeMockRes();
  await h.sndHandler(makeMockReq({ body: { verificationToken, phone, draft } }), rSendOk);
  assert.equal(rSendOk.statusCode, 200);

  const rSendReplay = makeMockRes();
  await h.sndHandler(makeMockReq({ body: { verificationToken, phone, draft } }), rSendReplay);
  assert.equal(rSendReplay.statusCode, 409);
});

test("End-to-end /api/enquiry/send forwards exact product names, variants, quantities, and customer number to Meta template", async () => {
  const metaPayloads = [];
  const store = createMemoryStore();
  const whatsapp = createWhatsAppClient({
    accessToken: "meta-tok",
    phoneNumberId: "123456",
    apiVersion: "v21.0",
    otpTemplateName: "real_rusk_otp",
    otpTemplateLang: "en_US",
    enquiryTemplateName: "real_rusk_wholesale_enquiry",
    enquiryTemplateLang: "en",
    businessInboxNumber: "919897243318",
    fetchImpl: async (_url, init) => {
      metaPayloads.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        async json() {
          return { messages: [{ id: `wamid.e2e.${metaPayloads.length}` }] };
        }
      };
    }
  });

  const service = createOtpService({
    store,
    whatsapp,
    generateOtp: () => "739104",
    config: { otpHmacSecret: TEST_SECRET }
  });

  const reqH = requestHandler.createHandler({ service });
  const verH = verifyHandler.createHandler({ service });
  const sndH = sendHandler.createHandler({ service });

  const phone = "+91 98765 43210";
  const draft = {
    buyerType: "New Distributor",
    firm: "Meerut Agro",
    name: "Vikram",
    city: "Ghaziabad",
    rusks: ["khus-khus", "elaichi", "til-70", "til-175", "bun", "classic"],
    quantities: { "khus-khus": 1, elaichi: 2, "til-70": 3, "til-175": 4, bun: 5, classic: 2 },
    message: "Send wholesale slab"
  };

  const r1 = makeMockRes();
  await reqH(makeMockReq({ body: { phone, consent: true, draft } }), r1);
  assert.equal(r1.statusCode, 200);

  const r2 = makeMockRes();
  await verH(
    makeMockReq({ body: { challengeId: r1.json().challengeId, otp: "739104", phone, draft } }),
    r2
  );
  assert.equal(r2.statusCode, 200);

  const r3 = makeMockRes();
  await sndH(
    makeMockReq({ body: { verificationToken: r2.json().verificationToken, phone, draft } }),
    r3
  );
  assert.equal(r3.statusCode, 200);
  assert.equal(metaPayloads.length, 2);

  const enquiryMsg = metaPayloads[1];
  assert.equal(enquiryMsg.to, "919897243318");
  assert.equal(enquiryMsg.template.name, "real_rusk_wholesale_enquiry");
  const params = enquiryMsg.template.components[0].parameters.map((p) => p.text);
  assert.equal(params[0], "+919876543210");
  assert.equal(params[1], "New Distributor");
  assert.equal(params[2], "Meerut Agro");
  assert.equal(params[3], "Vikram");
  assert.equal(params[4], "Ghaziabad");
  assert.match(params[5], /Gold Rusk \(300g\): 5 boxes/);
  assert.match(params[5], /Elaichi Rusk \(350g\): 2 boxes/);
  assert.match(params[5], /Khus Khus Rusk \(350g\): 1 box/);
  assert.match(params[5], /Til Rusk 175g: 4 boxes/);
  assert.match(params[5], /Til Rusk 70g: 3 boxes/);
  assert.match(params[5], /Classic Rusk \(225g\): 2 boxes/);
  assert.equal(params[6], "Send wholesale slab");
});

test("End-to-end /api/otp/request -> /api/otp/verify -> /api/enquiry/send works with rusks: [] and passes Full catalog", async () => {
  const metaPayloads = [];
  const store = createMemoryStore();
  const whatsapp = createWhatsAppClient({
    accessToken: "meta-tok",
    phoneNumberId: "123456",
    apiVersion: "v21.0",
    otpTemplateName: "real_rusk_otp",
    otpTemplateLang: "en_US",
    enquiryTemplateName: "real_rusk_wholesale_enquiry",
    enquiryTemplateLang: "en",
    businessInboxNumber: "919897243318",
    fetchImpl: async (_url, init) => {
      metaPayloads.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        async json() {
          return { messages: [{ id: `wamid.fullcat.${metaPayloads.length}` }] };
        }
      };
    }
  });

  const service = createOtpService({
    store,
    whatsapp,
    generateOtp: () => "654321",
    config: { otpHmacSecret: TEST_SECRET }
  });

  const reqH = requestHandler.createHandler({ service });
  const verH = verifyHandler.createHandler({ service });
  const sndH = sendHandler.createHandler({ service });

  const phone = "+91 98765 43210";
  const draft = {
    buyerType: "Retailer / Shop",
    firm: "Sharma Kirana",
    name: "Amit",
    city: "Meerut",
    rusks: [],
    quantities: {},
    message: "Please share rate card"
  };

  const r1 = makeMockRes();
  await reqH(makeMockReq({ body: { phone, consent: true, draft } }), r1);
  assert.equal(r1.statusCode, 200);

  const r2 = makeMockRes();
  await verH(
    makeMockReq({ body: { challengeId: r1.json().challengeId, otp: "654321", phone, draft } }),
    r2
  );
  assert.equal(r2.statusCode, 200);

  const r3 = makeMockRes();
  await sndH(
    makeMockReq({ body: { verificationToken: r2.json().verificationToken, phone, draft } }),
    r3
  );
  assert.equal(r3.statusCode, 200);
  assert.equal(metaPayloads.length, 2);

  const params = metaPayloads[1].template.components[0].parameters.map((p) => p.text);
  assert.equal(params[5], "Full catalog");
});

test("Edge cases: mixed unknown SKU, negative/non-numeric qty, missing consent, empty/array JSON, and webhook bounds", async () => {
  const h = createHarness();
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ rusks: ["til-175", "bad-sku"] })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": -1 } })).valid, false);
  assert.equal(validateAndCanonicalizeDraft(makeValidDraft({ quantities: { "til-175": "abc" } })).valid, false);

  for (const consent of [false, undefined, null]) {
    const res = makeMockRes();
    await h.reqHandler(makeMockReq({ body: { phone: "+919876543210", consent, draft: makeValidDraft() } }), res);
    assert.equal(res.statusCode, 400);
  }

  for (const opts of [
    { method: "POST" },
    { method: "POST", rawBody: "[]" }
  ]) {
    const res = makeMockRes();
    await h.reqHandler(makeMockReq(opts), res);
    assert.equal(res.statusCode, 400);
  }

  const wh = webhookHandler.createHandler({
    config: { metaVerifyToken: TEST_VERIFY_TOKEN, metaAppSecret: TEST_APP_SECRET }
  });

  const whBadMode = makeMockRes();
  await wh(
    makeMockReq({
      method: "GET",
      url: `/api/webhooks/whatsapp?hub.mode=unsubscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=ch`
    }),
    whBadMode
  );
  assert.equal(whBadMode.statusCode, 403);

  const whMissingSig = makeMockRes();
  await wh(makeMockReq({ method: "POST", rawBody: "{}" }), whMissingSig);
  assert.equal(whMissingSig.statusCode, 401);

  const whTooBig = makeMockRes();
  await wh(
    makeMockReq({ method: "POST", rawBody: "a".repeat(65 * 1024) }),
    whTooBig
  );
  assert.equal(whTooBig.statusCode, 413);
});
