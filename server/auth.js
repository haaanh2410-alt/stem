import crypto from "node:crypto";

const failures = new Map();
const MAX_FAILS = 5;
const BLOCK_MS = 10 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b64, "base64").toString("utf8");
}

export function getJwtSecret() {
  const envSecret = process.env.JWT_SECRET && String(process.env.JWT_SECRET).trim();
  if (envSecret) return envSecret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("Thiếu biến môi trường JWT_SECRET khi chạy production");
  }
  return "smart-stem-dev-secret-change-me";
}

export function signToken(payload, secret, ttlSeconds = 28800) {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode(JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds }));
  const data = `${header}.${body}`;
  const sig = base64UrlEncode(crypto.createHmac("sha256", secret).update(data).digest());
  return `${data}.${sig}`;
}

export function verifyToken(token, secret) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const data = `${header}.${body}`;
    const expected = base64UrlEncode(crypto.createHmac("sha256", secret).update(data).digest());
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const payload = JSON.parse(base64UrlDecode(body));
    const now = Math.floor(Date.now() / 1000);
    if (!payload || (payload.exp && now >= Number(payload.exp))) return null;
    return payload;
  } catch {
    return null;
  }
}

export function isHashed(value) {
  return typeof value === "string" && value.startsWith("scrypt$");
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key.toString("hex"));
    });
  });
  return `scrypt$${salt}$${derived}`;
}

export async function verifyPassword(password, stored) {
  if (!stored) return false;
  const plain = String(password);
  const saved = String(stored);

  if (!isHashed(saved)) {
    const a = Buffer.from(plain);
    const b = Buffer.from(saved);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  const [, salt, hex] = saved.split("$");
  if (!salt || !hex) return false;
  const derived = await new Promise((resolve, reject) => {
    crypto.scrypt(plain, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key.toString("hex"));
    });
  });
  const a = Buffer.from(derived, "hex");
  const b = Buffer.from(hex, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function loginBlockedSeconds(limits) {
  const now = Date.now();
  let maxSec = 0;
  for (const [key] of limits) {
    const entry = failures.get(key);
    if (!entry) continue;
    if (entry.blockedUntil && entry.blockedUntil > now) {
      maxSec = Math.max(maxSec, Math.ceil((entry.blockedUntil - now) / 1000));
    } else if (entry.blockedUntil && entry.blockedUntil <= now) {
      failures.delete(key);
    }
  }
  return maxSec;
}

export function recordLoginFailure(limits) {
  const now = Date.now();
  for (const [key, maxAllowed = MAX_FAILS] of limits) {
    const cur = failures.get(key) || { times: [], blockedUntil: 0 };
    cur.times = cur.times.filter((t) => now - t < WINDOW_MS);
    cur.times.push(now);
    if (cur.times.length >= maxAllowed) {
      cur.blockedUntil = now + BLOCK_MS;
      cur.times = [];
    }
    failures.set(key, cur);
  }
}

export function clearLoginFailures(userKey) {
  failures.delete(userKey);
}