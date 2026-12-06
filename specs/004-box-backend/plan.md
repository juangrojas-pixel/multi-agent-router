# Implementation Plan: Box Backend

**Branch**: `main` | **Date**: 2026-12-06 | **Spec**: [spec.md](./spec.md) | **Research**: [research-box.md](./research-box.md)

## Summary

Add `box` as a fourth backend. Per run the router writes a fresh `box.toml` + `policy.dw` into a private run directory under the router state dir, then runs `box run --config <toml>` through the existing `runProcess` (same timeout, process-group kill, stdout/stderr capture). The agent runs with an isolated, persistent per-agent home, the `-C` directory as workspace, and only the hosts, paths, auth files and env names declared in `agents.<id>.box`. Any precondition failure (box missing, no box settings, denied path) fails the attempt before spawning anything (fail closed) so the configured agent fallback applies.

## Technical Context

**Language/Version**: TypeScript run by Node 24 (`bin/ask-agent-ts` → `src/cli.ts`)
**Dependencies**: none new; Box v0.4.0 at `/opt/strands-box/box`
**Storage**: `${XDG_STATE?}`: run dirs in `$TMPDIR/mar-box-XXXXXX` (0700; short because Box creates a Unix socket under it, removed after the run; box telemetry `private/telemetry/records.jsonl` moved to `box/telemetry/<id>-<ts>.jsonl`); persistent sandbox homes in `${XDG_DATA_HOME:-~/.local/share}/multi-agent-router/box-home/<agent>/`
**Testing**: `node --test tests/box-backend.test.ts` with a stub agent and a fake box command (a script that records the config path, then runs `[agent].command` from the TOML with `HOME`/cwd from it); config validation cases in `tests/config-validate.test.ts`
**Constraints**: no silent unsandboxed run; box notes stay on stderr; existing backends untouched

## Config

Per agent `agents.<id>.box` (all optional lists of strings, default `[]`):

- `network`: `host:port` entries → `net:connect` (host and port) and `http:request` (host) permits in `policy.dw`.
- `read`, `write`: absolute or `~/` paths → `[agent.filesystem] read` / `write` (`write` implies read).
- `auth_files`: `~/`-relative files → symlinked at the same relative path inside the sandbox home and granted as `read_file` (read-only; research: agy token).
- `env`: variable names copied from the router environment into `[agent].env`.

Global: `box_command` (default `/opt/strands-box/box`), `box_deny` (extra paths, always added to the fixed defaults `["~/.ssh", "~/.oci", "~/.aws", "~/.gnupg", "~/clientes"]`).

Generated `[agent]`: `command` = resolved executable (PATH lookup + realpath of `agents.<id>.command`) followed by the router's built args; `workspace` = cwd; `env` = `{HOME: <sandbox home>, PATH: "/usr/bin:/bin"}` + `env` names. Filesystem: workspace and sandbox home read+write, plus declared lists.

Validation (exit 2 naming the key): `backend` values gain `box`; `agents.<id>.box` must be an object; each list must be strings; `network` entries must match `host:port` (port 1-65535); paths must be absolute or start with `~/`; `auth_files` must start with `~/`.

Run refusals (attempt fails, message `box unavailable: <cause>`): box command not executable; agent has no `box` object; cwd or any granted path equal to or under a `box_deny` entry; agent executable not found.

## Constitution Check

| Principle | Status |
|---|---|
| I. Official CLIs only | Pass: the vendor CLI runs unchanged; auth stays the CLI's own file, bound read-only, never copied. |
| II. Config is source of truth | Pass: all grants in `agents.<id>.box`, validated. |
| III. Host-agnostic core | Pass: backend lives in core like hc/herdr; no Claude dependency. |
| IV. Private policy out of repo | Pass: generic host/path defaults; site deny additions go in the private file. |
| V. Parity before replacement | Pass: opt-in backend; defaults unchanged. |
| VI. Test-first | Pass: stub agent + fake box; no real agent in tests. |
| VII. Fail loudly | Pass: fail closed with a named cause; deliberate divergence from hc/herdr fallback (documented). |

## Project Structure

```text
src/box.ts                 new: build config/policy, preconditions, run via runProcess, cleanup
src/run.ts                 box branch in execute()
src/config.ts              validation of box settings, box_command, box_deny, backend value
agents.json                box settings for agy and opencode (from research-box.md)
tests/box-backend.test.ts  new
tests/fixtures/fake-box    new fake box command
tests/config-validate.test.ts  extended
README.md, SETUP.md        docs
```

## Complexity Tracking

None.
