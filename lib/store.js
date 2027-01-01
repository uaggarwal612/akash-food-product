/**
 * Durable OTP & verification token store.
 * Uses Upstash Redis REST API with atomic Lua scripts in production,
 * and an in-memory store strictly for unit tests (never auto-fallback).
 */

const LUA_ACQUIRE_RATE_LIMIT = `
local cdTtl = redis.call("TTL", KEYS[1])
if cdTtl > 0 then
  return { "COOLDOWN", tostring(cdTtl) }
end
local phoneCount = tonumber(redis.call("GET", KEYS[2]) or "0")
local phoneLimit = tonumber(ARGV[2])
if phoneCount >= phoneLimit then
  local pTtl = redis.call("TTL", KEYS[2])
  return { "RATE_LIMIT_PHONE", tostring(pTtl > 0 and pTtl or tonumber(ARGV[4])) }
end
local ipCount = tonumber(redis.call("GET", KEYS[3]) or "0")
local ipLimit = tonumber(ARGV[3])
if ipCount >= ipLimit then
  local iTtl = redis.call("TTL", KEYS[3])
  return { "RATE_LIMIT_IP", tostring(iTtl > 0 and iTtl or tonumber(ARGV[4])) }
end
local newPhone = redis.call("INCR", KEYS[2])
if newPhone == 1 then redis.call("EXPIRE", KEYS[2], tonumber(ARGV[4])) end
local newIp = redis.call("INCR", KEYS[3])
if newIp == 1 then redis.call("EXPIRE", KEYS[3], tonumber(ARGV[4])) end
local cdSeconds = tonumber(ARGV[1])
if cdSeconds > 0 then
  redis.call("SET", KEYS[1], "1", "EX", cdSeconds)
end
return { "OK", "0" }
`.trim();

const LUA_RESERVE_ATTEMPT = `
local raw = redis.call("GET", KEYS[1])
if not raw then return { "NOT_FOUND", "0", "" } end
local data = cjson.decode(raw)
if data.used then return { "USED", tostring(data.attempts or 0), "" } end
if data.phoneDigits ~= ARGV[1] or data.draftHash ~= ARGV[2] then
  return { "MISMATCH", tostring(data.attempts or 0), "" }
end
local maxA = tonumber(ARGV[3])
local attempts = tonumber(data.attempts or 0)
if attempts >= maxA then return { "MAX_ATTEMPTS", tostring(attempts), "" } end
attempts = attempts + 1
data.attempts = attempts
local pttl = redis.call("PTTL", KEYS[1])
if pttl > 0 then
  redis.call("SET", KEYS[1], cjson.encode(data), "PX", pttl)
else
  redis.call("DEL", KEYS[1])
end
return { "OK", tostring(attempts), tostring(data.otpHmac or "") }
`.trim();

const LUA_CONSUME_CHALLENGE = `
local raw = redis.call("GET", KEYS[1])
if not raw then return { "NOT_FOUND" } end
local data = cjson.decode(raw)
if data.used then return { "USED" } end
if tonumber(data.attempts or 0) > tonumber(ARGV[3]) then return { "MAX_ATTEMPTS" } end
if data.phoneDigits ~= ARGV[1] or data.draftHash ~= ARGV[2] then return { "MISMATCH" } end
data.used = true
local pttl = redis.call("PTTL", KEYS[1])
if pttl > 0 then
  redis.call("SET", KEYS[1], cjson.encode(data), "PX", pttl)
else
  redis.call("DEL", KEYS[1])
end
return { "OK" }
`.trim();

const LUA_CONSUME_TOKEN = `
local raw = redis.call("GET", KEYS[1])
if not raw then return { "NOT_FOUND" } end
local data = cjson.decode(raw)
if data.used then return { "USED" } end
if data.phoneDigits ~= ARGV[1] or data.draftHash ~= ARGV[2] then return { "MISMATCH" } end
data.used = true
local pttl = redis.call("PTTL", KEYS[1])
if pttl > 0 then
  redis.call("SET", KEYS[1], cjson.encode(data), "PX", pttl)
else
  redis.call("DEL", KEYS[1])
end
return { "OK" }
`.trim();

const DEFAULT_UPSTASH_TIMEOUT_MS = 8000;

/**
 * Create an Upstash Redis REST API store. Throws if credentials are missing.
 */
function createUpstashStore(options = {}) {
  const url = (
    options.url ||
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ""
  ).replace(/\/+$/, "");
  const token =
    options.token ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    "";
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const parsedTimeout = Number(options.timeoutMs);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_UPSTASH_TIMEOUT_MS;

  if (!url || !token) {
    throw new Error(
      "UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL/KV_REST_API_TOKEN) are required."
    );
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Global fetch is required for Upstash store.");
  }

  async function exec(command) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(command),
      signal: options.signal || AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      throw new Error(`Upstash REST request failed with status ${res.status}`);
    }
    const payload = await res.json();
    if (payload && payload.error) {
      throw new Error(`Upstash REST error: ${payload.error}`);
    }
    return payload ? payload.result : null;
  }

  function evalScript(script, keys, args) {
    return exec(["EVAL", script, String(keys.length), ...keys, ...args.map(String)]);
  }

  return {
    async acquireOtpRateLimit({
      phoneKey,
      ipKey,
      cooldownKey,
      phoneLimit,
      ipLimit,
      windowSeconds,
      cooldownSeconds
    }) {
      const [status, retryRaw] = await evalScript(
        LUA_ACQUIRE_RATE_LIMIT,
        [cooldownKey, phoneKey, ipKey],
        [cooldownSeconds, phoneLimit, ipLimit, windowSeconds]
      );
      if (status === "OK") return { ok: true };
      const reasonMap = {
        COOLDOWN: "cooldown",
        RATE_LIMIT_PHONE: "rate_limit_phone",
        RATE_LIMIT_IP: "rate_limit_ip"
      };
      return {
        ok: false,
        reason: reasonMap[status] || "rate_limit",
        retryAfterSeconds: Math.max(1, Number(retryRaw) || 1)
      };
    },

    async releaseCooldown(cooldownKey) {
      await exec(["DEL", cooldownKey]);
    },

    async saveChallenge(challengeKey, data, ttlSeconds) {
      const safeTtl = Math.max(1, Math.floor(Number(ttlSeconds) || 1));
      await exec(["SET", challengeKey, JSON.stringify(data), "EX", String(safeTtl)]);
    },

    async deleteChallenge(challengeKey) {
      await exec(["DEL", challengeKey]);
    },

    async reserveChallengeAttempt(challengeKey, phoneDigits, draftHash, maxAttempts) {
      const [status, attemptsRaw, otpHmac] = await evalScript(
        LUA_RESERVE_ATTEMPT,
        [challengeKey],
        [phoneDigits, draftHash, maxAttempts]
      );
      return { status, attempts: Number(attemptsRaw) || 0, otpHmac: otpHmac || "" };
    },

    async consumeChallenge(challengeKey, phoneDigits, draftHash, maxAttempts) {
      const [status] = await evalScript(
        LUA_CONSUME_CHALLENGE,
        [challengeKey],
        [phoneDigits, draftHash, maxAttempts]
      );
      return { status };
    },

    async saveVerificationToken(tokenKey, data, ttlSeconds) {
      const safeTtl = Math.max(1, Math.floor(Number(ttlSeconds) || 1));
      await exec(["SET", tokenKey, JSON.stringify(data), "EX", String(safeTtl)]);
    },

    async consumeVerificationToken(tokenKey, phoneDigits, draftHash) {
      const [status] = await evalScript(
        LUA_CONSUME_TOKEN,
        [tokenKey],
        [phoneDigits, draftHash]
      );
      return { status };
    }
  };
}

/**
 * Create an in-memory store for isolated unit tests only.
 */
function createMemoryStore(options = {}) {
  const now = options.now || (() => Date.now());
  const entries = new Map();

  function getEntry(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && now() >= entry.expiresAt) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  function ttlSeconds(key) {
    const entry = getEntry(key);
    if (!entry || entry.expiresAt === null) return 0;
    return Math.max(1, Math.ceil((entry.expiresAt - now()) / 1000));
  }

  return {
    async acquireOtpRateLimit({
      phoneKey,
      ipKey,
      cooldownKey,
      phoneLimit,
      ipLimit,
      windowSeconds,
      cooldownSeconds
    }) {
      const cd = getEntry(cooldownKey);
      if (cd) {
        return { ok: false, reason: "cooldown", retryAfterSeconds: ttlSeconds(cooldownKey) };
      }

      const phoneEntry = getEntry(phoneKey);
      const phoneCount = phoneEntry ? Number(phoneEntry.value) : 0;
      if (phoneCount >= phoneLimit) {
        return {
          ok: false,
          reason: "rate_limit_phone",
          retryAfterSeconds: phoneEntry ? ttlSeconds(phoneKey) : windowSeconds
        };
      }

      const ipEntry = getEntry(ipKey);
      const ipCount = ipEntry ? Number(ipEntry.value) : 0;
      if (ipCount >= ipLimit) {
        return {
          ok: false,
          reason: "rate_limit_ip",
          retryAfterSeconds: ipEntry ? ttlSeconds(ipKey) : windowSeconds
        };
      }

      entries.set(phoneKey, {
        value: phoneCount + 1,
        expiresAt: phoneEntry ? phoneEntry.expiresAt : now() + windowSeconds * 1000
      });
      entries.set(ipKey, {
        value: ipCount + 1,
        expiresAt: ipEntry ? ipEntry.expiresAt : now() + windowSeconds * 1000
      });
      if (cooldownSeconds > 0) {
        entries.set(cooldownKey, {
          value: "1",
          expiresAt: now() + cooldownSeconds * 1000
        });
      }
      return { ok: true };
    },

    async releaseCooldown(cooldownKey) {
      entries.delete(cooldownKey);
    },

    async saveChallenge(challengeKey, data, ttl) {
      const safeTtl = Math.max(1, Math.floor(Number(ttl) || 1));
      entries.set(challengeKey, {
        value: JSON.stringify(data),
        expiresAt: now() + safeTtl * 1000
      });
    },

    async deleteChallenge(challengeKey) {
      entries.delete(challengeKey);
    },

    async reserveChallengeAttempt(challengeKey, phoneDigits, draftHash, maxAttempts) {
      const entry = getEntry(challengeKey);
      if (!entry) return { status: "NOT_FOUND", attempts: 0, otpHmac: "" };
      const data = JSON.parse(entry.value);
      if (data.used) return { status: "USED", attempts: Number(data.attempts || 0), otpHmac: "" };
      if (data.phoneDigits !== phoneDigits || data.draftHash !== draftHash) {
        return { status: "MISMATCH", attempts: Number(data.attempts || 0), otpHmac: "" };
      }
      const attempts = Number(data.attempts || 0);
      if (attempts >= maxAttempts) return { status: "MAX_ATTEMPTS", attempts, otpHmac: "" };
      data.attempts = attempts + 1;
      entry.value = JSON.stringify(data);
      return { status: "OK", attempts: data.attempts, otpHmac: data.otpHmac || "" };
    },

    async consumeChallenge(challengeKey, phoneDigits, draftHash, maxAttempts) {
      const entry = getEntry(challengeKey);
      if (!entry) return { status: "NOT_FOUND" };
      const data = JSON.parse(entry.value);
      if (data.used) return { status: "USED" };
      if (Number(data.attempts || 0) > maxAttempts) return { status: "MAX_ATTEMPTS" };
      if (data.phoneDigits !== phoneDigits || data.draftHash !== draftHash) {
        return { status: "MISMATCH" };
      }
      data.used = true;
      entry.value = JSON.stringify(data);
      return { status: "OK" };
    },

    async saveVerificationToken(tokenKey, data, ttl) {
      const safeTtl = Math.max(1, Math.floor(Number(ttl) || 1));
      entries.set(tokenKey, {
        value: JSON.stringify(data),
        expiresAt: now() + safeTtl * 1000
      });
    },

    async consumeVerificationToken(tokenKey, phoneDigits, draftHash) {
      const entry = getEntry(tokenKey);
      if (!entry) return { status: "NOT_FOUND" };
      const data = JSON.parse(entry.value);
      if (data.used) return { status: "USED" };
      if (data.phoneDigits !== phoneDigits || data.draftHash !== draftHash) {
        return { status: "MISMATCH" };
      }
      data.used = true;
      entry.value = JSON.stringify(data);
      return { status: "OK" };
    }
  };
}

function getStore(options = {}) {
  return createUpstashStore(options);
}

module.exports = {
  createUpstashStore,
  createMemoryStore,
  getStore
};
