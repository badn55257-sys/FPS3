# Battle Arena X — Online Multiplayer Server

This project contains a Node.js WebSocket server intended to speak the version-5 multiplayer messages used by the supplied `Battle Arena X` HTML build.

## Project contents

- `server/src/index.js` — WebSocket server, rooms, matchmaking, movement snapshots, weapon events and basic hit handling.
- `server/package.json` — Node.js dependencies and start scripts.
- `server/render.yaml` — Render deployment blueprint.
- `Battle-Arena-X.html` — a copy of the supplied game. The game already has a **Settings → Multiplayer server → Server address** field.

## Important implementation note

The uploaded artifact is a bundled, browser-only HTML build; it does not include the original editable game/server source, full map collision data, or an authoritative server simulation. This server implements the client's observed v5 message envelope and the basic room/movement/combat loop. Movement and hit detection here are intentionally simplified (arena bounds and approximate player hit radius), not a production-grade recreation of the game's complete client physics or anti-cheat. Treat it as a working integration starter and test with two browsers before inviting players. If you need exact original movement/collision parity, the original source repository/server README is required.

## Run locally (Windows 11)

1. Install Node.js 20 LTS or newer from https://nodejs.org/.
2. Extract this ZIP.
3. Open the `server` folder.
4. In the folder address bar, type `cmd` and press Enter.
5. Run:

   ```bash
   npm install
   npm start
   ```

6. Open `http://localhost:8787/health`. You should see JSON with `"ok":true`.
7. Open `Battle-Arena-X.html` in Chrome or Edge.
8. In the game, open **Settings → Multiplayer server** and enter:

   ```text
   ws://localhost:8787/ws
   ```

9. Save/close Settings. Create a room in one browser and join its room code from a second browser. For a local test, use two separate browsers or an Incognito window.

## Deploy publicly on Render

1. Create/sign in to GitHub and create a **public** repository, for example `battle-arena-x-multiplayer`.
2. Upload the contents of this project to the repository. Keep the `server` folder at the repository root exactly as shown.
3. Sign in to https://render.com/ and choose **New → Blueprint**.
4. Connect the GitHub repository. Render detects `server/render.yaml` (if Blueprint root is repository root) and creates the web service. If Blueprint detection is unavailable, choose **New → Web Service**, select the repository, set **Root Directory** to `server`, **Build Command** to `npm install`, and **Start Command** to `npm start`.
5. Choose the Free plan if offered, then deploy.
6. After deployment, open the service URL plus `/health`, e.g. `https://YOUR-SERVICE.onrender.com/health`. Wait for `ok:true`.
7. In the game, open **Settings → Multiplayer server → Server address** and enter the WebSocket URL:

   ```text
   wss://YOUR-SERVICE.onrender.com/ws
   ```

   Replace `YOUR-SERVICE` with the actual Render service hostname. Do not include `/health`.
8. Do the same on your friend's game. Create a room, share the room code, and have your friend join.

Render free instances may sleep when idle and take time to wake. Free-plan availability and limits can change; check Render's current plan details before relying on it for tournaments.

## Protocol / operational notes

- The server expects the client's `hello` protocol version `5`.
- WebSocket endpoint: `/ws` (also `/`).
- Health endpoint: `/health`.
- Rooms are held in memory. Restarting/redeploying the service clears rooms and disconnects active matches.
- This starter does not persist accounts, XP, stats, or match history. The HTML's optional Supabase account/profile features are separate and are not configured by this server.
- For production use, add persistent storage, robust reconnect/resume, rate limits, authoritative map collision/physics, anti-cheat validation, monitoring, and load testing.
