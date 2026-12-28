import cors from 'cors';
import express from 'express';
import { createAuthService } from './auth-service.js';
import { config } from './config.js';
import { sendOtpMail } from './mailer.js';
import { createPasswordReset } from './password-reset.js';
import { limitConcurrency } from './queue.js';
import { sliceModel } from './slicer.js';
import { authRoutes } from './routes/auth.js';
import { catalogRoutes, MATERIAL_SPEC, PRINTER_SPEC } from './routes/catalog.js';
import { lineNotificationRoutes } from './routes/line-notifications.js';
import { notifyShop } from './notify.js';
import { contactRequestRoutes } from './routes/contact-requests.js';
import { modelRoutes } from './routes/models.js';
import { estimateJobRoutes } from './routes/estimate-jobs.js';
import { quoteRoutes } from './routes/quotes.js';
import { sharedRoutes } from './routes/shared.js';
import { settingsRoutes } from './routes/settings.js';
import { userRoutes } from './routes/users.js';

export function createApp(db, { slice = sliceModel, notify = notifyShop, sendMail = sendOtpMail } = {}) {
  const app = express();
  const auth = createAuthService(db);

  app.disable('x-powered-by');

  // log ทุกคำขอ: method, path, status, เวลา, origin (ไม่ log body หรือ token)
  if (!process.env.NODE_TEST_CONTEXT) {
    app.use((req, res, next) => {
      const start = process.hrtime.bigint();
      res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        console.log(
          `${new Date().toISOString()} ${req.method} ${req.originalUrl.replace(/(\/shared\/requests\/)[^/?]+/, '$1***')} -> ${res.statusCode} ` +
            `${ms.toFixed(0)}ms origin=${req.get('origin') ?? '-'} auth=${req.get('authorization') ? 'yes' : 'no'}`,
        );
      });
      next();
    });
  }
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/auth', authRoutes(auth, createPasswordReset(db, sendMail)));
  app.use('/users', userRoutes(db, auth));
  app.use('/settings', settingsRoutes(db, auth));
  app.use('/printers', catalogRoutes({ db, auth, table: 'printers', spec: PRINTER_SPEC, label: 'printer', listAll: true }));
  app.use('/materials', catalogRoutes({ db, auth, table: 'materials', spec: MATERIAL_SPEC, label: 'material' }));
  app.use('/models', modelRoutes(db, auth));
  app.use('/estimate-jobs', estimateJobRoutes(db, auth));
  app.use('/contact-requests', contactRequestRoutes(db, auth, notify));
  app.use('/shared', sharedRoutes(db, auth));
  app.use('/quotes', quoteRoutes(db, auth, limitConcurrency(slice, config.sliceConcurrency)));
  app.use('/line-notifications', lineNotificationRoutes(db, auth));

  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
  app.use((err, _req, res, _next) => {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'file too large' });
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}
