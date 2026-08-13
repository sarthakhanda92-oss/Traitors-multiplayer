# Traitors Multiplayer Game

A browser multiplayer prototype for the Traitors-style game described by the user.

## Features

- Create a room with a short game code.
- Share the room URL/code with friends.
- Up to 21 total players.
- Any empty slots are filled with bots when the host starts.
- Randomly assigns 3 starting traitors.
- Each normal round:
  1. Public chat: 3 messages per living player.
  2. Secret traitor chat: only living traitors can see/send.
  3. Traitors vote for a murder.
  4. Murder result is revealed.
  5. Public chat again: 3 messages per living player.
  6. Everyone votes to eliminate one player.
  7. Eliminated player's role is revealed.
- Basic bot conversation and voting.
- Server-authoritative game state.
- Final winner logic: all traitors eliminated = faithful win; traitors reaching parity with faithfuls = traitor win.

## Run locally

Requires Node.js 20+.

```bash
npm install
npm start
```

Open http://localhost:3000.

## Deploy for friends

Deploy the project to a Node-compatible host such as Render, Railway, Fly.io, or another host supporting persistent WebSocket connections.

Start command:

```bash
npm start
```

The server listens on `process.env.PORT`.

## Important production improvements

This is a playable prototype, not a production-grade competitive game. For a public release, add:
- persistent room storage / reconnect handling
- stronger server-side anti-cheat validation
- host migration
- private role delivery instead of including roles in public state
- proper final voting rules and endgame conditions
- bot personality/strategy models
- moderation/rate limiting
- HTTPS and secure cookies/authentication
- room expiration
- mobile PWA manifest/service worker


## Multiplayer security note

The server is authoritative. Roles are not included in the public room state; each client receives only its own role privately. Traitor chat is delivered only to living traitor sockets.
