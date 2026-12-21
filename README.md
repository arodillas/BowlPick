# BowlPick

Real-time multiplayer web app where players create a private room, drop folded slips of paper into a shared fishbowl, mix it live, and take turns drawing one slip privately.

## Live Demo

- **Frontend:** https://bowl-pick.vercel.app
- **Backend:** https://bowlpick.onrender.com (health check: `GET /health` → `{ status: "ok" }`)

> The backend runs on Render's free tier and spins down after inactivity (~30–50s wake-up). The client automatically pings `/health` on mount and shows a pixel waking banner until the server is ready.

## Features

- **Room lobbies, invites & QR code:** Create or join rooms with a 6-character uppercase code (excluding `0`, `O`, `1`, `I`, `L`) or via direct `/room/:code` links. Share with **Copy Code**, **Copy Link** (with toast feedback), or a scannable **QR code invite modal**.
- **Immediate slip drop-in & slip limit modes:** Hosts choose **One each** (1 slip per player) or **Multiple / Unlimited** (up to a 500-slip room memory safety cap) when creating a room. Players drop trimmed slips (up to 200 characters) immediately via the **Drop Into Bowl** button, manual **drag-and-drop** into the fishbowl, or `Ctrl/Cmd + Enter`, with real-time bowl counts, falling-slip animations, duplicate rapid-drop suppression, and strict per-player server privacy.
- **Fair draws:** Uses a random derangement (zero self-draws) when self-draw is OFF in **One each** mode, and a Fisher-Yates shuffle otherwise (preferring non-self slips in **Unlimited** mode when self-draw is OFF). Re-mixing the bowl re-permutes remaining slips validly.
- **Interactive pixel fishbowl, confirmation tray & slip animations:** Active picker can grab and shake the transparent glass fishbowl (Pointer Events for mouse and touch) with live drag mirroring to waiting players, swirling paper physics, crisp drop/lift/unfold animations (respecting `prefers-reduced-motion`), a **Hide Slip / Tap to Peek** privacy blur toggle, and optional 8-bit paper-rustle SFX with a mute toggle. Clicking, tapping, or dragging a folded slip out of the bowl (or clicking **Pick Random Paper**) stages it client-side in a **Confirmation Tray** where it remains folded and unrevealed until confirmed—click **Confirm / Open Slip** (`Enter`/`Space`) to commit the draw and unfold it, or **Put Back in Bowl** (`Escape`, dragging it back into the bowl, or tapping another slip) to return it with a settle animation. Slips inside the bowl support arrow-key navigation, and the tray auto-clears on turn timeout, turn change, or round end.
- **Optional turn timer & host controls:** Choose `No Timer`, `30s`, `45s`, `60s`, or `90s` when creating a room or before locking the lobby. Active timers are enforced server-side with automatic timeout advancement; hosts can also manually **Skip** turns, **Kick** players while `OPEN`, and start a **New Round** (refilling the bowl) in `COMPLETED`.
- **Leave flow, host transfer & session recovery:** Any player—including the host—can leave cleanly. When the host leaves with other players remaining, host privileges automatically transfer to the next oldest connected player (rotating `hostToken` and notifying the new host privately), or the host can choose **End Room** for everyone; leaving alone deletes the room. Credentials persist in `localStorage` and `sessionStorage` so refreshing or reopening `/room/:code` automatically rejoins, and `/` shows a **Rejoin Recent Bowl** list.
- **Connection status & cold-start warm-up:** Live top-bar pill (`Connected`, `Reconnecting...`, `Offline`) synced to Socket.IO lifecycle events, plus a non-intrusive pixel bobbing-bowl banner when `GET /health` takes longer than ~2s to respond.
- **Protections:** Constant-time `hostToken` / `playerToken` checks (`crypto.timingSafeEqual`), CSPRNG tokens/codes/shuffles (`node:crypto`), per-socket sliding-window rate limiting, memory caps (`200` rooms / `50` players per room / `500` slips per room), strict production CORS via `CLIENT_URL`, HTTP security headers, and plain React text rendering (XSS-safe).

## Tech Stack & Architecture

npm workspaces monorepo:

```text
BowlPick/
├── shared/   # @bowlpick/shared — TypeScript types, Socket.IO event contracts, constants, validation
├── client/   # @bowlpick/client — React 19, Vite, TypeScript, Tailwind CSS v4, Socket.IO client, qrcode.react
└── server/   # @bowlpick/server — Node.js, Express, Socket.IO, TypeScript
```

- **Frontend (`client/`):** React (Vite) + TypeScript + Tailwind CSS with a retro pixel-art UI, custom SVG sprites, and `qrcode.react` for invite modals.
- **Backend (`server/`):** Node.js + Express (`GET /health`) + Socket.IO backed by an in-memory `RoomRepository` interface (24-hour inactivity TTL purged every 15 minutes), `TurnTimerManager`, and `SocketRateLimiter`.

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
  - `VITE_SERVER_URL` — Public backend URL for Socket.IO and `/health` pings (default: `http://localhost:3001`)

## Running Tests

```bash
npm test
```

Runs Vitest in `@bowlpick/server`, covering:
- Derangement guarantee across 1,000 runs (including repeated shakes and 2-player rooms)
- Privacy isolation (no leakage of other players' slips, draws, or tokens)
- Turn locking, duplicate-draw prevention, and `bowl_drag` enforcement
- Turn timer expiration, early-cancel cleanup, and No Timer mode
- Immediate slip drop-in (`slip_dropped`), duplicate rapid-drop suppression, and **One each** vs **Unlimited** slip limit modes
- `leave_room` (including automatic host transfer, `hostToken` rotation, and empty-room cleanup), `reconnect_room`, and kick `hostToken` validation
- Malformed payload handling, `SocketRateLimiter`, and room participant caps
- Multi-client Socket.IO integration flows

## Deployment

- **Vercel (Frontend):** Set the project Root Directory to `client/` and configure `VITE_SERVER_URL=https://bowlpick.onrender.com`. `client/vercel.json` rewrites `/(.*)` to `/index.html` so `/room/:code` deep links work on direct load and refresh.
- **Render (Backend):** Build command `npm install && npm run build --workspace=shared && npm run build --workspace=server`, start command `npm run start --workspace=server`, and set `NODE_ENV=production` and `CLIENT_URL=https://bowl-pick.vercel.app`.
