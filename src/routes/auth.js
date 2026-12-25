import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  parseEmail,
  parseOtp,
  parsePasswordChange,
  parsePasswordReset,
  parseProfile,
  parseRegister,
} from '../validate.js';

export function authRoutes(auth, passwordReset) {
  const r = Router();
  const meta = (req) => ({ userAgent: req.get('user-agent') ?? null, ip: req.ip ?? null });

  r.post('/register', async (req, res) => {
    res.status(201).json(await auth.register(parseRegister(req.body), meta(req)));
  });

  r.post('/login', async (req, res) => {
    res.json(await auth.login(req.body?.email, req.body?.password, meta(req)));
  });

  r.post('/forgot-password', (req, res) => {
    res.json(passwordReset.request(parseEmail(req.body)));
  });

  r.post('/verify-otp', (req, res) => {
    const { email, otp } = parseOtp(req.body);
    res.json(passwordReset.verify(email, otp));
  });

  r.post('/reset-password', async (req, res) => {
    const { token, password } = parsePasswordReset(req.body);
    await passwordReset.reset(token, password);
    res.status(204).end();
  });

  r.post('/refresh', (req, res) => {
    res.json(auth.refresh(req.body?.refresh_token, meta(req)));
  });

  r.post('/logout', requireAuth(auth), (req, res) => {
    auth.logout(req.accessToken, req.body?.refresh_token);
    res.status(204).end();
  });

  r.get('/me', requireAuth(auth), (req, res) => {
    res.json({ user: auth.publicUser(req.user) });
  });

  r.patch('/me', requireAuth(auth), (req, res) => {
    res.json({ user: auth.updateProfile(req.user.id, parseProfile(req.body)) });
  });

  r.post('/password', requireAuth(auth), async (req, res) => {
    const { current, next } = parsePasswordChange(req.body);
    res.json(await auth.changePassword(req.user.id, current, next, meta(req)));
  });

  return r;
}
