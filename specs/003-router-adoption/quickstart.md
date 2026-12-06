# Quickstart: Router Adoption Enforcement

1. `bash tests/route-hint.test.sh` and `bash tests/route-check.test.sh`: all pass.
2. `bun test tests/config-validate.test.ts`: passes, including the two new enum checks.
3. Wire `bin/route-check` as a `Stop` hook (see `SETUP.md`), work a few prompts, then run `bin/route-hint --stats`: directed rules show `followed`/`skipped` counts.
4. Set `routing.enforce` to `log` in the private policy file: ignored directives are recorded but the turn is not held.
