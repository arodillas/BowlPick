import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '@bowlpick/shared';
import { InMemoryRoomRepository } from './repository/InMemoryRoomRepository.js';
import { RoomService } from './domain/roomService.js';
import { registerSocketHandlers } from './socket/registerSocketHandlers.js';
import { TurnTimerManager } from './socket/turnTimerManager.js';

const PORT = Number(process.env.PORT ?? 3001);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

function resolveAllowedOrigins(): string[] {
  const raw = process.env.CLIENT_URL ?? process.env.CLIENT_ORIGIN;
  if (!raw || raw.trim().length === 0) {
    if (IS_PRODUCTION) {
      console.warn(
        '[security] CLIENT_URL is not set in production. CORS will deny cross-origin requests.'
      );
      return [];
    }
    return ['http://localhost:5173'];
  }

  const parsed = raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (IS_PRODUCTION && parsed.includes('*')) {
    console.warn(
      '[security] Wildcard (*) CORS origin is disallowed in production. Ignoring wildcard entries.'
    );
    return parsed.filter((o) => o !== '*');
  }

  return parsed;
}

const allowedOrigins = resolveAllowedOrigins();

const corsOriginValidator = (
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void
): void => {
  // Allow same-origin / non-browser health checks with no Origin header
  if (!origin) {
    callback(null, true);
    return;
  }
  const normalized = origin.trim().replace(/\/+$/, '');
  if (allowedOrigins.includes(normalized)) {
    callback(null, true);
    return;
  }
  callback(new Error('Origin not allowed by CORS'));
};

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Basic Helmet-equivalent HTTP security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Download-Options', 'noopen');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  if (IS_PRODUCTION) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
});

app.use(cors({ origin: corsOriginValidator }));
app.use(express.json({ limit: '16kb' }));

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', ok: true, service: 'bowlpick-server' });
});

const server = http.createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents>(server, {
  maxHttpBufferSize: 16 * 1024,
  cors: {
    origin: corsOriginValidator,
    methods: ['GET', 'POST'],
  },
});

const repo = new InMemoryRoomRepository();
const roomService = new RoomService(repo);
const timerManager = new TurnTimerManager();

registerSocketHandlers(io, roomService, timerManager);

// Purge inactive rooms every 15 minutes and clear any associated timers
setInterval(() => {
  const expiredCodes = repo.purgeExpired();
  for (const code of expiredCodes) {
    timerManager.clear(code);
  }
}, 15 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`BowlPick server listening on http://localhost:${PORT}`);
});
