# Tic-Tac-Toe Multiplayer

A sleek, real-time **Multiplayer Tic-Tac-Toe** web application built with **Vite**, **Vanilla JavaScript**, a same-origin **Vercel Serverless Room API (`/api/room`)**, and instant **`BroadcastChannel` multi-tab sync** — works reliably across mobile, desktop, iOS Safari, and sandboxed browsers without third-party signaling servers or WebRTC NAT issues.

## Features

- **Online Rooms (Default Mode)**: Create a 6-character room code, share an invite link (`?room=CODE`), or click **Open 2nd Tab** to play live across devices or browser tabs.
- **Turn Locking & Cloud Room Sync**: Moves, win/draw detection, scoreboards, reactions, and rematches sync seamlessly via `/api/room` with self-healing room state and instant `BroadcastChannel` delivery inside the same browser.
- **Quick Reactions**: Send live floating reactions (`🔥`, `👏`, `GG!`, `Nice move!`, `Rematch?`) during online matches.
- **Alternating Starters**: Starting player alternates between `X` and `O` each round.
- **Local 2P (Pass & Play)**: Play on the same screen with friends.
- **vs Smart AI**: Challenge an unbeatable minimax `O` opponent.

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```

## Deploying to Vercel

1. Push this repository to GitHub.
2. Import the repository at [vercel.com/new](https://vercel.com/new).
3. Vercel automatically detects **Vite** (`npm run build`, output directory `dist`) and deploys `/api/room.js` as a serverless function — no environment variables required.
