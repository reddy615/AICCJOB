# Krikbuzz Live

Krikbuzz Live is a MERN cricket application. Phase 1 provides the project foundation and secure account authentication. Phase 2 adds a continuously simulated, persisted demo T20 match and its read/admin APIs. Phase 3 adds authenticated Socket.IO delivery broadcasting with replay and reconnect recovery. Phase 4 adds persistent over-run predictions and a paginated points leaderboard. Later-phase features remain out of scope.

## Technology

- **Client:** React 18, Vite, JavaScript, Tailwind CSS, React Router, Axios, Context API, Lucide React
- **API:** Node.js, Express, MongoDB, Mongoose, JWT, bcrypt, dotenv, CORS, Helmet, Socket.IO
- **Realtime client:** Socket.IO client
- **Testing/development:** Jest, Supertest, Vitest, Testing Library, Nodemon, Concurrently

## Architecture

The Express API is organized into routes, controllers, services, validators, middleware, models, and configuration. Authentication is implemented in the service layer; the authentication middleware verifies signed, expiring JWTs and loads the account from MongoDB for each protected request. Authorization checks the loaded database role, not a client-provided role or an untrusted JWT claim. The match engine stores matches, innings, and deliveries separately, calculates innings totals as each delivery is committed, and runs its simulator in the backend without a connected frontend. Socket.IO is attached to the same HTTP server as Express and broadcasts only after a delivery transaction commits.

The React client separates auth pages, shared components, route protection, API access, and auth state. Bearer credentials are held in **sessionStorage**, not localStorage, and revalidated with `/api/auth/me` on page load. This reduces persistence after a browser session ends, but JavaScript-accessible storage remains exposed to successful XSS; deploy with a strong Content Security Policy and consider a consistently implemented HttpOnly-cookie design for a future security-hardening phase.

## Folder structure

```text
krikbuzz-live/
├── client/
│   ├── src/
│   │   ├── components/{auth,common,live,predictions,leaderboard}/
│   │   ├── context/
│   │   ├── hooks/
│   │   ├── pages/{auth,dashboard}/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── App.jsx
│   │   ├── main.jsx
│   │   └── index.css
│   └── package.json
├── server/
│   ├── src/
│   │   ├── config/
│   │   ├── controllers/
│   │   ├── middleware/
│   │   ├── models/
│   │   ├── routes/
│   │   ├── scripts/
│   │   ├── services/
│   │   ├── utils/
│   │   └── validators/
│   ├── tests/
│   ├── server.js
│   └── package.json
├── .gitignore
├── package.json
└── README.md
```

## Installation

Requirements: Node.js 20.19+ and a transaction-capable MongoDB replica set (local or hosted).

```bash
npm install
npm --prefix server install
npm --prefix client install
```

## Environment configuration

The project uses exactly one environment file: the repository-root `.env`. Create it at the repository root and keep backend secrets there. Do not create additional environment files.

```dotenv
PORT=5000
NODE_ENV=development
MONGO_URI=mongodb://127.0.0.1:27017/krikbuzz-live?replicaSet=rs0
JWT_SECRET=replace-with-a-random-secret-at-least-32-characters-long
JWT_EXPIRES_IN=1d
CLIENT_ORIGIN=http://localhost:5173
ADMIN_EMAIL=
ADMIN_PASSWORD=
SIMULATION_ENABLED=true
SIMULATION_INTERVAL_MS=3000
GEMINI_API_KEY=
GEMINI_MODEL=
REDIS_REQUIRED=false
REDIS_FALLBACK_POLICY=fail_closed
```

Set `MONGO_URI` and a random `JWT_SECRET` of at least 32 characters. `JWT_EXPIRES_IN` accepts a jsonwebtoken duration (for example `1h` or `1d`). `CLIENT_ORIGIN` may contain a comma-separated allowlist. Admin bootstrap also requires a valid `ADMIN_EMAIL` and an `ADMIN_PASSWORD` between 12 and 72 characters. Never commit the root `.env`.

`SIMULATION_ENABLED` defaults to `true`. The demo simulator attempts a delivery every 3000 milliseconds. The interval is measured between sequential simulation attempts; a delivery is persisted before another is started.

The frontend reads only explicitly permitted `VITE_*` variables from the same root `.env`. Set `VITE_API_URL` if the API is not at its default:

```dotenv
VITE_API_URL=http://localhost:5000
```

For Redis fail-closed operation, configure either `REDIS_URL` or `REDIS_HOST` in the same root `.env`. `REDIS_URL` may include the Redis credentials and TLS scheme; alternatively configure `REDIS_HOST`, `REDIS_PORT`, `REDIS_USERNAME`, `REDIS_PASSWORD`, `REDIS_DB`, and `REDIS_TLS`. With `REDIS_REQUIRED=false` and `REDIS_FALLBACK_POLICY=fail_closed`, no Redis endpoint is currently configured, so startup rejects the configuration. This is intentional: fail_closed never permits process-local ownership when Redis is unconfigured. Do not change this policy to `local` unless the deployment is intentionally single-instance.

## Run the application

Start MongoDB and configure the root `.env`, then from the repository root:

```bash
npm run dev       # API and Vite client together
npm run server    # API only (port from PORT, defaults to 5000)
npm run client    # client only (Vite defaults to port 5173)
```

The client is served by Vite at `http://localhost:5173`. The API listens at `http://localhost:5000` by default. The server validates required configuration, connects to MongoDB, creates or resumes the demo match, and only then starts its simulator. SIGINT/SIGTERM stop the simulator before gracefully closing HTTP and MongoDB.

## Database setup

Create a MongoDB database and set its connection string in `MONGO_URI`. The Phase 2 simulator uses MongoDB transactions to commit the sequence counter, ball, innings score, and match state atomically. **Use a replica set** (including a single-node replica set for local development) or a transaction-capable MongoDB deployment. A standalone MongoDB server does not support the simulation write transaction. For a local single-node replica set, start `mongod` with `--replSet rs0`, run `rs.initiate()` once in `mongosh`, and use the `replicaSet=rs0` URI shown above. Mongoose creates unique indexes for users, matches, innings cycles, and match delivery sequences.

User passwords are hashed with bcrypt (12 salt rounds); API responses never include the password hash. Duplicate emails return HTTP 409.

Create an admin separately from public registration:

1. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the root `.env`.
2. Run `npm --prefix server run bootstrap-admin`.

The bootstrap command creates one admin account and refuses to modify an existing account. Do not expose this command or its environment configuration to the public. Public signup ignores client-supplied roles and always creates a `fan`.

## Authentication flow

1. Signup or login returns a signed JWT and a public user object.
2. The client stores the bearer token in sessionStorage and uses it for authenticated API calls.
3. On page refresh, the client validates the token with `GET /api/auth/me`; invalid or expired credentials are removed.
4. Logout clears the client credential and redirects to login.
5. The API verifies JWT signature, issuer, and expiration, loads the current user, then checks the loaded role for admin-only operations.

## API

| Method | Path | Access | Success |
|---|---|---|---|
| `GET` | `/api/health` | Public | `200 {"status":"ok"}` |
| `POST` | `/api/auth/signup` | Public | `201 {"token":"…","user":{…}}` |
| `POST` | `/api/auth/login` | Public | `200 {"token":"…","user":{…}}` |
| `GET` | `/api/auth/me` | Bearer token | `200 {"user":{…}}` |
| `GET` | `/api/admin/test` | Admin bearer token | `200 {"status":"ok","message":"Admin access granted"}` |
| `GET` | `/api/matches` | Public | `200 {"matches":[…]}` |
| `GET` | `/api/matches/:id` | Public | Match details and current innings scorecard |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | All persisted deliveries with a greater sequence |
| `GET` | `/api/matches/:id/balls?limit=<n>&before=<seq>` | Public | Paginated history, ascending within the page |
| `POST` | `/api/matches/:id/simulate` | Admin bearer token | `201 {"ball":{…}}` |
| `POST` | `/api/matches/:id/predictions` | Fan bearer token | `201 {"success":true,"prediction":{…}}` |
| `GET` | `/api/matches/:id/predictions/me?page=1&limit=20` | Bearer token | Paginated predictions for the authenticated user |
| `GET` | `/api/matches/:id/leaderboard?page=1&limit=20` | Bearer token | Paginated match leaderboard |
| `GET` | `/api/matches/:id/chat?limit=50&before=<cursor>` | Bearer token | Chronological page of approved chat messages |
| `POST` | `/api/matches/:id/chat` | Bearer token | Moderated, persisted message (`201`) |

## Realtime match stream (Phase 3)

The Socket.IO server is attached to the existing HTTP server with the explicit Engine.IO path `/ws` (it does not use `/socket.io`). A Socket.IO client connects to `http://localhost:5000` with `path: "/ws"`, query `matchId=demo&since=0`, and `auth: { token: "Bearer <JWT>" }`. The resulting handshake URL is `/ws?matchId=demo&since=0` (Socket.IO's transport parameters are added by the client). Although Engine.IO can use a WebSocket transport, this is **not** a raw WebSocket event protocol: standard native WebSocket clients cannot consume Socket.IO events without implementing the Socket.IO/Engine.IO protocol. Use `socket.io-client` or a compatible Socket.IO client. The `since` value is the last contiguous ball sequence successfully processed by that client; it must be a non-negative safe integer no greater than the match sequence, and a nonzero value must identify a persisted ball.

The server verifies the JWT signature, issuer, and expiration, then loads the user and role from MongoDB. Only current `fan` and `admin` accounts may connect. `matchId` is validated and the match must exist before the socket joins `match:<matchId>`. `CLIENT_ORIGIN` applies to Socket.IO handshakes as well as REST. Engine.IO connections are capped at 1,000 per process and 100 per source address, and inbound packets are limited to 1 KiB. No score-changing client events are accepted; the only supported client event is `recover` with `{ "since": <lastProcessedSeq> }` when the client detects a gap.

Server-to-client events:

- `ball`: `{ "type":"ball", "matchId":"demo", "seq":1, "inningsNumber":1, "overNumber":0, "ballInOver":1, "runs":1, "isLegal":true, "isWicket":false, "commentary":"…", "scorecard":{"runs":1,"wickets":0,"overs":"0.1","runRate":6} }`
- `connection_ready`: `{ "type":"connection_ready", "matchId":"demo", "lastSeq":1 }`, emitted after history and live buffering are synchronized.
- `replay_complete`: `{ "type":"replay_complete", "matchId":"demo", "lastSeq":1 }`, emitted after the initial or requested recovery batch.
- `error`: `{ "type":"error", "code":"INVALID_MATCH", "message":"Match not found" }`. A rejected handshake is surfaced through the Socket.IO `connect_error` event with this structure in `error.data`.

The simulator and admin API share the same simulation service. After its MongoDB transaction commits, the service passes the persisted ball and its committed scorecard snapshot to one publisher. The room publisher deduplicates match sequences within the server process. To recover, the server registers the socket as synchronizing and joins its match room before streaming every persisted ball with `seq > since` through an ascending MongoDB cursor. While replay is in progress, live events advance a per-socket sequence watermark; the server checks that watermark after replay and queries persisted history again if needed. This keeps per-socket synchronization memory bounded while ensuring arrivals during replay are delivered in order without duplicates. There is no replay count limit. Older Phase 2 balls without a stored scorecard snapshot have their replay scorecard reconstructed from persisted balls in that innings.

The React dashboard includes an accessible connection status and a bounded recent-ball feed. Its socket service persists each successfully processed sequence in `sessionStorage`, ignores duplicate balls, and requests recovery rather than skipping a sequence gap. A temporary WebSocket outage does not block the rest of the dashboard.

### Scaling and performance

With Redis configured, room broadcasts use the Redis Socket.IO adapter and simulator ownership is protected by Redis leases plus MongoDB fencing. Without Redis, the server uses the documented single-instance local mode; explicit `REDIS_FALLBACK_POLICY=local` does not provide cross-instance limits or simulator ownership.

Run `npm --prefix server test -- tests/socket.test.js` to execute controlled Socket.IO tests, including 50 simultaneous local clients and a measured single-ball delivery latency. This verifies the test process and its mocked persistence only; it is not a production or multi-instance one-second latency guarantee. Production load testing should run against the intended network and MongoDB deployment and measure p50/p95/p99 delivery latency and memory under sustained traffic.

Signup accepts `{ "name": "Test User", "email": "test@example.com", "password": "Password123" }`. Login accepts `{ "email": "test@example.com", "password": "Password123" }`. Passwords must be at least 8 characters and no more than 72 UTF-8 bytes (bcrypt's input limit). Signup does not accept or honor a role field. Login failure does not disclose whether the email exists.

## Phase 8 deployment readiness

### Redis scaling

Set `REDIS_URL` or `REDIS_HOST` to enable distributed Socket.IO fanout and shared Redis rate limiting. The server uses the official `@socket.io/redis-adapter` with separate publisher/subscriber clients. It preserves the `/ws` path and `match:<matchId>` room names.

```dotenv
REDIS_URL=redis://default:password@redis.example.com:6379
REDIS_REQUIRED=true
REDIS_FALLBACK_POLICY=fail_closed
```

`REDIS_REQUIRED=true` rejects startup unless both Redis clients connect, and prevents local fallback after a disconnect. `REDIS_FALLBACK_POLICY=fail_closed` also requires Redis to be configured and available before startup, even when `REDIS_REQUIRED=false`; it never grants process-local simulator ownership. Set `REDIS_FALLBACK_POLICY=local` explicitly for a single-instance deployment without Redis or for intentional process-local fallback. Local mode does not provide cross-instance Socket.IO fanout or shared rate limiting, and readiness reports `distributedProtections: "unavailable"`. If both `REDIS_REQUIRED=true` and `local` are selected, the required-Redis setting takes precedence and unavailable Redis is not bypassed.

Redis-backed chat and Ask the Match limits use atomic sorted-set Lua operations and expire keys after the configured window. Chat remains five messages per rolling ten-second window. Simulator ownership uses a Redis `SET NX PX` lock with an owner UUID; renewal and release remain owner-checked with Lua.

The configured simulator lease is 120 seconds and is renewed every 30 seconds. Redis coordinates the temporary owner lock only; MongoDB is authoritative for fencing generations. A unique `SimulatorFence` document per match is incremented atomically with `{w: "majority", j: true}` and stores the generation with the owner token. Every delivery transaction conditionally updates that exact generation/owner record and the match, sequence, ball, and innings in the same transaction. A successor allocation conflicts with an in-flight delivery transaction on the counter document; the transaction either serializes first or aborts/retries and then rejects the stale generation. Transaction retries retain the original owner token/generation. Allocated generations are consumed even if the process crashes before delivery; the next owner receives a larger generation. A Redis restart, lost lock key, or Redis failover to older data cannot roll back the MongoDB allocator. The lease is renewed before and during processing; a failed renewal stops further work.

Use a transaction-capable MongoDB replica set. Do not delete `SimulatorFence` documents, lower their generations, or restore only part of the fencing data. The allocator seeds a newly created counter from the Match document’s last accepted generation, but that migration floor cannot recover Redis generations issued but never persisted by the earlier Phase 8.1 implementation. For the Phase 8.2 rollout, stop all Phase 8.1 application instances and wait at least the 120-second simulator lease TTL before starting the new version. For MongoDB disaster recovery, restore the newest consistent Match and `SimulatorFence` data; verify the maximum generation before resuming simulation and never manually lower/reset it.

Redis persistence (`appendonly yes` or managed-service equivalent), a non-evicting policy for non-expiring keys, TLS, and a failover policy that minimizes lock/rate-limit state loss remain recommended for Redis-backed features. They are not the source of fencing monotonicity. If a MongoDB majority-acknowledged counter write cannot be confirmed, the Redis owner lock is released and no delivery proceeds; an ambiguously acknowledged allocation may consume a generation, which is safe. In `fail_closed`, Redis must be connected before startup and both clients must be ready before ownership is granted or restored after reconnection.

Sticky sessions are recommended for Socket.IO only when using polling plus in-memory fallback or a transport without adapter support. With the Redis adapter and WebSocket/polling configured normally, a load balancer should enable session affinity only if its platform requires it for Engine.IO upgrades. Cross-instance replay always remains database-backed.

### MongoDB readiness

Use a transaction-capable MongoDB replica set. Configure timeout and pool settings without embedding credentials:

```dotenv
MONGO_SERVER_SELECTION_TIMEOUT_MS=10000
MONGO_SOCKET_TIMEOUT_MS=45000
MONGO_MAX_POOL_SIZE=20
MONGO_MIN_POOL_SIZE=0
```

`GET /api/health` remains the basic `{ "status": "ok" }` liveness contract. `GET /api/ready` reports MongoDB and Redis dependency readiness and HTTP 503 until required dependencies are ready. MongoDB is always required. Redis must actually be connected when `REDIS_REQUIRED=true` or `REDIS_FALLBACK_POLICY=fail_closed`, including when Redis is unconfigured. Non-required Redis under explicit `REDIS_FALLBACK_POLICY=local` permits readiness with `redis: "local_fallback"` while reporting `distributedProtections: "unavailable"`. For single-instance local development without Redis, set `REDIS_FALLBACK_POLICY=local`; readiness never reports distributed protections available in that mode.

### AI provider

Set `GEMINI_API_KEY` and `GEMINI_MODEL` from the deployment secret manager. Set `GEMINI_TIMEOUT_MS` to an integer from 100 through 60000 milliseconds (default 8000). Mock Gemini tests run in the normal suite; live provider calls require configured credentials and are not claimed by the repository test suite.

### Deployment

`render.yaml` defines one Render Node web service that builds the client and serves it from the Express application alongside the API and Socket.IO endpoint. Its reproducible build command installs backend production dependencies, installs the client dependencies, and builds `client/dist`; the start command remains `cd server && node server.js`. Express serves the built frontend and falls back to its `index.html` for browser routes, while unknown `/api/*` routes remain JSON 404 responses.

Set the existing `CLIENT_ORIGIN` environment variable to the deployed site origin (for example, `https://aiccjob.onrender.com`) so the API and Socket.IO origin checks accept browser requests. In production the frontend uses its own origin for HTTP API and Socket.IO traffic; local development continues to use `VITE_API_URL`, `VITE_SOCKET_URL`, or the localhost defaults. Keep all deployment variables in the platform environment settings, use only the repository-root `.env` for local configuration, and never put MongoDB, Redis, JWT, admin, or Gemini secrets in `VITE_*` variables.

Recommended topology:

1. MongoDB Atlas or another managed replica set.
2. Managed Redis with TLS, private networking where available, and separate publisher/subscriber support.
3. The unified Render web service for the React application, HTTP API, and Socket.IO.
4. Redis and MongoDB monitoring, process metrics, log collection, and alerting.

The repository does not include production credentials or run external deployment automatically.

### Load testing

Run the Node load probe against an isolated environment. It defaults to localhost and refuses remote targets unless `LOADTEST_ALLOW_REMOTE=true` is explicitly set:

```bash
LOADTEST_BASE_URL=http://127.0.0.1:5000 \
LOADTEST_CONCURRENT_USERS=10 \
LOADTEST_ITERATIONS=100 \
npm run test:load
```

Optional Node test switches are `LOADTEST_SOCKET=true`, `LOADTEST_RECONNECT=true`, `LOADTEST_TRIGGER_SIMULATION=true` (requires `LOADTEST_ADMIN_BEARER_TOKEN`), `LOADTEST_CHAT_RATE_LIMIT=true`, and `LOADTEST_ASK_RATE_LIMIT=true`. Set `LOADTEST_BEARER_TOKEN`, `LOADTEST_MATCH_ID`, `LOADTEST_CONCURRENT_USERS`, and `LOADTEST_DURATION_SECONDS` as needed. Socket delivery/replay metrics use the real Socket.IO client; `loadtest/k6-load.js` covers configurable REST concurrency/duration and optional chat/Ask rate-limit requests. These scripts are opt-in probes, not production capacity guarantees. No 100,000-user capacity claim is made.

### Phase 8.1 verification

Run the complete regression suites and frontend build with:

```powershell
npm --prefix server test
npm --prefix client test
npm --prefix client run build
```

The MongoDB replica-set and application Socket.IO Jest integration tests are gated by `RUN_MONGO_INTEGRATION=true`. For a live Redis + MongoDB replica-set + two independent application Socket.IO process integration run on Windows, place the MongoDB data and binary caches on a volume with at least 500 MB free, then run:

```powershell
New-Item -ItemType Directory -Force D:\MongoTestData, D:\MongoBinaryCache | Out-Null
$env:MONGO_TEST_DATA_DIR = 'D:\MongoTestData'
$env:MONGOMS_DOWNLOAD_DIR = 'D:\MongoBinaryCache'
$env:RUN_MONGO_INTEGRATION = 'true'
npm --prefix server test -- --runInBand tests/mongoReplicaSet.test.js tests/applicationSocketIntegration.test.js
node server\tests\liveIntegration.js
Remove-Item Env:\MONGO_TEST_DATA_DIR, Env:\MONGOMS_DOWNLOAD_DIR, Env:\RUN_MONGO_INTEGRATION
```

The live harness requires `redis-server` on `PATH`; MongoDB binaries are downloaded by MongoMemoryServer on first use. It uses temporary MongoDB/Redis services and controlled test accounts/JWTs, verifies durable MongoDB generation allocation across a process crash and Redis restart with lost state, stale-transaction rejection, concurrent allocation and deliveries, sequence continuity, actual application socket authentication/rooms, cross-instance ball/chat delivery, and match isolation. It does not call Gemini or any production endpoint.

Error responses use `{"error":{"message":"…"}}`. Invalid input is HTTP 400, invalid/missing authentication HTTP 401, insufficient permission HTTP 403, duplicate email HTTP 409, and unexpected errors HTTP 500.

## Match engine (Phase 2)

### Persisted data

- **Match** stores the stable `demo` ID, T20 setup, teams, current innings/cycle, and the last committed match-wide sequence (`lastSeq`).
- **Innings** stores the score aggregates, legal and total delivery counts, extras breakdown, run rate, current batters/bowler, and team orders. A unique `{matchId, cycleNumber, inningsNumber}` index prevents duplicate innings.
- **Ball** stores delivery outcome, commentary, innings/cycle references, and a positive sequence. A unique `{matchId, seq}` index prevents duplicate sequence records; additional compound indexes support history queries.

The demo fixture uses fictional Harbor Hawks and Summit Strikers. It is created once if missing. Startup preserves existing match counters, innings, and ball history.

### Scoring

Total runs are batsman runs plus extras. Wides and no-balls add extras but do not count as legal balls; byes and leg-byes count as legal balls and extras. A no-ball can also include byes or leg-byes, with each extra category stored separately. Strike rotation uses completed runs, not penalty runs, and the end-of-over change occurs after each six legal balls. A wicket replaces the dismissed batter at their end; run-outs may dismiss either active batter. Innings close at 10 wickets or 20 overs. Overs are formatted from integer legal balls (`39` → `6.3`), and run rate is calculated from legal balls only, rounded to two decimals.

### Simulator lifecycle and sequencing

Once MongoDB is connected, startup ensures the demo match and current innings exist, then starts one sequential loop if `SIMULATION_ENABLED=true`. Outcomes are randomized from the centralized distribution in `server/src/utils/cricketSimulator.js`: the listed ball outcome weights sum to 100, with a separate 5% wicket chance and weighted wicket types. No repeating score pattern is used. Each attempt is persisted before the next attempt begins; database errors are logged and retried with backoff without terminating the API.

Delivery sequence allocation increments `Match.lastSeq` atomically inside a MongoDB transaction. The transaction writes the ball, scorecard, match sequence, and innings transition together, so failed writes cannot leave a partial score or consume a persisted sequence. The unique sequence index is a second guard. Transactions require a replica set. In-process per-match locks serialize automatic and manual deliveries; they do **not** coordinate multiple backend instances. For horizontal scaling, add a distributed lock/lease before running more than one simulator instance.

When innings one completes, innings two is created in the same transaction. When innings two completes, the demo begins a new cycle with innings one and the same match ID; prior innings and balls remain available, and sequence numbers continue increasing. Match status remains `live` for the always-running demo.

### Match APIs

- `GET /api/matches` lists available matches.
- `GET /api/matches/demo` returns match/team information and current innings `scorecard` (`runs`, `wickets`, cricket-notation `overs`, `legalBalls`, `totalBalls`, `runRate`, and extras breakdown).
- `GET /api/matches/demo/balls?since=5` replays **every** persisted ball with `seq > 5`, in ascending order. `since` cannot be combined with `limit` or `before`.
- Without `since`, ball history defaults to the latest 50 records. `limit` may be 1–250; `before=<seq>` fetches the preceding page. Page responses include `pagination.hasMore` and `pagination.nextBefore`.
- `POST /api/matches/demo/simulate` requires an admin bearer token, accepts no score input, and returns the persisted ball. Fan accounts receive HTTP 403.

Example `GET /api/matches/demo` response:

```json
{
  "matchId": "demo",
  "title": "Krikbuzz Live Demo Match",
  "format": "T20",
  "status": "live",
  "currentInnings": 1,
  "cycleNumber": 1,
  "teams": {
    "teamA": { "name": "Harbor Hawks", "shortName": "HAW" },
    "teamB": { "name": "Summit Strikers", "shortName": "STR" }
  },
  "battingTeam": "HAW",
  "bowlingTeam": "STR",
  "scorecard": {
    "runs": 42,
    "wickets": 2,
    "overs": "6.3",
    "legalBalls": 39,
    "totalBalls": 41,
    "runRate": 6.46,
    "extras": 3,
    "wides": 1,
    "noBalls": 1,
    "byes": 1,
    "legByes": 0,
    "penaltyRuns": 0
  }
}
```

Example replay response (`GET /api/matches/demo/balls?since=5`):

```json
{
  "balls": [
    {
      "seq": 6,
      "inningsNumber": 1,
      "cycleNumber": 1,
      "overNumber": 0,
      "ballInOver": 5,
      "batter": "Aarav Mehta",
      "bowler": "Ayaan Khanna",
      "runs": 1,
      "batsmanRuns": 1,
      "extras": 0,
      "extraType": "none",
      "isLegal": true,
      "isWicket": false,
      "wicketType": null,
      "dismissedPlayer": null,
      "commentary": "Aarav Mehta takes 1 run."
    }
  ]
}
```

The frontend displays the demo match's live scorecard, recent delivery stream, prediction window, and leaderboard. It does not expose simulation controls to fans. Chat, Redis Pub/Sub, and other later-phase features are not included.

## Predictions and leaderboard (Phase 4)

### Data and scoring

`Prediction` stores `matchId`, `cycleNumber`, `inningsNumber`, zero-based `overNumber`, `userId`, `bucket`, `status`, `actualRuns`, and `pointsAwarded`, with timestamps. Its unique compound index on match, cycle, innings, over, and user prevents a fan from entering twice for the same over. The cycle is part of the identity because the Phase 2 demo reuses innings and over numbers in later match cycles. Additional indexes support match/innings, match/over, user/match, and status queries. Passwords, email addresses, and client-supplied scores are never part of prediction responses.

The buckets classify total over runs as `0-5` (0–5), `6-10` (6–10), or `11+` (11 or more). A correct bucket earns 10 points, an adjacent bucket earns 3, and a non-adjacent bucket earns 0. The scored actual is the sum of persisted delivery `runs` for that cycle/innings/over, including batsman runs and delivery extras (wides, no-balls, byes, and leg-byes). Delivery-attributed penalty runs are already included in that ball's `runs` value and are counted once; penalty runs not attributed to a delivery are not assigned to an over.

### Locking, completion, and transactions

Only a fan can submit, and the server validates the match, active innings, bucket, next over, and persisted delivery state. The first delivery belonging to an over locks its open predictions, including a wide or no-ball; legal-ball count, not the number of stored delivery documents, determines which over is next. Six legal deliveries complete an over. If the innings ends earlier, the final partial over is scored at innings completion.

Submission and delivery persistence use MongoDB transactions. A prediction submission increments `Match.predictionRevision` in its transaction; the simulator also writes the same Match document while allocating a ball sequence. This shared write creates a MongoDB write conflict for a submission racing the first delivery: the transaction is retried against current state, where the persisted delivery closes the prediction window. The unique prediction index independently guards duplicate entries. Locking, ball/innings/match state, and scoring updates commit together. Scoring only changes `open`/`locked` records to `scored`, with a conditional status filter, so retries cannot award the same prediction twice.

All prediction socket events are published after the delivery transaction commits. For an over-starting delivery the server publishes the ball and then `prediction_locked`; on completion it publishes `prediction_scored` followed by `leaderboard_updated`. Automatic simulation and admin-triggered simulation use the same ball service and transaction path. This implementation has no durable event outbox: a process crash or socket publication failure after commit can lose a notification, although committed prediction/score data remains available from the APIs. The client refreshes from those APIs on matching match-room events and after each socket replay/reconnect completes.

These transaction guarantees require a transaction-capable MongoDB replica set. The automated tests use mocked persistence; they do not verify transaction retries, rollback, or write-conflict behavior against a live replica set.

### REST contracts

Submit one prediction before the target over starts:

```http
POST /api/matches/demo/predictions
Authorization: Bearer <JWT>
Content-Type: application/json

{"innings":1,"over":5,"bucket":"6-10"}
```

`innings` is one-based and `over` is zero-based, matching the cricket engine. The body accepts only `innings`, `over`, and `bucket`; client-supplied `actualRuns` or `pointsAwarded` are rejected. Successful submissions return HTTP 201. A duplicate or locked over returns HTTP 409. Invalid input returns HTTP 400; unauthenticated and non-fan requests return HTTP 401 and 403 respectively.

`GET /api/matches/:id/predictions/me` returns the caller's predictions newest-first with `cycleNumber`, innings, over, bucket, status, actual runs, points, and submission time. `GET /api/matches/:id/leaderboard` aggregates all cycles for that match, sorts by points descending, then correct predictions descending, total predictions descending, name, and user ID for deterministic ties. Both accept `page` (default 1) and `limit` (default 20, max 100). The leaderboard includes rank, user ID, display name, points, correct predictions, and total predictions; it does not expose email or password fields.

### Socket.IO events

These events use the existing authenticated Socket.IO `/ws` server and `match:<matchId>` room:

```json
{"type":"prediction_locked","matchId":"demo","inningsNumber":1,"overNumber":5}
{"type":"prediction_scored","matchId":"demo","inningsNumber":1,"overNumber":5,"actualRuns":8}
{"type":"leaderboard_updated","matchId":"demo"}
```

The React dashboard re-fetches prediction state and leaderboard data on these events; it does not use fake prediction or leaderboard records. The prediction panel hides choices after the first delivery and shows the user's submitted result and points after scoring.

## Fan chat and AI moderation (Phase 5)

Chat history and message submission both require a valid bearer token and an existing match. A chat message is associated with the authenticated account; request bodies accept only `text`. Message text must contain 1–500 non-whitespace characters. Public responses contain a sender display name, never email, role, or authentication data.

### Chat API

Submit a message:

```http
POST /api/matches/demo/chat
Authorization: Bearer <JWT>
Content-Type: application/json

{"text":"Great shot!"}
```

Success is HTTP 201:

```json
{
  "success": true,
  "message": {
    "messageId": "MESSAGE_ID",
    "matchId": "demo",
    "senderName": "A Fan",
    "text": "Great shot!",
    "moderationStatus": "approved",
    "createdAt": "2026-01-01T00:00:00.000Z"
  }
}
```

Load history with `GET /api/matches/:id/chat`. The default page size is 50; `limit` accepts 1–100. Messages are returned chronologically. When `pagination.hasMore` is true, pass the opaque `pagination.nextCursor` as `before` to fetch the preceding page:

```json
{
  "matchId": "demo",
  "messages": [
    {
      "messageId": "MESSAGE_ID",
      "matchId": "demo",
      "senderName": "A Fan",
      "text": "Great shot!",
      "moderationStatus": "approved",
      "createdAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "pagination": {
    "limit": 50,
    "hasMore": false,
    "nextCursor": null
  }
}
```

Both endpoints return the standard `{"error":{"message":"…"}}` shape on failure. Invalid input is HTTP 400, missing/invalid authentication is 401, an unknown match is 404, a moderation rejection is 422, the rate limit is 429, and unavailable or invalid moderation-provider results return 503. Rejected messages are not stored or broadcast.

### Moderation configuration and flow

Krikbuzz Live uses the Gemini API for message classification. Set `GEMINI_API_KEY` to a secret API key and `GEMINI_MODEL` to a supported model identifier in the root `.env`; both values are read from the environment and neither is required to start the API. Chat submissions fail closed with HTTP 503 until moderation is configured and available. Do not commit the key.

The backend sends only the message text for classification, marked as untrusted content with a system instruction requiring a structured decision. Responses are validated against the allowed categories. This reduces prompt-injection risk but cannot guarantee that a model will always classify adversarial content correctly. The server still requires a valid structured provider decision and never trusts a client-supplied moderation result. A valid policy violation returns HTTP 422; provider timeouts, provider errors, malformed output, or invalid decisions return HTTP 503. In all rejection/failure cases, the message is neither persisted nor broadcast. Moderation is performed before the MongoDB insert; the saved message is published only after persistence succeeds.

### Rate limiting and live events

Each authenticated user may submit at most 5 chat requests in any rolling 10-second window across all matches. The backend keys the limiter by the loaded authenticated user ID, not request data; requests that pass input and match validation consume an attempt even when moderation rejects them or is unavailable. This is intentional: applying the limit before the provider call caps moderation traffic and prevents repeated rejected submissions from evading the quota. `429` responses include `Retry-After`. The limiter is an atomic-in-process rolling window with periodic expiry cleanup; it is **single-instance only**, and limits are not shared across multiple API processes. Redis is not used in this phase.

Approved saved messages are emitted through the existing authenticated Socket.IO server in the `match:<matchId>` room. The server-to-client event is `chat_message`:

```json
{
  "messageId": "MESSAGE_ID",
  "matchId": "demo",
  "senderName": "A Fan",
  "text": "Great shot!",
  "createdAt": "2026-01-01T00:00:00.000Z"
}
```

Clients cannot publish chat through Socket.IO; message writes must use the moderated REST endpoint. Room delivery is isolated by match. As with the existing ball stream, Socket.IO room broadcasts are process-local: without a shared Socket.IO adapter, multi-instance deployments will not deliver chat events between instances. No Redis/shared adapter is configured.

## AI commentary and Ask the Match (Phase 6)

### Commentary generation

The simulator commits the ball, innings, match, and related scoring changes first. It then publishes the existing `ball` event and schedules commentary generation asynchronously; no Gemini call is awaited by scoring or ball delivery. The worker reloads the persisted ball, its innings, and match, and sends only that persisted context to Gemini. A unique `ballId` index is initialized before simulation starts and prevents duplicate commentary records. A process-local queue permits at most two simultaneous Gemini calls and 64 queued deliveries; work beyond that bound is logged and dropped without affecting scoring. Accepted jobs are drained during graceful shutdown. Each ball gets one generation attempt, recorded as `pending`, `generated`, or `failed`; provider failure does not change the ball or its score. Failed records are not automatically retried.

Generated prose is stored in the `Commentary` collection and is **not authoritative match data**. Persisted `Match`, `Innings`, and `Ball` records remain the only score/statistics source of truth. Generated text is checked against the persisted delivery for unsupported numeric, player-name, and event claims. The service emits `commentary_update` only after generated commentary is saved; it emits `commentary_status` for pending/failed UI state, without including provider errors or credentials.

### Commentary history API

`GET /api/matches/:id/commentary?limit=50&before=<seq>` requires a Bearer token. `limit` accepts 1–100 (default 50). Results contain only records for the requested match, in chronological sequence order. `before` is an exclusive ball sequence cursor; use `pagination.nextBefore` when `hasMore` is true.

```json
{
  "matchId": "demo",
  "commentary": [
    {
      "matchId": "demo",
      "ballId": "BALL_OBJECT_ID",
      "seq": 123,
      "status": "generated",
      "text": "A firm drive finds the gap.",
      "createdAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "pagination": {
    "limit": 50,
    "hasMore": false,
    "nextBefore": null
  }
}
```

Pending and failed history items include `status` and omit `text`. Invalid input returns 400, missing authentication 401, and an unknown match 404.

### Commentary Socket.IO events

The existing authenticated Socket.IO server sends events only to `match:<matchId>`. Ball payloads and sequence numbers are unchanged. Commentary has its own event and uses the ball's sequence solely to associate text with its delivery:

```json
{
  "type": "commentary",
  "matchId": "demo",
  "ballId": "BALL_OBJECT_ID",
  "seq": 123,
  "text": "A firm drive finds the gap.",
  "createdAt": "2026-01-01T00:00:00.000Z"
}
```

This is emitted as `commentary_update` after persistence. `commentary_status` carries only `matchId`, `ballId`, `seq`, `status` (`pending` or `failed`), and `createdAt`. No client-originated commentary event is accepted. As with other room events, delivery is process-local and requires a shared Socket.IO adapter for multi-instance broadcast; this phase does not add Redis.

### Ask the Match API and grounding

`POST /api/matches/:id/ask` requires authentication and accepts only a `question` string from 1–500 characters:

```json
{ "question": "How many runs has the batting team scored?" }
```

```json
{
  "answer": "The current score is 125/3 in 14.5 overs.",
  "source": "match_data"
}
```

Questions about score, wickets, legal/total balls, overs, batting players/team, batter/bowler figures, extras, the last over, and a supported second-innings target are answered directly from match-scoped persisted MongoDB records. Unsupported statistical questions return an explicit data limitation without calling Gemini. Other interpretive questions send Gemini only the requested match's sanitized match/innings, persisted player figures, and recent deliveries; no account details or data from other matches are included. Requests explicitly asking about another match receive a scope limitation. The API includes `source` (`match_data`, `ai`, or `unavailable`) alongside `answer`; the UI labels AI-generated interpretations as non-authoritative. AI output must follow a strict qualitative-only format; numeric, statistical, player-name, or team-name claims fail closed. Provider errors, timeouts, and invalid output return HTTP 503, without exposing provider diagnostics. These checks reduce unsupported answers but cannot guarantee that a generative model will never produce an incorrect qualitative interpretation; deterministic scorecard facts remain server-computed.

Ask the Match is limited to 5 requests per authenticated user per rolling 10 seconds across matches. Concurrent requests pass through the same synchronous per-process counter. The limiter is in-memory and single-instance only; multiple server instances do not share counts. Invalid input is 400, missing authentication 401, unknown match 404, rate limit 429 with `Retry-After`, and unavailable AI service 503. Deterministic questions do not require Gemini to be configured.

### AI configuration and failure behavior

Both features reuse `GEMINI_API_KEY` and `GEMINI_MODEL` in the root `.env`; there is no second provider configuration. Provider requests have an 8-second timeout, strict structured-output validation, and no API key or internal prompt is returned to clients. Commentary provider failure records a `failed` state and does not broadcast commentary; Ask provider failure leaves the live match and scoreboard unaffected. Automated tests mock Gemini and MongoDB. Commentary uniqueness indexes and transaction integration should be verified against the deployment MongoDB before production; no live database is configured in this phase.

## Tests and production build

```bash
npm test          # Client Socket.IO tests plus backend Jest + Supertest tests
npm run build     # Vite production build
```

The app/build supports Node.js 20.19+, while the frontend Vitest runner requires Node.js 22.12+. Tests mock MongoDB persistence and do not connect to or clean a development/production database. They cover Phase 1 auth, match initialization/recovery, scoring and legality, overs/run rate, wickets, simulator outcomes, ordered/replay history, concurrent sequence allocation, loop idempotence, prediction validation and duplicate/racing submissions, wide/no-ball locking, bucket boundaries, extras and partial-innings scoring, idempotent scoring, leaderboard privacy/pagination/ties, post-commit event behavior, Socket.IO authentication and room isolation, replay/live synchronization, recovery, duplicate suppression, frontend prediction-event forwarding, chat API validation, moderation fail-closed behavior, in-process rate limiting, history pagination, chat room isolation, chat UI/API errors, and a controlled 50-client local delivery measurement. Backend/frontend automated tests use mocks for MongoDB and the Gemini provider; live MongoDB index and persistence behavior, transactions, and production Socket.IO multi-instance delivery still require verification against their target deployments.
