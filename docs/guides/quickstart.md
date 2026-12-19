# Quickstart

Run the API and one real auth flow in about five minutes. These are the same
commands the README shows and `scripts/quickstart-smoke.sh` executes in CI
from a fresh checkout on every pull request — the script checks the README
still documents each step, so if this page and the script ever disagree, the
build fails before a newcomer does. That is deliberate: a quickstart nobody
runs is a quickstart that is wrong.

## Prerequisites

- [Node.js](https://nodejs.org/) 22.13 or newer
- [pnpm](https://pnpm.io/) 11 (`corepack enable` picks the pinned version)
- Docker with Compose, for Postgres

## Start the API

```bash
git clone https://github.com/Kyvera-Labs/verixa.git
cd verixa
pnpm install
docker compose up -d postgres
pnpm db:wait
export DATABASE_URL="postgres://verixa:verixa@localhost:5432/verixa"
pnpm db:migrate:deploy
export SESSION_ACCESS_TOKEN_SECRET="$(openssl rand -hex 32)"
pnpm dev
```

Why each step exists:

- `pnpm install` also generates the Prisma client; skipping it surfaces later
  as a missing `@prisma/client`, which reads like a code bug and is not.
- Nothing reads a `.env` file, so the two variables are exported explicitly.
  The Prisma CLI needs `DATABASE_URL` (the API defaults to the same local
  URL); the API refuses to start without a session signing secret of at
  least 32 characters, and that secret has no default on purpose — a default
  signing secret in a public repo would be a vulnerability shipped as a
  convenience. Generate your own; never reuse the example shape in
  production.
- `pnpm db:wait` waits for Postgres to accept connections, because
  `docker compose up -d` returning does not mean the database is ready.
- `pnpm dev` builds the packages the API depends on, then starts it on
  port 3000.

## Register and log in

In a second terminal:

```bash
curl -i -X POST http://localhost:3000/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","displayName":"Ada","password":"correct horse battery staple"}'

curl -i -X POST http://localhost:3000/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct horse battery staple"}'
```

Registration answers `201 Created` and login `200 OK`, each with the user —
never the password or its hash. Passwords need at least 12 characters. Run
the registration again and it answers `409 Conflict`: the email is taken.
Login does not issue a session token yet; the sessions package exists but is
not wired into the API, and the roadmap tracks that honestly rather than
this page pretending otherwise.

The OpenAPI document is served at `http://localhost:3000/docs/openapi.json`.

## Where to go next

- The [SDK quickstart](./sdk-quickstart.md) for calling the API from
  TypeScript, including the generated contract types.
- [Testing the platform](./tutorials/testing-the-platform.md) before your
  first change: `pnpm test`, `pnpm lint`, `pnpm typecheck` and
  `pnpm format:check` are the gates CI enforces.
- [Domain modeling](./domain-modeling.md) for why the packages are layered
  the way they are, and the
  [architecture decision records](../adr/0000-adr-process.md) for the
  decisions behind them.
