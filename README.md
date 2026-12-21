# BowlPick

Real-time multiplayer web app where players create a private room, drop folded slips of paper into a shared fishbowl, mix it live, and take turns drawing one slip privately.

## Live Demo

- **Frontend:** https://bowl-pick.vercel.app
- **Backend:** https://bowlpick.onrender.com (health check: `/health`)

> The backend runs on Render's free tier and spins down after inactivity. The first request after idle may take ~50 seconds to wake up.

## Features

- **Room lobbies & invite links:** Create or join rooms with a 6-character uppercase code (excluding `0`, `O`, `1`, `I`, `L`) or via direct `/room/:code` links.
- **Secret paper slips:** Submit 1–5 trimmed slips per person (up to 200 characters each) and edit them until the host locks the bowl. Room state responses are strictly scoped per player so other players' slips and assignments are never sent.
- **Fair draws:** Uses a random derangement (zero self-draws) when self-draw is OFF with 1 slip per person, and a Fisher-Yates shuffle otherwise. Re-mixing the bowl re-permutes remaining slips validly.
- **Interactive glass fishbowl:** Active picker can grab and shake the bowl (Pointer Events for mouse and touch) with live drag mirroring to waiting players, swirling paper physics, direct slip picking, and a Tap to Peek / Hide Slip privacy blur toggle.
- **Optional turn timer:** Choose `No Timer`, `30s`, `45s`, `60s`, or `90s` when creating a room or before locking the lobby. Active timers are enforced server-side with automatic timeout advancement; hosts can also manually skip turns or kick players while `OPEN`.
- **Leave & rejoin recovery:** Non-host players can explicitly leave a room (removing their slips in `OPEN` or advancing the turn in `DRAWING`). Credentials persist in `localStorage` and `sessionStorage` so refreshing or reopening `/room/:code` automatically rejoins, and `/` shows a **Rejoin Recent Bowl** list.
- **Protections:** Constant-time `hostToken` / `playerToken` checks (`crypto.timingSafeEqual`), CSPRNG tokens/codes/shuffles (`node:crypto`), per-socket sliding-window rate limiting, memory caps (`200` rooms / `50` players per room), strict production CORS via `CLIENT_URL`, HTTP security headers, and plain React text rendering (XSS-safe).

## Tech Stack & Architecture

npm workspaces monorepo:

```text
BowlPick/
├── shared/   # @bowlpick/shared — TypeScript types, Socket.IO event contracts, constants, validation
├── client/   # @bowlpick/client — React 19, Vite, TypeScript, Tailwind CSS v4, Socket.IO client
└── server/   # @bowlpick/server — Node.js, Express, Socket.IO, TypeScript
```

- **Frontend (`client/`):** React (Vite) + TypeScript + Tailwind CSS with a retro pixel-art UI and custom SVG sprites.
- **Backend (`server/`):** Node.js + Express + Socket.IO backed by an in-memory `RoomRepository` interface (24-hour inactivity TTL purged every 15 minutes), `TurnTimerManager`, and `SocketRateLimiter`.

## Local Development

**Prerequisites:** Node.js 20+ and npm 10+.

1. Install dependencies from the repo root:
   ```bash
   npm install
   ```

2. Build `@bowlpick/shared` (required before running the server or client for the first time):
   ```bash
   npm run build --workspace=shared
   ```

3. Start the server (`http://localhost:3001`):
   ```bash
   npm run dev:server
   ```

4. Start the client in a separate terminal (`http://localhost:5173`):
   ```bash
   npm run dev:client
   ```

5. Production build (all workspaces):
   ```bash
   npm run build
   ```

### Environment Variables

See `server/.env.example` and `client/.env.example`:

- **Server (`server/.env`):**
  - `PORT` — HTTP/Socket.IO port (default: `3001`)
  - `NODE_ENV` — `development` or `production`
  - `CLIENT_URL` — Allowed frontend origin(s), comma-separated (default: `http://localhost:5173` in development; required exact origin in production, wildcards `*` are disallowed)
- **Client (`client/.env`):**
  - `VITE_SERVER_URL` — Public backend URL for Socket.IO (default: `http://localhost:3001`)

## Running Tests

```bash
npm test
```

Runs Vitest in `@bowlpick/server`, covering:
- Derangement guarantee across 1,000 runs (including repeated shakes and 2-player rooms)
- Privacy isolation (no leakage of other players' slips, draws, or tokens)
- Turn locking, duplicate-draw prevention, and `bowl_drag` enforcement
- Turn timer expiration, early-cancel cleanup, and No Timer mode
- `leave_room`, `reconnect_room`, and kick `hostToken` validation
- Malformed payload handling, `SocketRateLimiter`, and room participant caps
- Multi-client Socket.IO integration flows

## Deployment

- **Vercel (Frontend):** Set the project Root Directory to `client/` and configure `VITE_SERVER_URL=https://bowlpick.onrender.com`. `client/vercel.json` rewrites `/(.*)` to `/index.html` so `/room/:code` deep links work on direct load and refresh.
- **Render (Backend):** Build command `npm install && npm run build --workspace=shared && npm run build --workspace=server`, start command `npm run start --workspace=server`, and set `NODE_ENV=production` and `CLIENT_URL=https://bowl-pick.vercel.app`.
