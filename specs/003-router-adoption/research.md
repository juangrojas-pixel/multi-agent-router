# Research: Router Adoption Enforcement

## R1. Where the ignored directives come from

- Decision: fix precedence in the user's global `~/.claude/CLAUDE.md` (done outside the repo, 2026-12-06) and enforce at end of turn.
- Rationale: 465 directives vs 88 runs. The gentle-ai orchestrator block says "work inline by default" and "when in doubt work inline"; a CLAUDE.md rule outranks hook context.
- Alternatives: stronger wording in the hint only (already tried: "ROUTE NOW", still ignored).

## R2. Detecting "followed"

- Decision: scan the Claude Code transcript (`transcript_path` from the Stop input) from the latest real user prompt: entries with `type: "user"`, `isMeta` not true, and content that is a string or a `text` block. A turn is followed when any later `assistant` entry has a `tool_use` named `Bash` whose `input.command` matches `(^|[^[:alnum:]_-])ask-agent(-ts)?([^[:alnum:]_-]|$)`.
- Rationale: verified against a live transcript (2026-12-06): prompts are string content without `isMeta`; skill injections are `isMeta: true`; tool results are `tool_result` blocks. Works for foreground and background runs, needs no core change.
- Alternatives: match `runs.jsonl` records after the decision time (records are written at run end, so background runs miss the turn; no session id).

## R3. Matching the decision to the turn

- Decision: take the last `route.jsonl` line with this `session`. It applies only if its `ts` is at or after the turn-start timestamp minus 120 s, and the turn prompt is not a task notification.
- Rationale: notification turns log no decision; without the window the previous prompt's directive would be checked against a notification turn.

## R4. Blocking once

- Decision: on block, write `held/<session>.json` with the decision. When `stop_hook_active` is true and a marker exists, scan from the marker time, record followed/skipped, delete the marker, never block. When `stop_hook_active` is true and no marker exists (another Stop hook blocked), do nothing.
- Rationale: Claude Code sets `stop_hook_active` when the stop follows a hook block; a block decision is `{"decision":"block","reason":"..."}` on stdout, exit 0.

## R5. Unmatched prompts

- Decision: `routing.on_none` = `silent` (default) | `guidance`.
- Rationale: the plugin's `session.start` already injects the guidance once per session (`hooks/register.ts`).
