# Trigger background jobs

Tasks and helpers are grouped by business domain:

| Directory | Responsibility |
| --- | --- |
| `posting/` | Post orchestration, scheduling, recovery, and shared publishing logic |
| `posting/platforms/` | Social platform clients |
| `posting/uploads/` | Provider-specific media and thumbnail uploads |
| `media/` | Localization, storage, image/video processing, Zenith integration, and media cleanup |
| `accounts/` | Proactive social account token refresh |
| `usage/` | Team usage accounting, backfills, and usage-limit enforcement |
| `notifications/` | Team notification delivery |
| `webhooks/` | Outbound webhook fanout and delivery |
| `maintenance/` | Temporary API key cleanup |
| `lib/` | Cross-domain utilities, tagging, and analytics |

Put tests in a `tests/` directory directly under the directory that owns the
code: `posting/tests/`, `posting/platforms/tests/`, `media/tests/`, and so on.
Root configuration tests live in `tests/`.

Keep task IDs stable when moving files: callers dispatch by task ID, not path.
`trigger.config.ts` discovers tasks recursively and excludes test/spec files.
Configuration and generated `supabase.types.ts` remain at the root; local tools
belong in `scripts/`.

Run all commands from `trigger/`:

```sh
bun test
bun run typecheck
bun run lint
bun run build # deployment dry-run
```

See [MEDIA_SERVER.md](./MEDIA_SERVER.md),
[R2_MEDIA_STORAGE.md](./R2_MEDIA_STORAGE.md), and
[WEBHOOK_SIZING.md](./WEBHOOK_SIZING.md) for operational details.
