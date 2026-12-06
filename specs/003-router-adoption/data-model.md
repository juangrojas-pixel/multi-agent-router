# Data Model: Router Adoption Enforcement

## Decision (`route.jsonl`, one line per prompt) — extended

`{ts, rule, agent, role?, cooldown, prompt_chars, session?}`

- `session`: hook input `session_id`; omitted when absent.
- Directed: `agent` or `role` non-null and `cooldown` false.

## Outcome (`compliance.jsonl`, new, one line per directed turn)

`{ts, session, rule, agent?, role?, outcome}`

- `outcome`: `followed` | `skipped`.
- Written by `route-check` under `enforce` = `log` or `block`.

## Hold marker (`held/<session>.json`, new, transient)

`{ts, rule, agent?, role?}` — written on block, removed on the next stop of that session.

## Config (`agents.json` → `routing`) — extended

- `on_none`: `"silent"` | `"guidance"`, default `"silent"`.
- `enforce`: `"off"` | `"log"` | `"block"`, default `"block"`.
- Any other value: `routing.on_none: must be one of silent, guidance` / `routing.enforce: must be one of off, log, block` (exit 2).
