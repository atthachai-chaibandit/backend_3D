import { HttpError } from '../validate.js';

export function bearer(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  return m ? m[1] : null;
}

export function requireAuth(auth) {
  return (req, _res, next) => {
    const token = bearer(req);
    const user = token && auth.authenticate(token);
    if (!user) return next(new HttpError(401, 'unauthorized'));
    req.user = user;
    req.accessToken = token;
    next();
  };
}

export function requireRole(...roles) {
  return (req, _res, next) =>
    roles.includes(req.user?.role) ? next() : next(new HttpError(403, 'forbidden'));
}
