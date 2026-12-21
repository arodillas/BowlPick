# BowlPick

Real-time multiplayer web application where a host creates a private lobby with a shareable room code, friends drop virtual slips of paper into a bowl, and participants take turns **picking up, shaking/mixing the bowl, and privately drawing one paper** without anyone else seeing what they got.

## Project Structure

- `/shared` — Shared TypeScript types, Socket.IO event contracts, and validation helpers (`@bowlpick/shared`)
- `/server` — Node.js + Express + Socket.IO backend with `RoomRepository` interface, derangement/shuffle engine, and Vitest unit tests
- `/client` — React (Vite) + TypeScript + Tailwind CSS mobile-first frontend

## Prerequisites

- Node.js 20+ and npm 10+

## Setup & Local Development

1. **Install dependencies** (from the repository root):
   ```bash
   npm install
   ```

2. **Build the shared package** (required before starting server or client the first time):
   ```bash
   npm run build --workspace=shared
   ```

3. **Run unit tests**:
   ```bash
   npm test
   ```

4. **Start the server** (runs on `http://localhost:3001`):
   ```bash
   npm run dev:server
   ```

5. **Start the client** (in a separate terminal, runs on `http://localhost:5173`):
   ```bash
   npm run dev:client
   ```

## Production Build

```bash
npm run build
```
