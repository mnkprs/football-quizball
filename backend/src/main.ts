// MUST be the first import — instruments http/fetch/process before
// NestJS loads any module. Anything above this line is not captured.
import './instrument';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { requestContextMiddleware } from './common/observability/request-context';
import helmet from 'helmet';
import cluster from 'cluster';
import os from 'os';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));

  // Enter the per-request AsyncLocalStorage counter context before anything
  // else so ALL downstream work — guards, pino-http, handlers, and routes
  // registered directly on the http adapter (/api/health below) — attributes
  // its Supabase/Redis activity to the request. See common/observability/.
  app.use(requestContextMiddleware);

  // Cap request body size to bound payload-based abuse. 64kb keeps ~5x headroom
  // over the largest legitimate payload — Apple App Store Server Notifications V2
  // `signedPayload` (a JWS carrying an x5c cert chain, ~8-12kb) — while tightening
  // Express's 100kb default. No backend route accepts large uploads (avatars upload
  // directly to Supabase Storage). `rawBody` capture is preserved by useBodyParser.
  app.useBodyParser('json', { limit: '64kb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '64kb' });

  // Trust exactly one proxy hop — Railway's edge (`server: railway-hikari`),
  // which terminates TLS and appends the real client to X-Forwarded-For.
  //
  // Without this, Express reports `req.ip` as the edge proxy's address for
  // EVERY caller, so the throttler's IP fallback collapsed the entire platform
  // into a handful of shared buckets. `1` (not `true`) is deliberate: it reads
  // the hop the proxy itself appended, so a client-supplied X-Forwarded-For
  // cannot spoof its way into a fresh rate-limit bucket.
  //
  // No response compression is registered here on purpose — Railway's edge
  // already gzips responses above its size threshold (verified against
  // /api/leaderboard: `content-encoding: gzip`). Adding `compression()` would
  // duplicate that work on our own CPU.
  app.set('trust proxy', 1);

  // helmet defaults already emit a restrictive Content-Security-Policy; additionally
  // deny framing outright since this is a JSON API that is never legitimately embedded.
  app.use(helmet({ frameguard: { action: 'deny' } }));

  const allowedOrigins = process.env['CORS_ORIGIN']
    ? process.env['CORS_ORIGIN'].split(',').map((o) => o.trim())
    : [
        'http://localhost:4200',
        'http://localhost:4300',
        'https://localhost',
        'capacitor://localhost',
        ...(process.env['NODE_ENV'] === 'production'
          ? ['https://football-quizball.vercel.app']
          : []),
      ];

  app.enableCors({
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Health check for Railway
  const httpAdapter = app.getHttpAdapter();
  httpAdapter.get(
    '/api/health',
    (_req: unknown, res: { json: (o: object) => void }) =>
      res.json({ status: 'ok' }),
  );

  const port = process.env['PORT'] ?? 3000;
  await app.listen(port, '0.0.0.0');
  console.info(`Stepover backend running on port ${port}`);
}

// Cluster mode: use all CPU cores in production (Railway provides multi-core instances).
// Cron jobs and distributed locks are Redis-backed, so running on multiple workers is safe.
// Disable with DISABLE_CLUSTER=1 for local dev or single-core environments.
const isClustered =
  process.env['NODE_ENV'] === 'production' &&
  process.env['DISABLE_CLUSTER'] !== '1' &&
  cluster.isPrimary;

if (isClustered) {
  const maxWorkers = parseInt(process.env['MAX_WORKERS'] ?? '2', 10);
  const numWorkers = Math.min(os.cpus().length, maxWorkers);
  console.info(`Primary ${process.pid} starting ${numWorkers} workers`);
  for (let i = 0; i < numWorkers; i++) cluster.fork();
  cluster.on('exit', (worker) => {
    console.warn(`Worker ${worker.process.pid} died — restarting`);
    cluster.fork();
  });
} else {
  bootstrap();
}
