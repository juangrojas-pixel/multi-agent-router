#!/usr/bin/env bash
# Stop-hook contract checks; transcript commands are fixtures and are never run.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK="$ROOT/bin/route-check"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
export XDG_CACHE_HOME="$SCRATCH/cache" XDG_CONFIG_HOME="$SCRATCH/config"
export ASK_AGENT_CONFIG="$ROOT/agents.json" ASK_AGENT_POLICY="$SCRATCH/policy.json"
STATE="$XDG_CACHE_HOME/multi-agent-router"
LOG="$STATE/route.jsonl"
OUTCOMES="$STATE/compliance.jsonl"
MARKER="$STATE/held/session-1.json"
TRANSCRIPT="$SCRATCH/transcript.jsonl"
STDOUT="$SCRATCH/stdout"
STDERR="$SCRATCH/stderr"
TURN=1800000000
pass=0 fail=0

check() {
  if [[ "$2" == 0 ]]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL: $1"; fi
}

prompt() {
  jq -nc --argjson ts "$TURN" --arg text "${1:-Plan this change}" --arg format "${2:-string}" '
    {type:"user", timestamp:($ts | todateiso8601), message:{content:
      (if $format == "array" then [{type:"text",text:$text}] else $text end)}}'
}

bash_call() {
  jq -nc --arg command "$1" --arg timestamp "${2:-$(date -u -d "@$((TURN + 1))" +%Y-%m-%dT%H:%M:%S.123Z)}" '
    {type:"assistant", timestamp:$timestamp, message:{content:[{type:"tool_use", name:"Bash", input:{command:$command}}]}}'
}

route() {
  jq -nc --arg session "$1" --arg rule "$2" --argjson target "$3" --argjson ts "${4:-$TURN}" '
    {ts:$ts, rule:$rule, agent:null, cooldown:false, prompt_chars:16}
    + (if $session == "" then {} else {session:$session} end) + $target' >>"$LOG"
}

setup() {
  rm -rf "$STATE" "$TRANSCRIPT"
  mkdir -p "$STATE"
  printf '{}\n' >"$ASK_AGENT_POLICY"
  prompt >"$TRANSCRIPT"
  route session-1 design '{"agent":"gentle-shell"}'
}

stop() {
  jq -nc --arg session "${2-session-1}" --arg path "$TRANSCRIPT" --argjson active "${1:-false}" \
    '{transcript_path:$path,stop_hook_active:$active} + (if $session == "" then {} else {session_id:$session} end)' |
    "$CHECK" >"$STDOUT" 2>"$STDERR"
  status=$?
}

block() {
  local call="$1" rule="$2" target="$3"
  jq -ne --arg call "$call" --arg rule "$rule" --slurpfile out "$STDOUT" \
    '$out == [{decision:"block",reason:"ROUTE CHECK (multi-agent-router): this turn was directed to run `\($call)` (rule \($rule)) and did not. Run it now, or state in one line why you skipped it."}]' >/dev/null &&
    jq -e --arg rule "$rule" --argjson target "$target" '
      . as $m | (.ts | type == "number") and .rule == $rule and
      ($target | to_entries | all(.[]; $m[.key] == .value))' "$MARKER" >/dev/null && [[ ! -e "$OUTCOMES" ]]
}

quiet() { [[ "$status" == 0 && ! -s "$STDOUT" && ! -s "$STDERR" ]]; }
untouched() { quiet && [[ ! -e "$MARKER" && ! -e "$OUTCOMES" ]]; }
result() {
  quiet && [[ ! -e "$MARKER" ]] && jq -es --arg outcome "$1" --arg rule "${2:-design}" \
    --argjson target "$3" '
    length == 1 and (.[0] as $row | ($row.ts | type == "number") and ($row.decision_ts | type == "number") and
      ($row | del(.ts, .decision_ts)) == ({session:"session-1",rule:$rule,outcome:$outcome} + $target))' "$OUTCOMES" >/dev/null
}

setup
# A later decision for another session is not the relevant decision.
route other-session other '{"agent":"codex"}'
stop
[[ "$status" == 0 && ! -s "$STDERR" ]] && block 'ask-agent -a gentle-shell' design '{"agent":"gentle-shell"}'
check 'directed turn blocks once with exact reason and marker but no outcome' $?
stop true
result skipped design '{"agent":"gentle-shell"}'; check 'second stop records skipped and clears the marker' $?
stop true
result skipped design '{"agent":"gentle-shell"}'; check 'active stop does not duplicate an outcome' $?

setup
stop
held_at="$(jq -r '.ts | floor + 1 | todateiso8601' "$MARKER" 2>/dev/null)"
bash_call '/path/bin/ask-agent-ts -a gentle-shell &' "$held_at" >>"$TRANSCRIPT"
stop true
result followed design '{"agent":"gentle-shell"}'; check 'background delegation after hold records followed' $?

setup
prompt 'Plan this change' array >"$TRANSCRIPT"
bash_call 'ask-agent -a gentle-shell' >>"$TRANSCRIPT"
jq -nc '{type:"user", isMeta:true, timestamp:"2027-01-15T08:00:02Z", message:{content:"injected instructions"}},
        {type:"user", timestamp:"2027-01-15T08:00:03Z", message:{content:[{type:"tool_result",content:"done"}]}}' >>"$TRANSCRIPT"
stop
result followed design '{"agent":"gentle-shell"}'; check 'Bash delegation counts despite later meta and tool results' $?

setup
stop true
untouched; check 'active stop without a marker does nothing' $?

for rule in inline cooldown none; do
  setup
  if [[ "$rule" == cooldown ]]; then target='{"agent":"gentle-shell","cooldown":true}'; else target='{}'; fi
  route session-1 "$rule" "$target"
  stop
  untouched; check "latest $rule decision leaves state untouched" $?
done

setup
: >"$LOG"
route session-1 stale '{"agent":"gentle-shell"}' "$((TURN - 121))"
stop
untouched; check 'stale decision outside 120 seconds does nothing' $?

setup
: >"$LOG"
route session-1 boundary '{"agent":"gentle-shell"}' "$((TURN - 120))"
stop
[[ "$status" == 0 && ! -s "$STDERR" ]] && block 'ask-agent -a gentle-shell' boundary '{"agent":"gentle-shell"}'
check 'decision exactly 120 seconds before turn applies' $?

for text in '<task-notification>done</task-notification>' '[SYSTEM NOTIFICATION - NOT USER INPUT]'; do
  setup
  prompt "$text" array >>"$TRANSCRIPT"
  stop
  untouched; check "notification turn ignored: $text" $?
done

setup
jq -nc '{routing:{enforce:"log"}}' >"$ASK_AGENT_POLICY"
stop
result skipped design '{"agent":"gentle-shell"}'; check 'log mode records without blocking' $?

setup
jq -nc '{routing:{enforce:"off"}}' >"$ASK_AGENT_POLICY"
stop
untouched; check 'off mode records nothing' $?

setup
stop false ''
untouched; check 'missing session does nothing' $?

for bad in missing-transcript malformed-transcript unreadable-transcript missing-log empty-log malformed-log malformed-input; do
  setup
  case "$bad" in
    missing-transcript) rm "$TRANSCRIPT" ;;
    malformed-transcript) printf '{\n' >>"$TRANSCRIPT" ;;
    unreadable-transcript) rm "$TRANSCRIPT"; mkdir "$TRANSCRIPT" ;;
    missing-log) rm "$LOG" ;;
    empty-log) : >"$LOG" ;;
    malformed-log) printf '{\n' >>"$LOG" ;;
  esac
  if [[ "$bad" == malformed-input ]]; then
    "$CHECK" >"$STDOUT" 2>"$STDERR" <<<'{'
    status=$?
  else
    stop
  fi
  untouched; check "$bad fails open without side effects" $?
done

setup
bash_call 'ask-agent -a gentle-shell' >>"$TRANSCRIPT"
prompt 'Next prompt' >>"$TRANSCRIPT"
bash_call 'my-ask-agent-wrapper' >>"$TRANSCRIPT"
route session-1 coding '{"role":"coder"}'
stop
[[ "$status" == 0 && ! -s "$STDERR" ]] && block 'ask-agent -r coder' coding '{"role":"coder"}'
check 'latest turn ignores previous Bash calls and blocks with role directive' $?
stop true
result skipped coding '{"role":"coder"}'; check 'role outcome preserves the role' $?

# A settled decision is never checked again: a later turn that logged no decision of its own
# (for example a slash command) inside the 120 s window is neither held nor recorded twice.
setup
bash_call 'ask-agent -a gentle-shell "plan"' >>"$TRANSCRIPT"
stop
result followed design '{"agent":"gentle-shell"}'; check 'directed turn records followed with decision_ts' $?
prompt '/compact' >>"$TRANSCRIPT"
stop
[[ "$status" == 0 && ! -s "$STDOUT" && ! -e "$MARKER" ]] && result followed design '{"agent":"gentle-shell"}'
check 'turn without its own decision reuses no settled directive' $?

# The same holds after a hold: the skipped outcome settles the decision for later turns.
setup
stop
stop true
prompt '/compact' >>"$TRANSCRIPT"
stop
[[ "$status" == 0 && ! -s "$STDOUT" && ! -e "$MARKER" ]] && result skipped design '{"agent":"gentle-shell"}'
check 'held decision is settled for later turns' $?

echo "route-check: $pass passed, $fail failed"
[[ "$fail" == 0 ]]
