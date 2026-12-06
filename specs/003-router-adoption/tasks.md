# Tasks: Router Adoption Enforcement

**Input**: specs/003-router-adoption/ (spec, plan, research, data-model, contracts/hooks.md)
**Tests**: required by constitution VI (test-first through the public interface).

## Phase 1: Foundational (config keys + session logging)

- [ ] T001 Add RED tests to tests/config-validate.test.ts: `routing.on_none` other than `silent|guidance` exits 2 with `routing.on_none: must be one of silent, guidance`; `routing.enforce` other than `off|log|block` exits 2 with `routing.enforce: must be one of off, log, block`; valid values pass
- [ ] T002 Validate both keys in src/config.ts (`validate` routing block) and declare them in the routing type
- [ ] T003 Add `"on_none": "silent"` and `"enforce": "block"` to `routing` in agents.json
- [ ] T004 Add RED test to tests/route-hint.test.sh: input with `session_id` logs `session`; input without it logs no `session` key
- [ ] T005 Log `session` from hook input in bin/route-hint decision line

## Phase 2: User Story 3 - Silent on unmatched prompts (P2, needed before US1 tests stay clean)

- [ ] T006 [US3] RED tests in tests/route-hint.test.sh: unmatched prompt prints nothing by default and still logs rule `none`; with `routing.on_none: "guidance"` (via ASK_AGENT_POLICY fixture) prints the guidance; update existing tests that expected guidance on `none`
- [ ] T007 [US3] Implement `on_none` in bin/route-hint

## Phase 3: User Story 1 - Ignored directives are caught (P1)

- [ ] T008 [US1] RED tests in new tests/route-check.test.sh with fixture transcripts in a scratch dir: directed + no ask-agent → block JSON naming `ask-agent -a <agent>` and rule, marker written, no outcome yet; directed + `ask-agent` Bash call → no output, outcome `followed`; second stop with `stop_hook_active: true` + marker → no output, outcome `skipped` (or `followed` if run after marker), marker removed; `stop_hook_active: true` without marker → nothing; undirected decision (inline, cooldown, none) → nothing; decision older than turn start minus 120 s → nothing; notification turn → nothing; `enforce: log` → outcome `skipped`, no block; `enforce: off` → nothing; missing transcript / bad JSON → exit 0, no output; role directive → `ask-agent -r <role>`
- [ ] T009 [US1] Implement bin/route-check (bash + jq) per contracts/hooks.md and research R2-R4; always exit 0
- [ ] T010 [US1] Wire bin/route-check as a `Stop` hook in ~/.claude/settings.json on this machine (timeout 5)

## Phase 4: User Story 2 - Conversion visible (P2)

- [ ] T011 [US2] RED tests in tests/route-hint.test.sh: `--stats` with compliance.jsonl appends `followed F skipped S` per rule; without it output unchanged
- [ ] T012 [US2] Implement conversion in `route-hint --stats`

## Phase 5: User Story 4 - Same setup on every machine (P3) + docs

- [ ] T013 [US4] Write SETUP.md: prerequisites, clone, deps, PATH, plugin install, hook wiring (UserPromptSubmit route-hint, Stop route-check), private policy file, agent CLI logins, verification (`ask-agent status`, `route-hint --stats`)
- [ ] T014 Update README.md: route-hint `on_none` and session, route-check section, stats conversion, link to SETUP.md

## Phase 6: Polish

- [ ] T015 Run full suites: `bash tests/route-hint.test.sh`, `bash tests/route-check.test.sh`, `bash tests/ask-agent.test.sh`, `bun test`
- [ ] T016 Commit work units on main and push to origin (user-authorized 2026-12-06)

## Dependencies

T001→T002→T003; T004→T005; T005→T006→T007→T008→T009→T010; T011→T012; T013/T014 after T012. T013 and T014 are parallel [P] in principle (different files).

## MVP

Phases 1-3 (enforcement). Stats and docs follow.
