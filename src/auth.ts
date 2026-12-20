import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTH_FILE = path.resolve(__dirname, '..', 'data', 'auth.json');

export interface AuthRecord {
  username: string;
  salt: string;
  hash: string;
  createdAt: number;
}

// PBKDF2-SHA256, 100k iterations: safe for a single-user app, no extra deps.
export function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const s = salt ?? crypto.randomBytes(16).toString('hex');
  const h = crypto.pbkdf2Sync(password, s, 100000, 32, 'sha256').toString('hex');
  return { salt: s, hash: h };
}

export function verifyPassword(password: string, salt: string, expectedHex: string): boolean {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function loadAuth(): AuthRecord | null {
  if (!fs.existsSync(AUTH_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) as AuthRecord;
  } catch {
    return null;
  }
}

export function saveAuth(username: string, password: string): AuthRecord {
  const { salt, hash } = hashPassword(password);
  const rec: AuthRecord = { username, salt, hash, createdAt: Date.now() };
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(rec, null, 2));
  try { fs.chmodSync(AUTH_FILE, 0o600); } catch { /* chmod may fail on Windows */ }
  return rec;
}

// Disk-backed session store. A systemd restart no longer invalidates a live
// browser session: sessions.json is loaded at boot and rewritten on every
// mutation. Expired entries are pruned lazily on access.
export const SESSION_COOKIE = 'phantom_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const SESSIONS_FILE = path.resolve(__dirname, '..', 'data', 'sessions.json');

interface SessionRec { username: string; expiresAt: number }
const sessions = new Map<string, SessionRec>();

function loadSessions(): void {
  if (!fs.existsSync(SESSIONS_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')) as Record<string, SessionRec>;
    const now = Date.now();
    for (const [id, rec] of Object.entries(raw)) {
      if (rec && typeof rec.username === 'string' && typeof rec.expiresAt === 'number' && rec.expiresAt > now) {
        sessions.set(id, rec);
      }
    }
  } catch { /* corrupt file: start empty */ }
}

function saveSessions(): void {
  try {
    fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
    const obj: Record<string, SessionRec> = {};
    for (const [id, rec] of sessions.entries()) obj[id] = rec;
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(obj));
    try { fs.chmodSync(SESSIONS_FILE, 0o600); } catch { /* Windows */ }
  } catch { /* disk full / perm issue: tolerate; session still valid in RAM */ }
}

loadSessions();

export function createSession(username: string): string {
  const id = crypto.randomBytes(32).toString('hex');
  sessions.set(id, { username, expiresAt: Date.now() + SESSION_TTL_MS });
  saveSessions();
  return id;
}

export function verifySession(id: string | undefined): string | null {
  if (!id) return null;
  const s = sessions.get(id);
  if (!s) return null;
  if (s.expiresAt < Date.now()) {
    sessions.delete(id);
    saveSessions();
    return null;
  }
  return s.username;
}

export function deleteSession(id: string): void {
  if (sessions.delete(id)) saveSessions();
}

export function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

// Simple login throttle: count failed attempts per IP, 5 in 10 min -> block 1h.
interface AttemptInfo { count: number; windowStart: number; blockedUntil: number }
const attemptsByIp = new Map<string, AttemptInfo>();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const BLOCK_MS = 60 * 60 * 1000;

export function isIpBlocked(ip: string): boolean {
  const a = attemptsByIp.get(ip);
  if (!a) return false;
  if (a.blockedUntil > Date.now()) return true;
  if (a.blockedUntil && a.blockedUntil <= Date.now()) {
    attemptsByIp.delete(ip);
    return false;
  }
  return false;
}

export function recordFailedLogin(ip: string): void {
  const now = Date.now();
  const a = attemptsByIp.get(ip);
  if (!a || (now - a.windowStart) > WINDOW_MS) {
    attemptsByIp.set(ip, { count: 1, windowStart: now, blockedUntil: 0 });
    return;
  }
  a.count += 1;
  if (a.count >= MAX_ATTEMPTS) {
    a.blockedUntil = now + BLOCK_MS;
  }
}

export function clearFailedLogins(ip: string): void {
  attemptsByIp.delete(ip);
}
