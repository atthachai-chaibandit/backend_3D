import cors from 'cors';
import express from 'express';
import { createAuthService } from './auth-service.js';
import { config } from './config.js';
import { authRoutes } from './routes/auth.js';

export function createApp(db) {
  const app = express();
  const auth = createAuthService(db);

  app.disable('x-powered-by');
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/auth', authRoutes(auth));

  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
  app.use((err, _req, res, _next) => {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}
