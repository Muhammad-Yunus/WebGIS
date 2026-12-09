import { Router } from 'express';
import {
  checkRateLimit,
  createSession,
  createUserRecord,
  findUserByEmail,
  getAuthOverview,
  hashPassword,
  requireAuth,
  revokeSession,
  sanitizeUser,
  verifyBootstrapPasscode,
  verifyPassword,
  type AuthenticatedRequest,
} from '../auth.ts';
import { appendWorkerLog } from '../repo.ts';

export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

authRouter.get('/status', async (_req, res) => {
  try {
    const overview = await getAuthOverview();
    res.json(overview);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Status check failed' });
  }
});

// Atomic first-run admin setup / claim route
authRouter.post('/bootstrap', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`bootstrap:${ip}`, 10, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many bootstrap attempts. Please wait a few minutes.' });
      return;
    }

    const overview = await getAuthOverview();
    if (!overview.needsBootstrap) {
      res.status(409).json({ error: 'Admin account is already initialized. Please sign in.' });
      return;
    }

    const { email, fullName, password, passcode } = req.body ?? {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    if (typeof fullName !== 'string' || fullName.trim().length < 2) {
      res.status(400).json({ error: 'Full name (at least 2 characters) is required.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    if (overview.requiresBootstrapPasscode) {
      if (typeof passcode !== 'string' || !verifyBootstrapPasscode(passcode)) {
        res.status(403).json({ error: 'Invalid ADMIN_BOOTSTRAP_PASSCODE.' });
        return;
      }
    }

    const passwordHash = await hashPassword(password);
    const user = await createUserRecord({
      email,
      fullName,
      role: 'admin',
      passwordHash,
    });
    const session = await createSession(user.id);
    await appendWorkerLog(user.id, 'Auth', 'success', `Admin account ${user.email} initialized.`);

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: sanitizeUser(user),
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'EMAIL_EXISTS') {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    res.status(500).json({ error: 'Failed to create admin account.' });
  }
});

authRouter.post('/register', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`register:${ip}`, 10, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many registration attempts. Please try again shortly.' });
      return;
    }

    const overview = await getAuthOverview();
    if (overview.needsBootstrap) {
      res.status(400).json({ error: 'Initialize the workspace admin account first.' });
      return;
    }

    const { email, fullName, password } = req.body ?? {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    if (typeof fullName !== 'string' || fullName.trim().length < 2) {
      res.status(400).json({ error: 'Full name (at least 2 characters) is required.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const existing = await findUserByEmail(email);
    if (existing) {
      res.status(409).json({ error: 'Email address is already registered.' });
      return;
    }

    const passwordHash = await hashPassword(password);
    const user = await createUserRecord({
      email,
      fullName,
      role: 'analyst',
      passwordHash,
    });
    const session = await createSession(user.id);
    await appendWorkerLog(user.id, 'Auth', 'info', `Registered analyst account ${user.email}.`);

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: sanitizeUser(user),
    });
  } catch {
    res.status(500).json({ error: 'Registration failed.' });
  }
});

authRouter.post('/login', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    const { email, password } = req.body ?? {};
    const normEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!checkRateLimit(`login:${ip}:${normEmail}`, 8, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many failed sign-in attempts. Wait 5 minutes.' });
      return;
    }

    if (!EMAIL_RE.test(normEmail) || typeof password !== 'string' || password.length === 0) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = await findUserByEmail(normEmail);
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const session = await createSession(user.id);
    await appendWorkerLog(user.id, 'Auth', 'info', `Signed in: ${user.email} (${user.role}).`);

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: sanitizeUser(user),
    });
  } catch {
    res.status(500).json({ error: 'Sign-in failed.' });
  }
});

authRouter.post('/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (req.sessionTokenHash) {
      await revokeSession(req.sessionTokenHash);
    }
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to revoke session.' });
  }
});

authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});
