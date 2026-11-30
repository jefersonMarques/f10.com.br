import { isIP } from "node:net";

const BODY_LIMIT_BYTES = 16 * 1024;
const MAX_TRACKED_KEYS = 10_000;
const NAME_PATTERN = /^\p{L}[\p{L}\p{M}]*(?:(?: +|['’-])\p{L}[\p{L}\p{M}]*|\.(?= |$))*$/u;
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
const MULTILINE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

const FIELD_LIMITS = {
  name: 120,
  phone: 40,
  email: 254,
  schoolName: 200,
  source: 2048,
  page: 2048,
  product: 200,
  subSource: 200,
  description: 2000,
  message: 2000,
  createdAt: 64,
};

/** @param {unknown} value */
export function isValidLeadName(value) {
  if (typeof value !== "string") return false;
  const name = value.trim();
  return name.length <= FIELD_LIMITS.name
    && (name.match(/\p{L}/gu)?.length ?? 0) >= 2
    && NAME_PATTERN.test(name);
}

/** @param {Record<string, unknown>} fields */
export function validateLeadFields(fields) {
  for (const [field, limit] of Object.entries(FIELD_LIMITS)) {
    const value = fields[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || value.length > limit) {
      return "Campo inválido ou acima do tamanho permitido.";
    }

    const controlPattern = field === "message" || field === "description"
      ? MULTILINE_CONTROL
      : SINGLE_LINE_CONTROL;

    if (controlPattern.test(value)) {
      return "Campo contém caracteres inválidos.";
    }
  }

  if (!isValidLeadName(fields.name)) {
    return "Informe um nome válido, com pelo menos duas letras.";
  }

  if (typeof fields.phone !== "string" || !/^[+0-9(). -]+$/.test(fields.phone)) {
    return "Informe um telefone válido com DDD.";
  }

  return null;
}

/**
 * @param {number} limit
 * @param {number} windowMs
 * @param {number} [capacity]
 */
export function createRateLimiter(limit, windowMs, capacity = MAX_TRACKED_KEYS) {
  /** @type {Map<string, {count: number, expiresAt: number}>} */
  const entries = new Map();
  let nextSweep = 0;

  return function consume(/** @type {string} */ key, now = Date.now()) {
    if (now >= nextSweep) {
      for (const [entryKey, entry] of entries) {
        if (entry.expiresAt <= now) entries.delete(entryKey);
      }
      nextSweep = now + Math.min(windowMs, 60_000);
    }

    const entry = entries.get(key);
    if (entry && entry.expiresAt > now) {
      if (entry.count >= limit) {
        return Math.max(1, Math.ceil((entry.expiresAt - now) / 1000));
      }
      entry.count += 1;
      return 0;
    }

    if (entry) entries.delete(key);
    if (entries.size >= capacity) {
      return Math.max(1, Math.ceil((nextSweep - now) / 1000));
    }

    entries.set(key, { count: 1, expiresAt: now + windowMs });
    return 0;
  };
}

const consumeIp = createRateLimiter(5, 60_000);
const consumePhone = createRateLimiter(3, 600_000);
const consumeFallback = createRateLimiter(60, 60_000, 1);
const consumeLog = createRateLimiter(60, 60_000, 1);

/** @param {() => string} getClientAddress */
function resolveClientAddress(getClientAddress) {
  try {
    const address = getClientAddress().replace(/^::ffff:/i, "").toLowerCase();
    if (!isIP(address)) return null;
    if (address === "::1" || address === "::" || address === "0.0.0.0"
      || /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(address)
      || /^(?:fc|fd|fe[89ab])/.test(address) && address.includes(":")) {
      return null;
    }
    return address;
  } catch {
    return null;
  }
}

/**
 * @param {Request} request
 * @param {string | null} clientAddress
 * @param {number} status
 * @param {string} message
 * @param {string} reason
 * @param {number} [retryAfter]
 */
function rejectLead(request, clientAddress, status, message, reason, retryAfter) {
  if (!consumeLog("rejections")) {
    console.warn("[lead-security] request_rejected", {
      at: new Date().toISOString(),
      endpoint: new URL(request.url).pathname,
      clientAddress: clientAddress ?? "unavailable",
      status,
      reason,
    });
  }

  const headers = new Headers({ "Cache-Control": "no-store" });
  if (retryAfter) headers.set("Retry-After", String(retryAfter));

  return Response.json({ ok: false, error: message }, { status, headers });
}

/**
 * @param {Request} request
 * @param {string | null} clientAddress
 * @param {string} message
 */
export function rejectInvalidLead(request, clientAddress, message) {
  return rejectLead(request, clientAddress, 400, message, "invalid_fields");
}

/**
 * @param {Request} request
 * @returns {Promise<{ok: true, body: Record<string, unknown>} | {ok: false, status: 400 | 413}>}
 */
export async function readLimitedLeadBody(request) {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null && Number(declaredLength) > BODY_LIMIT_BYTES) {
    return { ok: false, status: 413 };
  }

  if (!request.body) return { ok: false, status: 400 };

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let totalBytes = 0;
  let content = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > BODY_LIMIT_BYTES) {
        void reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      content += decoder.decode(value, { stream: true });
    }

    content += decoder.decode();
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400 };
    }

    return { ok: true, body: parsed };
  } catch {
    void reader.cancel().catch(() => {});
    return { ok: false, status: 400 };
  } finally {
    reader.releaseLock();
  }
}

/**
 * @param {Request} request
 * @param {() => string} getClientAddress
 * @returns {Promise<{ok: true, body: Record<string, unknown>, clientAddress: string | null} | {ok: false, response: Response}>}
 */
export async function readLeadRequest(request, getClientAddress) {
  const clientAddress = resolveClientAddress(getClientAddress);
  const retryAfter = clientAddress
    ? consumeIp(clientAddress)
    : consumeFallback("unresolved-client-address");

  if (retryAfter) {
    return {
      ok: false,
      response: rejectLead(request, clientAddress, 429, "Muitas tentativas. Aguarde e tente novamente.", "ip_rate_limit", retryAfter),
    };
  }

  const result = await readLimitedLeadBody(request);
  if (!result.ok) {
    const message = result.status === 413
      ? "Dados acima do tamanho permitido."
      : "Dados de envio inválidos.";

    return {
      ok: false,
      response: rejectLead(request, clientAddress, result.status, message, "invalid_body"),
    };
  }

  const error = validateLeadFields(result.body);
  if (error) {
    return {
      ok: false,
      response: rejectInvalidLead(request, clientAddress, error),
    };
  }

  return { ok: true, body: result.body, clientAddress };
}

/**
 * @param {Request} request
 * @param {string | null} clientAddress
 * @param {string} phone
 */
export function checkLeadPhoneLimit(request, clientAddress, phone) {
  const retryAfter = consumePhone(phone);
  if (!retryAfter) return null;

  return rejectLead(request, clientAddress, 429, "Muitas tentativas para este telefone. Aguarde e tente novamente.", "phone_rate_limit", retryAfter);
}
