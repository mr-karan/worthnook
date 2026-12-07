# Worthnook server

Hono + Drizzle + SQLite (`bun:sqlite`) API server and static web host for Worthnook.

## Running locally

```bash
cd server
bun install
bun run db:migrate
bun run dev
```

Or run the API and Vite web app together from the repository root with `just dev`.

## Configuration

Copy `.env.example` to `.env`. Key variables:

- `WORTHNOOK_DATA_DIR` / `WORTHNOOK_DB_PATH`: SQLite ledger and backup directory.
- `WORTHNOOK_DEFAULT_CURRENCY`: 3-letter ISO currency code locked at first boot (default `INR`).
- `WORTHNOOK_TIMEZONE`: initial IANA timezone seeded on first boot (editable later in Settings).
- `WORTHNOOK_REQUIRE_AUTH`: defaults to `true` on non-loopback hosts.
- `WORTHNOOK_MODEL_API_KEY`: enables `/api/v1/ai/parse` and `/api/v1/ai/ask` (optional `WORTHNOOK_MODEL_BASE_URL`, `WORTHNOOK_MODEL_ID`, `WORTHNOOK_PARSE_MODEL`, `WORTHNOOK_ASK_MODEL`).

## Authentication

Single-user owner login. Open `/app/` (or `POST /api/v1/auth/setup`) on an empty database to claim the instance.

- Web browsers authenticate with an `HttpOnly` session cookie (`worthnook_session`), protected by same-origin checks on state-changing requests.
- Native clients (iOS) authenticate with `Authorization: Bearer <token>` returned by `/api/v1/auth/login` or `/api/v1/auth/setup`.
- Password recovery on the host: `bun run user:passwd` (or `docker exec -i worthnook bun run user:passwd`).

## Main API routes

- `GET /api/v1/health`
- `GET/POST /api/v1/auth/*` (`status`, `setup`, `login`, `logout`, `password`, `me`)
- `GET /api/v1/bootstrap?month=YYYY-MM`
- `GET/PATCH /api/v1/settings`
- `CRUD /api/v1/accounts`, `/api/v1/category-groups`, `/api/v1/categories`
- `CRUD /api/v1/transactions`, `GET /api/v1/transactions/search`, `POST /api/v1/transactions/transfer`
- `GET /api/v1/budget/plan`, `PUT /api/v1/budget/assign`, `POST /api/v1/budget/move`, `POST /api/v1/budget/auto-assign`, `PUT/DELETE /api/v1/budget/targets/:categoryId`
- `CRUD /api/v1/bills`, `GET /api/v1/bills/summary`, `POST /api/v1/bills/:id/mark-paid`
- `GET /api/v1/overview`, `/api/v1/reports/*`, `/api/v1/month`, `/api/v1/payees`
- `POST /api/v1/ai/parse`, `POST /api/v1/ai/ask`
