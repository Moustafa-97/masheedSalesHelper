import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { timingSafeEqual } from 'node:crypto';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Requests changing data must come from the app's own pages: a browser on another site gets 403
 * (on top of the SameSite cookie). Tools without an Origin header (tests, scripts) still pass.
 */
export function originCheck(allowed: string[]) {
  const origins = new Set(allowed.map((o) => o.trim().replace(/\/$/, '')));
  return (req: Request, res: Response, next: NextFunction) => {
    if (!UNSAFE.has(req.method)) return next();
    let origin = req.get('origin');
    if (!origin && req.get('referer')) {
      try {
        origin = new URL(req.get('referer')!).origin;
      } catch {
        origin = 'invalid';
      }
    }
    const site = req.get('sec-fetch-site');
    if ((origin && !origins.has(origin)) || site === 'cross-site') {
      return res.status(403).json({ statusCode: 403, message: 'Request from another site refused' });
    }
    next();
  };
}

/**
 * A simple limit per address: 600 requests a minute overall, 30 a minute on sign-in. Enough for
 * normal use, stops scripted hammering. (Wrong passwords are also counted per login in the database.)
 */
export function rateLimit() {
  const windows = new Map<string, { start: number; count: number }>();
  setInterval(() => {
    const cutoff = Date.now() - 60_000;
    for (const [k, w] of windows) if (w.start < cutoff) windows.delete(k);
  }, 60_000).unref();
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = req.path.startsWith('/auth/login');
    const key = `${auth ? 'auth' : 'all'}:${req.ip}`;
    const limit = auth ? 30 : 600;
    const now = Date.now();
    const w = windows.get(key);
    if (!w || now - w.start > 60_000) windows.set(key, { start: now, count: 1 });
    else if (++w.count > limit) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ statusCode: 429, message: 'Too many requests. Wait a minute' });
    }
    next();
  };
}

/**
 * Once online, the API only answers requests that came through the web app, which adds a shared
 * key (INTERNAL_KEY, set on both). Calling the server's address directly gets 403, so nobody can
 * skip the web app or fake their address to dodge the limits. /health stays open for the host.
 */
export function internalKeyCheck(key: string) {
  const expected = Buffer.from(key);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health') return next();
    const given = Buffer.from(req.get('x-internal-key') ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return res.status(403).json({ statusCode: 403, message: 'Forbidden' });
    }
    next();
  };
}

/** Shared by main.ts and the e2e tests so both run the same pipeline. */
export function configureApp(app: INestApplication) {
  const express = app as NestExpressApplication;
  // Who the client is, behind the web app's proxy (and the host's proxy once deployed): only
  // forwarded addresses from trusted hops count, so nobody can fake one to dodge the limits.
  express.set('trust proxy', process.env.TRUST_PROXY ?? 'loopback');
  express.disable('x-powered-by');
  express.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], imgSrc: ["'self'", 'data:'] } },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      hsts: process.env.COOKIE_SECURE === 'true' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );
  if (process.env.INTERNAL_KEY) app.use(internalKeyCheck(process.env.INTERNAL_KEY));
  app.use(cookieParser());
  const origins = (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',');
  if (process.env.NODE_ENV !== 'test') app.use(rateLimit());
  app.use(originCheck(origins));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableCors({ origin: origins, credentials: true });
  app.enableShutdownHooks();
  return app;
}

/** Refuses to start in production with settings that would weaken security. */
export function checkProductionConfig(env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  const problems: string[] = [];
  if (env.COOKIE_SECURE !== 'true') problems.push('COOKIE_SECURE must be true (HTTPS only cookies)');
  const origins = (env.WEB_ORIGIN ?? '').split(',').filter(Boolean);
  if (!origins.length || origins.some((o) => !o.startsWith('https://'))) problems.push('WEB_ORIGIN must be the https:// address of the site');
  if (!env.JWT_SECRET || Buffer.byteLength(env.JWT_SECRET) < 32 || /change|secret|example/i.test(env.JWT_SECRET)) {
    problems.push('JWT_SECRET must be a long random value (openssl rand -base64 48)');
  }
  if (!env.INTERNAL_KEY || Buffer.byteLength(env.INTERNAL_KEY) < 32) problems.push('INTERNAL_KEY must be a long random value, the same on the API and the web app');
  if (problems.length) throw new Error(`Unsafe production settings:\n- ${problems.join('\n- ')}`);
}
