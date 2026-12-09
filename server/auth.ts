import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  isPgConnected,
  pgQuery,
  readLocalStore,
  writeLocalStore,
  type StoredSessionRow,
  type StoredUserRow,
} from './db.ts';

// Signing secret stays strictly in server memory / process.env (never hardcoded or sent to client)
const RUNTIME_SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// In-memory rate limiter for login / bootstrap brute-force defense
const authAttempts = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(key: string, maxAttempts = 10, windowMs = 5 * 60 * 1000): boolean {
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    authAttempts.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxAttempts) return false;
  entry.count++;
  return true;
}

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: 'admin' | 'analyst';
  createdAt: string;
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  sessionTokenHash?: string;
}

export function sanitizeUser(row: StoredUserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    createdAt: row.created_at,
  };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  const expected = Buffer.from(hexKey, 'hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}

function hashSessionToken(token: string): string {
  return crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(token)
    .digest('hex');
}

export interface DownloadTicketPayload {
  userId: string;
  kind: 'gis' | 'scene';
  url?: string;
  sceneId?: string;
  filename: string;
  exp: number;
}

export function createDownloadTicket(
  payload: Omit<DownloadTicketPayload, 'exp'>,
  ttlMs = 2 * 60 * 1000
): string {
  const full: DownloadTicketPayload = { ...payload, exp: Date.now() + ttlMs };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(`dl:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyDownloadTicket(ticket: string): DownloadTicketPayload | null {
  if (!ticket || typeof ticket !== 'string') return null;
  const dotIdx = ticket.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = ticket.slice(0, dotIdx);
  const sig = ticket.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(`dl:${encoded}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as DownloadTicketPayload;
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    if (!parsed.userId || !parsed.filename) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function verifyBootstrapPasscode(candidate: string): boolean {
  const configured = process.env.ADMIN_BOOTSTRAP_PASSCODE;
  if (!configured) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function getAuthOverview(): Promise<{
  needsBootstrap: boolean;
  requiresBootstrapPasscode: boolean;
  userCount: number;
}> {
  const requiresPasscode = Boolean(process.env.ADMIN_BOOTSTRAP_PASSCODE);
  if (isPgConnected()) {
    const res = await pgQuery<{ total: string; admins: string }>(
      `SELECT COUNT(*)::text AS total, COUNT(*) FILTER (WHERE role = 'admin')::text AS admins FROM webgis_users`
    );
    const total = Number(res.rows[0]?.total ?? 0);
    const admins = Number(res.rows[0]?.admins ?? 0);
    return {
      needsBootstrap: admins === 0,
      requiresBootstrapPasscode: requiresPasscode,
      userCount: total,
    };
  }
  const local = readLocalStore();
  const admins = local.users.filter((u) => u.role === 'admin').length;
  return {
    needsBootstrap: admins === 0,
    requiresBootstrapPasscode: requiresPasscode,
    userCount: local.users.length,
  };
}

export async function findUserByEmail(email: string): Promise<StoredUserRow | null> {
  const norm = email.trim().toLowerCase();
  if (isPgConnected()) {
    const res = await pgQuery<StoredUserRow>(
      `SELECT id, email, full_name, role, password_hash, created_at::text FROM webgis_users WHERE email = $1 LIMIT 1`,
      [norm]
    );
    return res.rows[0] ?? null;
  }
  const local = readLocalStore();
  return local.users.find((u) => u.email === norm) ?? null;
}

export async function createUserRecord(params: {
  email: string;
  fullName: string;
  role: 'admin' | 'analyst';
  passwordHash: string;
}): Promise<StoredUserRow> {
  const id = `usr_${crypto.randomUUID()}`;
  const normEmail = params.email.trim().toLowerCase();
  const now = new Date().toISOString();

  if (isPgConnected()) {
    const res = await pgQuery<StoredUserRow>(
      `INSERT INTO webgis_users (id, email, full_name, role, password_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, email, full_name, role, password_hash, created_at::text`,
      [id, normEmail, params.fullName.trim(), params.role, params.passwordHash, now]
    );
    return res.rows[0];
  }

  const row: StoredUserRow = {
    id,
    email: normEmail,
    full_name: params.fullName.trim(),
    role: params.role,
    password_hash: params.passwordHash,
    created_at: now,
  };
  writeLocalStore((d) => {
    if (d.users.some((u) => u.email === normEmail)) {
      throw new Error('EMAIL_EXISTS');
    }
    d.users.push(row);
  });
  return row;
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: string }> {
  const rawToken = `wg_${crypto.randomBytes(32).toString('base64url')}`;
  const tokenHash = hashSessionToken(rawToken);
  const id = `ses_${crypto.randomUUID()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

  if (isPgConnected()) {
    await pgQuery(
      `INSERT INTO webgis_sessions (id, user_id, token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, userId, tokenHash, expiresAt, now.toISOString()]
    );
  } else {
    const row: StoredSessionRow = {
      id,
      user_id: userId,
      token_hash: tokenHash,
      expires_at: expiresAt,
      revoked_at: null,
      created_at: now.toISOString(),
    };
    writeLocalStore((d) => {
      d.sessions.push(row);
    });
  }

  return { token: rawToken, expiresAt };
}

export async function revokeSession(tokenHash: string): Promise<void> {
  const now = new Date().toISOString();
  if (isPgConnected()) {
    await pgQuery(`UPDATE webgis_sessions SET revoked_at = $1 WHERE token_hash = $2`, [now, tokenHash]);
    return;
  }
  writeLocalStore((d) => {
    const ses = d.sessions.find((s) => s.token_hash === tokenHash);
    if (ses) ses.revoked_at = now;
  });
}

export async function resolveUserFromToken(rawToken: string): Promise<{
  user: PublicUser;
  tokenHash: string;
} | null> {
  if (!rawToken || !rawToken.startsWith('wg_')) return null;
  const tokenHash = hashSessionToken(rawToken);
  const nowMs = Date.now();

  if (isPgConnected()) {
    const res = await pgQuery<StoredUserRow & { expires_at: string; revoked_at: string | null }>(
      `SELECT u.id, u.email, u.full_name, u.role, u.password_hash, u.created_at::text,
              s.expires_at::text, s.revoked_at::text
       FROM webgis_sessions s
       JOIN webgis_users u ON u.id = s.user_id
       WHERE s.token_hash = $1
       LIMIT 1`,
      [tokenHash]
    );
    const row = res.rows[0];
    if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= nowMs) {
      return null;
    }
    return { user: sanitizeUser(row), tokenHash };
  }

  const local = readLocalStore();
  const ses = local.sessions.find((s) => s.token_hash === tokenHash);
  if (!ses || ses.revoked_at || new Date(ses.expires_at).getTime() <= nowMs) return null;
  const user = local.users.find((u) => u.id === ses.user_id);
  if (!user) return null;
  return { user: sanitizeUser(user), tokenHash };
}

export function extractBearerToken(req: Request): string | null {
  const hdr = req.headers.authorization;
  if (hdr && hdr.startsWith('Bearer ')) {
    return hdr.slice(7).trim();
  }
  return null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required (Bearer token missing).' });
      return;
    }
    const resolved = await resolveUserFromToken(token);
    if (!resolved) {
      res.status(401).json({ error: 'Invalid or expired session token.' });
      return;
    }
    req.user = resolved.user;
    req.sessionTokenHash = resolved.tokenHash;
    next();
  } catch {
    res.status(500).json({ error: 'Authentication verification failed.' });
  }
}
