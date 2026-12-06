# Tasks: Box Backend

**Input**: specs/004-box-backend/ (spec, plan, research-box.md). Tests required (constitution VI).

## Phase 1: Config (US3)

- [ ] T001 [US3] RED cases in tests/config-validate.test.ts: `agents.<id>.box` not an object; non-string item in `box.read`; `box.network` entry `"example.com"` (no port) and `"h:70000"`; relative path in `box.write`; `box.auth_files` entry not starting with `~/`; `backend: "bogus"` still rejected while `"box"` accepted
- [ ] T002 [US3] Implement validation in src/config.ts (messages `agents.<id>.box.<key>[i]: ...`)

## Phase 2: Sandboxed run (US1 + US2)

- [ ] T003 [US1] Add tests/fixtures/fake-box (records `--config` path and copies the TOML + policy to `$FAKE_BOX_CAPTURE`, then runs `[agent].command` with `[agent].env` HOME and cwd = workspace, passing stdout/stderr/exit through)
- [ ] T004 [US1] RED tests in tests/box-backend.test.ts through the public CLI (`-a stub --backend box -C DIR`): answer and exit code equal to a subprocess run; run record written; generated TOML grants workspace + sandbox home rw, declared read/write/read_file, env HOME/PATH + declared names, full argv with resolved executable; policy.dw permits exactly declared host:port; auth file symlinked in sandbox home; run dir removed after the run; timeout reported as timeout
- [ ] T005 [US2] RED tests: missing box command → `box unavailable` and no agent process (stub writes a marker file that must not exist), configured fallback agent tried; agent without `box` → message names `agents.<id>.box`; cwd under a `box_deny` entry → refused; `--backend box` never runs the stub directly
- [ ] T006 [US1] Implement src/box.ts and the box branch in src/run.ts `execute()`

## Phase 3: Defaults and real check

- [ ] T007 Add `box` settings for `agy` and `opencode` to agents.json from research-box.md (agy: network cloudcode-pa, oauth2, daily-cloudcode-pa, www.googleapis.com :443; auth_files `~/.gemini/antigravity-cli/antigravity-oauth-token`. opencode: network opencode.ai, models.opencode.ai :443)
- [ ] T008 Real run on this host: `ask-agent -a agy --backend box -C <scratch> "Reply with the single word OK"` answers; probe that a box run cannot read ~/.ssh, ~/.oci, ~/clientes (SC-001, SC-002)

## Phase 4: Docs and polish

- [ ] T009 README "box backend" section + help text for `--backend`; SETUP.md step for Box install + AppArmor profile + revert
- [ ] T010 Full suites green; commit work units; push (authorized pattern from feature 003)

## Dependencies

T001→T002; T003→T004/T005→T006 (after T002); T007→T008; T009 after T006.
