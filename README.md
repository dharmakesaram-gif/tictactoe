# Tic-Tac-Toe Multiplayer

A sleek, real-time **Multiplayer Tic-Tac-Toe** web application built with **Vite**, **Vanilla JavaScript**, and **PeerJS (WebRTC P2P)** — runs completely serverlessly on Vercel with zero backend infrastructure or environment variables.

## Features

- **Online P2P Multiplayer (Default Mode)**: Create a 6-character room code or share an invite link (`?room=CODE`) to play live across browser tabs or devices using WebRTC DataChannels.
- **Turn Locking & Real-Time Sync**: Moves, win/draw checks, scoreboards, and rematches sync instantaneously between Host (`X`) and Guest (`O`).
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
3. Vercel automatically detects the **Vite** preset (`npm run build`, output directory `dist`).
4. Click **Deploy** — no environment variables are required.
