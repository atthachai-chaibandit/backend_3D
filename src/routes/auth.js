import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { parseRegister } from '../validate.js';

export function authRoutes(auth) {
  const r = Router();
  const meta = (req) => ({ userAgent: req.get('user-agent') ?? null, ip: req.ip ?? null });

  r.post('/register', async (req, res) => {
    res.status(201).json(await auth.register(parseRegister(req.body), meta(req)));
  });

  r.post('/login', async (req, res) => {
    res.json(await auth.login(req.body?.email, req.body?.password, meta(req)));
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

  return r;
}
