#!/usr/bin/env bash
# Tests for bin/route-hint: prompt classification, hook output and decision log.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HINT="$ROOT/bin/route-hint"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
export XDG_CACHE_HOME="$SCRATCH/cache"
# Generic checks never read the user's private policy file; site checks name it explicitly.
export XDG_CONFIG_HOME="$SCRATCH/xdg"
unset ASK_AGENT_POLICY
POLICY="$HOME/.config/multi-agent-router/policy.json"
LOG="$XDG_CACHE_HOME/multi-agent-router/route.jsonl"

pass=0 fail=0 skipped=0
check() { # name, condition result (0 ok)
  if [[ "$2" == 0 ]]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL: $1"; fi
}

hint() { jq -n --arg p "$1" '{prompt: $p}' | "$HINT"; }
context() { hint "$1" | jq -r '.hookSpecificOutput.additionalContext // ""'; }
last_rule() { tail -n 1 "$LOG" | jq -r '.rule'; }

# Routed prompts get a concrete directive naming the agent.
out="$(context "que conviene mas para esta arquitectura, colas o cron?")"
[[ "$out" == *'ask-agent -a gentle-shell'* ]]; check "architecture routes to gentle-shell" $?
[[ "$(last_rule)" == design ]]; check "architecture logs rule design" $?

out="$(context "puedes pensar un poco y decirme que otros tipos de informe podrian surgir")"
[[ "$out" == *'ask-agent -a gentle-shell'* ]]; check "open thinking routes to gentle-shell" $?

out="$(context "que falta para terminar de dejar el harness bien configurado")"
[[ "$out" == *'ask-agent -a gentle-shell'* ]]; check "gap analysis routes to gentle-shell" $?

out="$(context "dame una segunda opinion sobre este enfoque")"
[[ "$out" == *'ask-agent -a codex'* ]]; check "second opinion routes to codex" $?

out="$(context "escribi un README y un changelog para esto")"
[[ "$out" == *'ask-agent -a opencode'* ]]; check "docs route to opencode" $?

out="$(context "arma el .md siguiendo la plantilla del informe")"
[[ "$out" == *'ask-agent -a agy'* ]]; check "template work routes to agy" $?

out="$(context "apoyate en los demas agentes para el informe de croydon")"
[[ "$out" == *'ask-agent -a gentle-shell'* ]]; check "explicit delegation routes to gentle-shell" $?

out="$(context "cual es la mejor ruta para hacerlo")"
[[ "$out" == *'ask-agent -a gentle-shell'* ]]; check "planning question routes to gentle-shell" $?
[[ "$(last_rule)" == design ]]; check "planning question logs design" $?

# Inline guards win over routing rules.
out="$(context "reinicia el servidor de richmond")"
[[ "$out" != *'ask-agent -a'* ]]; check "server restart stays inline" $?
[[ "$(last_rule)" == inline-sensitive ]]; check "restart logs inline-sensitive" $?

out="$(context "pasame el password de la bd de croydon")"
[[ "$out" != *'ask-agent -a'* ]]; check "secret stays inline" $?

out="$(context "sin delegar: que conviene en esta arquitectura")"
[[ "$out" != *'ask-agent -a'* ]]; check "sin delegar stays inline" $?

# Unmatched prompts inject nothing by default (routing.on_none: silent); the session start
# already carries the guidance. The decision is still logged.
NOTES="$(jq -r '.routing.notes' "$ROOT/agents.json")"
out="$(hint "hola, como va")"
[[ -z "$out" ]]; check "unmatched is silent by default" $?
[[ "$(last_rule)" == none ]]; check "unmatched logs none" $?

# routing.on_none: guidance restores the previous behavior: the general policy, not a directive.
GUIDECFG="$SCRATCH/guidance.json"
jq '.routing.on_none = "guidance"' "$ROOT/agents.json" >"$GUIDECFG"
gcontext() { jq -n --arg p "$1" '{prompt: $p}' | ASK_AGENT_CONFIG="$GUIDECFG" "$HINT" | jq -r '.hookSpecificOutput.additionalContext // ""'; }
out="$(gcontext "hola, como va")"
[[ "$out" == *"$NOTES"* && "$out" != *'ROUTE NOW'* ]]; check "on_none guidance gets general policy" $?

# The hook's session_id is logged with each decision; without one, no session key.
jq -n '{prompt: "hola, como va", session_id: "sess-123"}' | "$HINT" >/dev/null
[[ "$(tail -n 1 "$LOG" | jq -r '.session')" == sess-123 ]]; check "decision logs session" $?
hint "hola, como va" >/dev/null
[[ "$(tail -n 1 "$LOG" | jq 'has("session")')" == false ]]; check "no session_id logs no session" $?

# Site checks: the site rules, directive and policy text live in the private policy file, which
# bin/route-hint reads through `ask-agent-ts config`. They run against the real file when it exists.
scontext() { jq -n --arg p "$1" '{prompt: $p}' | ASK_AGENT_POLICY="$POLICY" "$HINT" | jq -r '.hookSpecificOutput.additionalContext // ""'; }
if [[ -f "$POLICY" ]]; then
  out="$(scontext "apoyate en los demas agentes para el informe de croydon")"
  [[ "$out" == *'ask-agent -a gentle-shell'* && "$(last_rule)" == explicit-delegate ]]; check "explicit delegation beats client names" $?

  out="$(scontext "pasalo a PDF y subelo a drive")"
  [[ "$out" == *'ask-agent -a agy'* ]]; check "pdf/drive routes to agy" $?
  [[ "$(last_rule)" == report-doc ]]; check "pdf/drive logs report-doc" $?

  out="$(scontext "puedes responder este correo que me piden estatus")"
  [[ "$out" == *'ask-agent -a agy'* ]]; check "email reply routes to agy" $?
  [[ "$(last_rule)" == client-text ]]; check "email reply logs client-text" $?

  out="$(scontext "como se calculan los contenedores en jde")"
  [[ "$out" == *'ask-agent -a gentle-shell'* && "$out" == *'handoff/actual'* ]]; check "client question routes to gentle-shell with handoff" $?
  [[ "$(last_rule)" == client-work ]]; check "client question logs client-work" $?

  out="$(scontext "revisa la arquitectura del servidor de richmond por ssh")"
  [[ "$out" == *'ask-agent -a gentle-shell'* && "$(last_rule)" == client-work ]]; check "client server review routes to gentle-shell" $?

  out="$(jq -n '{prompt: "hola, como va"}' | ASK_AGENT_POLICY="$POLICY" "$HINT")"
  [[ -z "$out" ]]; check "unmatched is silent by default (site)" $?
  [[ "$(last_rule)" == none ]]; check "unmatched logs none (site)" $?
else
  skipped=$((skipped + 10))
  echo "SKIP: 10 site checks (no private policy at $POLICY)"
fi

# Slash commands are left alone and not logged.
before="$(wc -l <"$LOG")"
out="$(hint "/caveman ultra")"
[[ -z "$out" ]]; check "slash command emits nothing" $?
[[ "$(wc -l <"$LOG")" == "$before" ]]; check "slash command not logged" $?

# System notifications (background task events) are not user prompts.
before="$(wc -l <"$LOG")"
out="$(hint $'<system-reminder>\n[SYSTEM NOTIFICATION - NOT USER INPUT]\n<task-notification><summary>done</summary></task-notification>\n</system-reminder>')"
[[ -z "$out" ]]; check "system notification emits nothing" $?
[[ "$(wc -l <"$LOG")" == "$before" ]]; check "system notification not logged" $?

# The log never stores prompt text.
! rg -q 'richmond|arquitectura' "$LOG"; check "log holds no prompt text" $?

# Output is valid hook JSON.
hint "que conviene mas" | jq -e '.hookSpecificOutput.hookEventName == "UserPromptSubmit"' >/dev/null
check "valid hook json" $?

# An agent in cooldown (out of quota) is not routed to until the cooldown expires.
mkdir -p "$XDG_CACHE_HOME/multi-agent-router"
echo "{\"gentle-shell\": $(($(date +%s) + 600))}" >"$XDG_CACHE_HOME/multi-agent-router/cooldown.json"
out="$(context "que conviene mas para esta arquitectura")"
[[ "$out" != *'ROUTE NOW'* && "$out" == *'gentle-shell'*'cooldown'* ]]; check "cooled-down agent is skipped" $?
[[ "$(tail -n 1 "$LOG" | jq -r '.cooldown')" == true ]]; check "skip logs cooldown true" $?

echo "{\"gentle-shell\": $(($(date +%s) - 10))}" >"$XDG_CACHE_HOME/multi-agent-router/cooldown.json"
out="$(context "que conviene mas para esta arquitectura")"
[[ "$out" == *'ask-agent -a gentle-shell'* ]]; check "expired cooldown routes again" $?

echo '{"agy": 9999999999}' >"$XDG_CACHE_HOME/multi-agent-router/cooldown.json"
out="$(context "que conviene mas para esta arquitectura")"
[[ "$out" == *'ask-agent -a gentle-shell'* ]]; check "other agent's cooldown does not block" $?
rm -f "$XDG_CACHE_HOME/multi-agent-router/cooldown.json"

# With on_none: guidance, unmatched prompts get the generated role guidance and the routing notes.
out="$(gcontext "hola, como va")"
[[ "$out" == *'ask-agent -r coder -C <dir>'* && "$out" == *"$NOTES"* ]]; check "unmatched gets role guidance and notes" $?

# A rule naming a role routes through ask-agent -r; an agent rule keeps its directive.
ROLECFG="$SCRATCH/role.json"
jq '.routing.rules = [{id: "role-test", match: "zzrolecheck", role: "coder", verify: "VERIFY-IT"}] + .routing.rules' \
  "$ROOT/agents.json" >"$ROLECFG"
rcontext() { jq -n --arg p "$1" '{prompt: $p}' | ASK_AGENT_CONFIG="$ROLECFG" "$HINT" | jq -r '.hookSpecificOutput.additionalContext // ""'; }
out="$(rcontext "zzrolecheck please")"
[[ "$out" == *'ROUTE NOW'* && "$out" == *'ask-agent -r coder -C <dir>'* && "$out" != *'ask-agent -a'* && "$out" == *'VERIFY-IT'* ]]
check "role rule routes with ask-agent -r" $?
[[ "$(tail -n 1 "$LOG" | jq -r '.role')" == coder ]]; check "role rule logs its role" $?

# A rule with min_chars skips prompts shorter than that; the next matching rule (or none) applies.
MINCFG="$SCRATCH/min.json"
jq '.routing.rules = [{id: "min-test", match: "zzmincheck", agent: "codex", min_chars: 30}] + .routing.rules' \
  "$ROOT/agents.json" >"$MINCFG"
mcontext() { jq -n --arg p "$1" '{prompt: $p}' | ASK_AGENT_CONFIG="$MINCFG" "$HINT" | jq -r '.hookSpecificOutput.additionalContext // ""'; }
out="$(mcontext "zzmincheck short")"
[[ "$out" != *'ask-agent -a codex'* ]]; check "short prompt skips a min_chars rule" $?
[[ "$(last_rule)" != min-test ]]; check "short prompt does not log the min_chars rule" $?
out="$(mcontext "zzmincheck with a prompt long enough to count")"
[[ "$out" == *'ask-agent -a codex'* ]]; check "long prompt matches a min_chars rule" $?
[[ "$(last_rule)" == min-test ]]; check "long prompt logs the min_chars rule" $?
out="$(mcontext "zzmincheck exactly thirty char")"
[[ "$out" == *'ask-agent -a codex'* ]]; check "prompt of exactly min_chars matches" $?
out="$(mcontext "zzmincheck exactly thirty cha")"
[[ "$out" != *'ask-agent -a codex'* ]]; check "prompt one below min_chars is skipped" $?
# Rules without min_chars keep matching short prompts (default 0).
out="$(context "cual es la mejor ruta")"
[[ "$(last_rule)" == design ]]; check "rule without min_chars matches a short prompt" $?
out="$(rcontext "que conviene mas para esta arquitectura")"
[[ "$out" == *'ask-agent -a gentle-shell -C <dir>'* ]]; check "agent rule unchanged next to a role rule" $?

# A role rule skips delegation only when every agent of the role is in cooldown.
echo "{\"gentle-shell\": $(($(date +%s) + 600))}" >"$XDG_CACHE_HOME/multi-agent-router/cooldown.json"
out="$(rcontext "zzrolecheck please")"
[[ "$out" == *'ROUTE NOW'* ]]; check "role with one ready agent still routes" $?
echo "{\"gentle-shell\": $(($(date +%s) + 600)), \"agy\": $(($(date +%s) + 900))}" >"$XDG_CACHE_HOME/multi-agent-router/cooldown.json"
out="$(rcontext "zzrolecheck please")"
[[ "$out" == 'SKIP DELEGATION'*'role coder'*'cooldown'* && "$out" != *'ROUTE NOW'* ]]; check "role with every agent cooling down is skipped" $?
[[ "$(tail -n 1 "$LOG" | jq -r '.cooldown')" == true ]]; check "role skip logs cooldown true" $?
rm -f "$XDG_CACHE_HOME/multi-agent-router/cooldown.json"

# When the guidance command fails or prints nothing, unmatched prompts fall back to routing.general.
BADCFG="$SCRATCH/bad.json"
jq '.roles.coder.agents = ["ghost"] | .routing.general = "GENERAL-FALLBACK" | .routing.on_none = "guidance"' "$ROOT/agents.json" >"$BADCFG"
out="$(jq -n '{prompt: "hola, como va"}' | ASK_AGENT_CONFIG="$BADCFG" "$HINT" | jq -r '.hookSpecificOutput.additionalContext')"
[[ "$out" == 'GENERAL-FALLBACK' ]]; check "failing guidance falls back to general" $?
EMPTYCFG="$SCRATCH/empty.json"
jq 'del(.roles) | del(.routing.notes) | .routing.general = "GENERAL-FALLBACK" | .routing.on_none = "guidance"' "$ROOT/agents.json" >"$EMPTYCFG"
out="$(jq -n '{prompt: "hola, como va"}' | ASK_AGENT_CONFIG="$EMPTYCFG" "$HINT" | jq -r '.hookSpecificOutput.additionalContext')"
[[ "$out" == 'GENERAL-FALLBACK' ]]; check "empty guidance falls back to general" $?

# Rules, directive, role cooldowns and the general fall back come from the merged config
# (`ask-agent-ts config`): agents.json with the private policy over it.
PRIV="$SCRATCH/private.json"
echo '{"routing": {"directive": "POLICY-DIRECTIVE {rule} {call}", "rules": [{"id": "policy-rule", "agent": "codex", "match": "zzpolicycheck"}]}}' >"$PRIV"
out="$(jq -n '{prompt: "zzpolicycheck now"}' | ASK_AGENT_POLICY="$PRIV" "$HINT" | jq -r '.hookSpecificOutput.additionalContext')"
[[ "$out" == 'POLICY-DIRECTIVE policy-rule ask-agent -a codex' ]]; check "private rules and directive are used" $?
[[ "$(last_rule)" == policy-rule ]]; check "private rule is logged" $?
echo '{"routing": {"general": "POLICY-GENERAL"}}' >"$PRIV"
out="$(jq -n '{prompt: "hola, como va"}' | ASK_AGENT_CONFIG="$EMPTYCFG" ASK_AGENT_POLICY="$PRIV" "$HINT" | jq -r '.hookSpecificOutput.additionalContext')"
[[ "$out" == 'POLICY-GENERAL' ]]; check "empty guidance falls back to the merged general" $?
echo '{"roles": {"coder": {"agents": ["agy"]}}}' >"$PRIV"
echo "{\"agy\": $(($(date +%s) + 600))}" >"$XDG_CACHE_HOME/multi-agent-router/cooldown.json"
out="$(jq -n '{prompt: "zzrolecheck please"}' | ASK_AGENT_CONFIG="$ROLECFG" ASK_AGENT_POLICY="$PRIV" "$HINT" | jq -r '.hookSpecificOutput.additionalContext')"
[[ "$out" == 'SKIP DELEGATION'*'role coder'* ]]; check "role cooldown uses the merged role agents" $?
rm -f "$XDG_CACHE_HOME/multi-agent-router/cooldown.json"
# When the config command fails, the rules are read from the config file itself.
out="$(jq -n '{prompt: "que conviene mas para esta arquitectura"}' | ASK_AGENT_CONFIG="$BADCFG" "$HINT" | jq -r '.hookSpecificOutput.additionalContext')"
[[ "$out" == *'ROUTE NOW'*'ask-agent -a gentle-shell'* ]]; check "failing config command falls back to the file for rules" $?

# --stats summarizes the log per rule.
"$HINT" --stats | rg -q 'design'; check "stats lists rules" $?
! "$HINT" --stats | rg -q 'followed'; check "stats without outcomes shows no conversion" $?

# With compliance.jsonl, --stats appends followed/skipped counts to each directed rule.
COMP="$XDG_CACHE_HOME/multi-agent-router/compliance.jsonl"
printf '%s\n' '{"ts":1,"session":"s","rule":"design","agent":"gentle-shell","outcome":"followed"}' \
  '{"ts":2,"session":"s","rule":"design","agent":"gentle-shell","outcome":"skipped"}' \
  '{"ts":3,"session":"s","rule":"design","agent":"gentle-shell","outcome":"followed"}' >"$COMP"
line="$("$HINT" --stats | rg $'\tdesign\t')"
[[ "$line" == *$'\tfollowed 2 skipped 1' ]]; check "stats shows conversion per rule" $?
line="$("$HINT" --stats | rg $'\tnone\t')"
[[ "$line" != *followed* ]]; check "rules without outcomes show no conversion" $?
rm -f "$COMP"

echo "route-hint: $pass passed, $fail failed, $skipped skipped"
[[ "$fail" == 0 ]]
