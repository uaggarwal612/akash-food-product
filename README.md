# Real Rusk (Akash Food Products)

B2B wholesale showcase and WhatsApp OTP-verified enquiry system for **Real Rusk** (Akash Food Products, Meerut).

## Architecture

- **Frontend (`index.html`, `styles.css`, `script.js`)**: Static wholesale product showcase with product quick-pick selection (plus an in-form selected-SKU review/remove summary), WhatsApp OTP verification flow (`Send OTP -> Verify OTP -> Send Verified Enquiry`), and a manual click-to-chat WhatsApp fallback.
- **Serverless API (`api/`)**: Zero-dependency Node.js (`>=20`) CommonJS functions for Vercel:
  - `POST /api/otp/request` (`api/otp/request.js`) — validates consent, buyer WhatsApp number (country code + 10–15 digits), and canonicalized draft; enforces rate limits & cooldown; sends 6-digit OTP via Meta WhatsApp Cloud API.
  - `POST /api/otp/verify` (`api/otp/verify.js`) — timing-safe HMAC-SHA256 verification bound to `challengeId`, `phoneDigits`, and `draftHash`; issues a single-use `verificationToken`.
  - `POST /api/enquiry/send` (`api/enquiry/send.js`) — atomically consumes `verificationToken` before calling Meta Cloud API to deliver the verified enquiry template to `BUSINESS_WA_INBOX_NUMBER`.
  - `GET/POST /api/webhooks/whatsapp` (`api/webhooks/whatsapp.js`) — Meta webhook verification (`hub.verify_token`) and `X-Hub-Signature-256` payload verification with PII-free status logging.
- **Core Modules (`lib/`)**:
  - `lib/store.js` — Upstash Redis REST API store (`createUpstashStore`) with atomic Lua scripts and `createMemoryStore` for tests only.
  - `lib/whatsapp.js` — Meta Cloud API client (`fetch`, single-line template parameter flattening).
  - `lib/otp-service.js` — Shared validation, SHA-256 draft canonicalization, OTP crypto, rate limits, and HTTP helpers.

## Environment Variables

Copy `.env.example` and configure these variables in your deployment environment (e.g., Vercel Project Settings):

### Required Variables

- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (or Vercel's Upstash integration vars `KV_REST_API_URL`, `KV_REST_API_TOKEN`) — Upstash Redis REST endpoint and Bearer token (required in production).
- `OTP_HMAC_SECRET` — Random 32+ byte hex secret for HMAC-SHA256 OTP hashing and rate-limit key hashing.
- `WHATSAPP_ACCESS_TOKEN` — Meta WhatsApp Cloud API bearer token.
- `WHATSAPP_PHONE_NUMBER_ID` — Meta WhatsApp Business sender phone number ID.
- `WHATSAPP_API_VERSION` — Graph API version (default: `v21.0`).
- `WHATSAPP_OTP_TEMPLATE_NAME`, `WHATSAPP_OTP_TEMPLATE_LANG`, `WHATSAPP_OTP_INCLUDE_BUTTON` — Approved Meta OTP authentication template settings (defaults: `real_rusk_otp`, `en_US`, `true`).
- `WHATSAPP_ENQUIRY_TEMPLATE_NAME`, `WHATSAPP_ENQUIRY_TEMPLATE_LANG` — Approved Meta wholesale enquiry template settings (defaults: `real_rusk_wholesale_enquiry`, `en`).
- `META_VERIFY_TOKEN`, `META_APP_SECRET` — Webhook verification token (`hub.verify_token`) and Meta App Secret (`X-Hub-Signature-256`).
- `BUSINESS_WA_INBOX_NUMBER` — Recipient WhatsApp number with country code and no `+` (default: `919897243318`).

### Optional Rate Limit & TTL Overrides

- `OTP_RATE_LIMIT_PHONE_PER_HOUR` — Max OTP requests per phone per hour (default: `5`).
- `OTP_RATE_LIMIT_IP_PER_HOUR` — Max OTP requests per IP per hour (default: `10`).
- `OTP_RESEND_COOLDOWN_SECONDS` — Cooldown between OTP requests for the same phone (default: `60`).
- `OTP_TTL_SECONDS` — OTP challenge lifetime in seconds (default: `300`).
- `OTP_MAX_ATTEMPTS` — Max failed OTP verification attempts before lock (default: `5`).
- `VERIFICATION_TOKEN_TTL_SECONDS` — Single-use verification token lifetime in seconds (default: `600`).

## Upstash Redis Setup

Production serverless functions require Upstash Redis (`lib/store.js` throws if `UPSTASH_REDIS_REST_URL` or `UPSTASH_REDIS_REST_TOKEN` is missing; there is no automatic in-memory fallback):

1. Create a Redis database in [Upstash Console](https://console.upstash.com/) (choose a region close to your Vercel deployment).
2. Copy **REST URL** and **REST Token** from the database details page into `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
3. Challenges, rate-limit windows, cooldowns, and single-use verification tokens are managed atomically via Redis `EVAL` Lua scripts with TTL expiration.

## Meta WhatsApp Cloud API & Template Requirements

Create and obtain Meta approval for two templates under your WhatsApp Business Account:

1. **OTP Authentication Template** (`WHATSAPP_OTP_TEMPLATE_NAME`, category `AUTHENTICATION`, default language `en_US`):
   - Body text with one variable `{{1}}` for the 6-digit verification code.
   - If your template includes a **Copy code** URL button at `index: "0"`, set `WHATSAPP_OTP_INCLUDE_BUTTON=true` (default). If using a body-only template, set `WHATSAPP_OTP_INCLUDE_BUTTON=false`.
2. **Wholesale Enquiry Template** (`WHATSAPP_ENQUIRY_TEMPLATE_NAME`, category `UTILITY`, default language `en`):
   - Body expecting **7 single-line text parameters** in exact order (tabs/newlines are automatically flattened by `lib/whatsapp.js` to comply with Meta Cloud API parameter rules):
     - `{{1}}`: Verified buyer WhatsApp number (e.g., `+919876543210`)
     - `{{2}}`: Buyer type (e.g., `Wholesaler / Bulk`)
     - `{{3}}`: Shop / firm name (or `Not provided`)
     - `{{4}}`: Contact name (or `Not provided`)
     - `{{5}}`: City / supply region (or `Not provided`)
     - `{{6}}`: Selected SKUs with weight (plus box counts when specified), e.g., `Khus Khus Rusk (350g); Til Rusk 175g` or `Khus Khus Rusk (350g): 2 boxes; Til Rusk 175g: 5 boxes`, falling back to `Full catalog` when no SKUs are selected
     - `{{7}}`: Additional notes (or `None`)
3. **Webhook Configuration**:
   - Point Meta Webhooks callback URL to `https://<your-domain>/api/webhooks/whatsapp`, set the verify token to `META_VERIFY_TOKEN`, and subscribe to the `messages` field.

## Local Preview & Tests

Requires Node.js 20+. All automated tests run offline with mocked Meta API and in-memory store (no live WhatsApp messages or Redis calls):

```bash
npm test
```

Or run the suites directly:

```bash
node tests/verify.mjs
node --test tests/*.test.js
```

Equivalent npm scripts:

```bash
npm run test:verify
npm run test:unit
```

## Editable Placeholders Before Launch

Search for `[Placeholder]` across `index.html` to update product ingredients and nutrition facts inside each `<details class="product-details">` block.
