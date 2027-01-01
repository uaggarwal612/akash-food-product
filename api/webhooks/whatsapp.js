const crypto = require("node:crypto");
const {
  HttpError,
  getServiceConfig,
  timingSafeEqualText,
  readRawBody,
  sendJson
} = require("../../lib/otp-service.js");

const MAX_WEBHOOK_BYTES = 64 * 1024;

function getQueryParam(req, name) {
  if (req && req.query && req.query[name] !== undefined) {
    const val = req.query[name];
    return Array.isArray(val) ? String(val[0] || "") : String(val);
  }
  try {
    const url = new URL(req.url || "/", "http://localhost");
    return url.searchParams.get(name) || "";
  } catch (_err) {
    return "";
  }
}

function sendText(res, status, text) {
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  };
  if (typeof res.writeHead === "function") {
    res.writeHead(status, headers);
  } else if (typeof res.status === "function" && typeof res.setHeader === "function") {
    res.status(status);
    for (const [k, v] of Object.entries(headers)) {
      res.setHeader(k, v);
    }
  }
  if (typeof res.end === "function") {
    res.end(text);
  } else if (typeof res.send === "function") {
    res.send(text);
  }
}

function extractSafeStatuses(payload) {
  const statuses = [];
  const entries = payload && Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = entry && Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change && change.value ? change.value : null;
      const items = value && Array.isArray(value.statuses) ? value.statuses : [];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const firstErr = Array.isArray(item.errors) && item.errors[0] ? item.errors[0] : null;
        statuses.push({
          id: typeof item.id === "string" ? item.id : undefined,
          status: typeof item.status === "string" ? item.status : undefined,
          timestamp: typeof item.timestamp === "string" ? item.timestamp : undefined,
          errorCode: firstErr && firstErr.code !== undefined ? firstErr.code : undefined
        });
      }
    }
  }
  return statuses;
}

function createHandler(deps = {}) {
  const log = deps.log || ((entry) => console.info(JSON.stringify(entry)));

  return async function handler(req, res) {
    const cfg = getServiceConfig(deps.config);

    if (req.method === "GET") {
      const mode = getQueryParam(req, "hub.mode");
      const verifyToken = getQueryParam(req, "hub.verify_token");
      const challenge = getQueryParam(req, "hub.challenge");

      if (
        mode === "subscribe" &&
        cfg.metaVerifyToken &&
        timingSafeEqualText(verifyToken, cfg.metaVerifyToken)
      ) {
        return sendText(res, 200, challenge);
      }
      return sendText(res, 403, "Forbidden");
    }

    if (req.method !== "POST") {
      return sendJson(res, 405, { ok: false, error: "Method not allowed." }, { Allow: "GET, POST" });
    }

    let rawBuf;
    try {
      rawBuf = await readRawBody(req, MAX_WEBHOOK_BYTES);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      return sendJson(res, status, { ok: false, error: err.message });
    }

    if (!cfg.metaAppSecret) {
      return sendJson(res, 500, { ok: false, error: "Webhook secret is not configured." });
    }

    const headers = (req && req.headers) || {};
    const signatureHeader = String(headers["x-hub-signature-256"] || "");
    const expectedSignature =
      "sha256=" +
      crypto.createHmac("sha256", cfg.metaAppSecret).update(rawBuf).digest("hex");

    if (!signatureHeader || !timingSafeEqualText(signatureHeader, expectedSignature)) {
      return sendJson(res, 401, { ok: false, error: "Invalid webhook signature." });
    }

    let payload;
    try {
      payload = JSON.parse(rawBuf.toString("utf8"));
    } catch (_err) {
      return sendJson(res, 400, { ok: false, error: "Malformed JSON payload." });
    }

    const statuses = extractSafeStatuses(payload);
    if (statuses.length > 0) {
      log({ event: "whatsapp_webhook_status", statuses });
    }

    return sendJson(res, 200, { ok: true });
  };
}

const defaultHandler = createHandler();
defaultHandler.createHandler = createHandler;
defaultHandler.extractSafeStatuses = extractSafeStatuses;
defaultHandler.config = { api: { bodyParser: false } };
module.exports = defaultHandler;
