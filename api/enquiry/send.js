const {
  HttpError,
  createOtpService,
  readJsonBody,
  sendJson
} = require("../../lib/otp-service.js");

function createHandler(deps = {}) {
  const service = deps.service || createOtpService(deps);

  return async function handler(req, res) {
    if (req.method !== "POST") {
      return sendJson(res, 405, { ok: false, error: "Method not allowed." }, { Allow: "POST" });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      return sendJson(res, status, { ok: false, error: err.message });
    }

    try {
      const result = await service.sendVerifiedEnquiry({
        verificationToken: body.verificationToken,
        phone: body.phone,
        draft: body.draft
      });
      return sendJson(res, result.status, result.body, result.headers);
    } catch (_err) {
      return sendJson(res, 500, {
        ok: false,
        error: "Unable to forward enquiry right now."
      });
    }
  };
}

const defaultHandler = createHandler();
defaultHandler.createHandler = createHandler;
module.exports = defaultHandler;
