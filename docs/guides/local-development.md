# Local Development Environment Guide

This guide walks through setting up Verixa on a clean machine — from installing dependencies and starting backing services with Docker Compose to running migrations, seeding data, booting the API, and running the test suite.

**Why Docker Compose instead of local Postgres/Redis installs?** Relying on ad-hoc system packages introduces version drift (different PostgreSQL RLS behavior, missing extensions, or incompatible Redis versions). `docker-compose.yml` pins `postgres:16-alpine` and `redis:7-alpine` so every contributor's local environment matches CI.

---

## 1. Prerequisites

- **Node.js `>= 22.13`** (check with `node -v`)
- **pnpm `11.17.0`** (enable Corepack with `corepack enable` or install via `npm i -g pnpm@11.17.0`)
- **Docker** and **Docker Compose v2** (`docker compose version`)

---

## 2. Clone and Install Dependencies

```bash
git clone https://github.com/<your-username>/verixa.git
cd verixa
pnpm install
```

`pnpm install` runs the `prepare` lifecycle script, which configures Husky git hooks and generates the Prisma client (`pnpm db:generate`).

If you have not built internal workspace packages yet, compile them once so cross-package imports resolve:

```bash
pnpm build
```

---

## 3. Configure Environment Variables

Copy the template and generate a local signing secret:

```bash
cp .env.example .env
```

Open `.env` and replace `SESSION_ACCESS_TOKEN_SECRET` with a random 32+ character key:

```bash
openssl rand -base64 48
```

The default connection strings in `.env.example` already match the services in `docker-compose.yml`:

- `DATABASE_URL=postgres://verixa:verixa@localhost:5432/verixa`
- `REDIS_URL=redis://localhost:6379`
- `PORT=3000`

> **Why validate env vars at startup?** `@verixa/config` parses `.env` with Zod at boot so a missing or malformed secret fails immediately with a clear message instead of causing a mysterious runtime error on the first login request.

---

## 4. Start Backing Services, Migrate, and Seed

Start PostgreSQL and Redis in the background:

```bash
docker compose up -d postgres redis
```

Wait for PostgreSQL to accept connections, apply migrations, and seed sample development data:

```bash
pnpm db:wait
pnpm db:migrate
pnpm --filter @verixa/database run db:seed
```

- `pnpm db:migrate` runs `prisma migrate dev` for local development.
- `pnpm db:migrate:deploy` applies committed migrations without prompting (matching production/CI).

---

## 5. Run the API Locally

Start the Fastify API in watch mode:

```bash
pnpm dev
```

Verify the server is healthy:

```bash
curl -s http://localhost:3000/health
```

---

## 6. Running the Test Suite

Verixa separates fast unit tests from Docker-backed integration tests so you can iterate quickly without waiting on containers for every edit:

- **Full workspace unit & package tests:**
  ```bash
  pnpm test
  ```
- **Single package (fastest feedback loop):**
  ```bash
  pnpm --filter @verixa/identity test
  pnpm --filter @verixa/notifications test
  ```
- **Database / Redis integration & Testcontainers suites:**
  Ensure Docker is running (Testcontainers spawns isolated ephemeral containers for migration, RLS, and Redis Lua tests):
  ```bash
  pnpm --filter @verixa/api test
  pnpm exec vitest run --project integration
  ```
- **Pre-push quality gates:**
  ```bash
  pnpm lint && pnpm typecheck && pnpm test && pnpm format:check
  ```

---

## 7. Troubleshooting

### Docker daemon is not running

**Symptom:** `Cannot connect to the Docker daemon` when running `docker compose up -d` or Testcontainers tests.

**Fix:** Start Docker Desktop or the system service (`sudo systemctl start docker`), confirm `docker info` succeeds, and retry. If you only need unit tests that use in-memory adapters, run `pnpm --filter @verixa/<pkg> test`.

### Port conflicts (`5432`, `6379`, or `3000` already in use)

**Symptom:** `Bind for 0.0.0.0:5432 failed: port is already allocated` or `EADDRINUSE`.

**Fix:** Stop any local PostgreSQL/Redis service (`sudo systemctl stop postgresql redis-server`) or change the published host port in a local override and update `DATABASE_URL` / `REDIS_URL` / `PORT` in `.env` to match.

### Missing or invalid environment variables

**Symptom:** API fails immediately on startup with a Zod validation error (e.g., `SESSION_ACCESS_TOKEN_SECRET` too short or `DATABASE_URL` missing).

**Fix:** Confirm `.env` exists at the repository root (copied from `.env.example`), `SESSION_ACCESS_TOKEN_SECRET` is at least 32 characters, and `DATABASE_URL` matches `docker-compose.yml`.

### Stale Prisma client after schema changes

**Symptom:** TypeScript reports missing model delegates (e.g., `prisma.notificationPreference` does not exist) after pulling changes or editing `packages/database/prisma/schema.prisma`.

**Fix:** Regenerate the client and rebuild `@verixa/database`:

```bash
pnpm db:generate
pnpm --filter @verixa/database build
```
