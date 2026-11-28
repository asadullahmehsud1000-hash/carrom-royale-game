# Carrom Royale backend

## Run locally

1. Copy `.env.example` to `.env`, replace the Atlas database username/password in `MONGODB_URI`, and set `JWT_SECRET` to a private random value.
2. In Atlas, allow your current IP address and create a database user with read/write access to the project database.
3. Run `npm run dev` from this folder. The API and Socket.IO server listen on port `3000` by default.
4. Serve the game with Live Server at `http://127.0.0.1:5500/index.html`. The URL is set in `index.html`; CORS in `.env` allows both `127.0.0.1` and `localhost` on port `5500`.
5. Choose a mode and area, open **Online**, and select the desired total player count. Create an account or sign in. New passwords must be at least 12 characters and include an uppercase letter, a lowercase letter, a number, and a symbol. Existing accounts can still sign in with their current password.

For a sandboxed Astrocade `srcdoc` page that reports `Origin: null`, set `ALLOW_NULL_ORIGIN=true` in the Vercel backend project's Production environment and redeploy. This is a temporary testing exception because multiple unrelated opaque-origin pages also send `null`; set it back to `false` for normal deployments.

For a 2-player local check, open the game in a second browser profile and sign in with a second account. Three- and four-player queues need that many accounts. **VS Bots** and **Offline** continue to use the local game. Online matches skip style selection; the server picks one board, striker, and piece palette for the whole lobby. Each player sees their own baseline at the bottom of the rotated board view.

The server limits active games to eight occupied player seats. Extra users remain in the FIFO queue; when at least two seats are open, the queue screen offers a switch to a two-player search. Queue entries and live match state currently live in process memory, while completed match history and wallet records are saved to MongoDB. Run one backend process for this implementation. The Socket.IO Redis adapter distributes socket events, but does not by itself share queue, seat-counter, or authoritative game state across processes.

Vercel supports WebSockets in Functions, but each connection is pinned to its Function instance and reconnects may reach another instance. This implementation's in-memory matchmaking and game state therefore need shared coordination before running across multiple Function instances; MongoDB history storage alone does not provide that. See [Vercel's WebSocket guidance](https://vercel.com/kb/guide/do-vercel-serverless-functions-support-websocket-connections) and configure shared Redis or another realtime coordination layer before scaling beyond one backend process.

## HTTP API

- `GET /api/health`
- `POST /api/auth/register` with `{ "username": "player_one", "password": "StrongPass!2026" }` (replace with a unique password)
- `POST /api/auth/login` with the same fields; existing 8-character accounts remain valid
- `GET /api/auth/me` with `Authorization: Bearer <token>`
- `GET /api/wallet` and `GET /api/matches` with the same bearer token

Successful register/login replies include a JWT and the account profile. New accounts receive 5,000 coins.

## Socket.IO protocol

Connect with `auth: { token }` using the JWT from login/register.

- `matchmaking:join`: `{ mode, playerCount, team, area, time? }`
- `matchmaking:joined`, `matchmaking:progress`, `matchmaking:error`
- `matchmaking:cancel` / `matchmaking:cancelled`
- `game:started` and `game:reconnected` include the initial/current board snapshot
- `game:shot`: `{ dx, dy, power, slide? }`; the server checks the active turn and runs the game physics
- `game:frame` carries real-time board positions during a shot; `game:state`, `game:clock`, `game:shotRejected`, `game:finished` carry settled state and results
- `game:leave` begins the reconnect grace period; an unreturned player forfeits when it expires

`area` is the zero-based area index from the current game (0–6). Timed duration is in seconds and must be one of 120, 180, 300, 420, 600, or 900. `playerCount` is 2, 3, or 4; teams require 4. The solo All Shapes/Frames mode is not in online matchmaking.

The server has a copy of the pure `Match`/`World` rules in `src/game/game-core.js`. Keep that core aligned if the local rules change. Online clients send shot direction, power, and striker position; the server checks the turn, simulates the shot, and sends the authoritative board and score back to every player.

## Sign-up with email verification (OTP)

Accounts are only created after the player confirms their email:

1. `POST /api/auth/register` `{ email, username, password }` validates everything, blocks disposable email domains and stores a **pending** sign-up (not an account), then emails a 6-digit code (valid `OTP_TTL_MINUTES`, default 10).
2. `POST /api/auth/verify` `{ email, code }` checks the code (hashed, single-use, 5 wrong tries) and only then creates the account and returns `{ token, user }`.
3. `POST /api/auth/resend` `{ email }` sends a new code (cooldown, per-address and global daily caps).
4. `POST /api/auth/login` `{ username, password }` (per-IP limit plus a per-username lockout after repeated failures).

Rate limits and caps are stored in MongoDB (shared by all serverless instances). Accounts created before this change have no email and can still log in.

Email is sent through `src/services/mailer.js` (nodemailer/SMTP, Gmail app password works). To use another provider, add one entry to `providers` there. Set these in Vercel (Production): `SMTP_USER`, `SMTP_PASS` (Gmail App Password), optionally `MAIL_FROM`; see `.env.example` for the rest. Locally you can set `MAIL_PROVIDER=console` to print codes in the terminal.

Update the disposable-domain list with `npm update disposable-email-domains`.

## Seats, waiting line and turn rules

- Only `ONLINE_MAX_SEATS` (default 8) players can be in running matches at once. Everybody else waits in ONE first-come-first-served line. A player who has just finished and asks again goes to the back. A group is started when enough players with the same settings wait and enough seats are free; a group that has enough players but is waiting for seats is never overtaken.
- While waiting, a player can play a practice game offline (no coins). When a seat opens they get an invitation (`LOBBY_OFFER_SECONDS`); players sitting on the waiting screen are moved into the match directly.
- Friends: from the ONLINE hub a player can invite a friend by username (`friend:invite`) or share a 6-digit code that expires after `INVITE_CODE_MINUTES` (20); the friend enters it (`friend:redeem`) and the code owner is asked to accept. Invitations last `INVITE_SECONDS`. Friendly matches are 2-player Carrom with no coins at stake and use two seats. Set `window.CR_GAME_LINK` in the HTML files to the game's Astrocade link: it is shown in the "your friend is not registered" instructions.
- Every turn lasts `TURN_SECONDS` (60). When it runs out the turn passes to the next player. A player who misses `MISSED_TURNS_FORFEIT` turns in a row loses. If every player lets a turn run out in a row, everyone gets an "are you still there?" warning (`IDLE_WARNING_SECONDS`); if nobody reacts the match ends and the entry fees are refunded.
- A player who disconnects has `RECONNECT_GRACE_MS` to come back, then forfeits; if nobody is connected any more the match is cancelled and refunded.

## Forgot password

`POST /api/auth/forgot { email }` sends a 6-digit code (same answer whether or not the address has an account). `POST /api/auth/reset { email, code, password }` sets the new password, logs the player in, and invalidates every older login session (token version). Accounts created before email verification existed have no email on file and cannot use this.
