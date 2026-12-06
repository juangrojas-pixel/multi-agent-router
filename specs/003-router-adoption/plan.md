# Implementation Plan: Router Adoption Enforcement

**Branch**: `main` | **Date**: 2026-12-06 | **Spec**: [spec.md](./spec.md)

## Summary

Make route-hint directives observable and enforced. `route-hint` logs the session id and goes silent on unmatched prompts (configurable). A new Claude Code `Stop` hook, `bin/route-check`, matches the session's latest directive against the turn in the transcript, records followed/skipped, and blocks the turn once when the directive was ignored (configurable `off|log|block`). `route-hint --stats` reports conversion. README and a new `SETUP.md` document it, including installing on another machine.

## Technical Context

**Language/Version**: bash 5 + jq 1.7 for the hooks (same as `bin/route-hint`); TypeScript on Bun for config validation (`src/config.ts`)
**Primary Dependencies**: jq; existing `bin/ask-agent-ts config` for the merged config
**Storage**: JSONL files in `${XDG_CACHE_HOME:-~/.cache}/multi-agent-router/`: `route.jsonl` (decisions, gains `session`), new `compliance.jsonl` (outcomes), new `held/<session>.json` (one pending hold marker)
**Testing**: `tests/route-hint.test.sh` (extend), new `tests/route-check.test.sh`, `tests/config-validate.test.ts` (extend); all with scratch `XDG_CACHE_HOME`
**Target Platform**: Linux/macOS shells running Claude Code
**Project Type**: CLI tool + host hook adapters
**Performance Goals**: each hook finishes well under its 5 s hook timeout; transcript scan reads only the tail after the turn start
**Constraints**: hooks never trap the user: any error exits 0 with no block
**Scale/Scope**: ~2 scripts, 1 validation change, docs

## Constitution Check

| Principle | Status |
|---|---|
| I. Official CLIs only | Pass: no agent credentials touched. |
| II. Config is source of truth | Pass: `routing.on_none` and `routing.enforce` live in config, validated. |
| III. Host-agnostic core | Pass with note: `route-check` is a Claude Code adapter like `route-hint`; transcript parsing stays inside it, core (`src/`) only gains validation of two generic keys. |
| IV. Private policy out of repo | Pass: defaults in `agents.json`, overridable in the private file. |
| V. Parity before replacement | Pass: `guidance` value keeps the old unmatched behavior; `enforce: off` disables the check. |
| VI. Test-first via public interface | Pass: tests drive the scripts through stdin/stdout/exit code and state files. |
| VII. Fail loudly | Pass: invalid enum values exit 2 naming the key. Hooks themselves fail open by design (FR-007): a hook must never block the user on its own error. |

Post-design re-check: unchanged.

## Project Structure

```text
specs/003-router-adoption/   spec, plan, research, data-model, contracts/, quickstart, tasks
bin/route-hint               + session field, on_none, --stats conversion
bin/route-check              new Stop hook
src/config.ts                validate routing.on_none, routing.enforce
agents.json                  routing.on_none: "silent", routing.enforce: "block"
tests/route-hint.test.sh     extended
tests/route-check.test.sh    new
tests/config-validate.test.ts extended
README.md, SETUP.md          docs
```

**Structure Decision**: follow the existing layout; hooks in `bin/`, shell tests in `tests/`.

## Complexity Tracking

None.
