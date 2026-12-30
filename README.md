# coop

Creator social workspace. One app with two sides:

- **Studio** — compose a post once and publish to Facebook, Instagram, X and TikTok, with a scheduler.
- **Inbox** — channels plus a Telegram/email bridge, with SES email alerts.

Hono + Preact + Drizzle/Postgres. MIT licensed.

## Run

```sh
cp .env.example .env    # fill in DB/SES/S3 values
bun install
bun run dev             # client
bun run dev:server      # API
```

Tests smoke script: `bun run src/scripts/smoke.ts`.

## Source

Published from `coop/` in the shopG41 monorepo. `@shopg41/*` workspace
packages (`ai`, `auth`, `db`, `ui`) must be provided when building standalone.
