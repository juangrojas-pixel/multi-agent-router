# Contract: route-hint and route-check

## route-hint (UserPromptSubmit) — changes

- stdin `{prompt, session_id?}`. Unchanged output for matched rules.
- Rule `none`: prints nothing when `on_none` is `silent`; prints the guidance hook JSON when `guidance`.
- Every decision line gains `session` when `session_id` is present.
- `route-hint --stats`: one line per rule, `COUNT<TAB>RULE<TAB>TARGET`, plus `<TAB>followed F skipped S` when outcomes exist for that rule.

## route-check (Stop) — new

- stdin `{session_id, transcript_path, stop_hook_active}`.
- Always exits 0.
- stdout empty, or `{"decision":"block","reason":"ROUTE CHECK (multi-agent-router): this turn was directed to run `<call>` (rule <rule>) and did not. Run it now, or state in one line why you skipped it."}` where `<call>` is `ask-agent -a <agent>` or `ask-agent -r <role>`.
- Blocks only when `enforce` is `block`, the turn was directed, not followed, and `stop_hook_active` is false.
