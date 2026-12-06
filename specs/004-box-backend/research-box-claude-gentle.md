# Strands Box backend: `claude` and `gentle-shell` experiment

**Result:** `claude` returned `OK` through Strands Box v0.4.0 with a single allowlisted host (`api.anthropic.com:443`) and a single read-only credential binding (`~/.claude/.credentials.json`). `gentle-shell` could not be made to work under the current `src/box.ts` design without breaking read-only auth isolation: it hits two independent blockers (shell-script launcher requiring `[agent.filesystem].exec`, and `@earendil-works/pi-coding-agent` creating a `proper-lockfile` directory next to the symlink-resolved host `auth.json` even on reads, failing with `EROFS`).

## Method and environment

- Host: Linux x86-64, UID 1002, no `sudo`, `/opt/strands-box/box` v0.4.0 (`strands-box 0.4.0`).
- Lab directory: `/tmp/claude-1002/s/606394726202/scratchpad/box-lab2/policy.json` (private policy merged over `agents.json` via `ASK_AGENT_POLICY`).
- Nested-call constraint: this experiment ran from inside an `ask-agent` executor where `ASK_AGENT_DEPTH=1` is set. Invoking `ASK_AGENT_POLICY=... bin/ask-agent-ts -a claude --backend box -C <tmp> "Reply with the single word OK"` exited `2` with `[ask-agent] error: nested call refused: ask-agent is already running an agent`. That guard was respected and never unset.
  - Every `policy.json` revision was validated against the router schema with `ASK_AGENT_POLICY=... bin/ask-agent-ts config` (which succeeds inside a nested call).
  - Box runs were launched via `/tmp/claude-1002/s/606394726202/scratchpad/box-lab2/run-box.mjs`, which reads the merged config from `bin/ask-agent-ts config` and reproduces `src/box.ts` + `src/agents.ts` verbatim (`box.toml`, Cedar `policy.dw`, `read_file` + isolated `HOME` symlink for `auth_files`, `PATH=/usr/bin:/bin`, deny-list checks, `/opt/strands-box/box run --config ...`, fresh `mktemp` workspace and isolated `HOME` per run).
  - Prompt used: `Reply with the single word OK` (stdin closed, separate stdout/stderr capture). No host configs, auth stores, client servers, OCI, SSH, or databases were touched; no credential contents were printed or copied.
  - To verify `claude` end-to-end through `bin/ask-agent-ts` itself, run from outside an `ask-agent` child session:
    `ASK_AGENT_POLICY=/tmp/claude-1002/s/606394726202/scratchpad/box-lab2/policy.json bin/ask-agent-ts -a claude --backend box -C "$(mktemp -d)" "Reply with the single word OK"`

## 1. `claude` (Claude Code CLI, print mode)

Status: **Working** (non-client use only).

### Working `agents.claude.box` JSON block

```json
{
  "network": [
    "api.anthropic.com:443"
  ],
  "auth_files": [
    "~/.claude/.credentials.json"
  ]
}
```

### Grants and runtime details

- **Executable:** `claude` resolves to native ELF binary `/home/agente/.local/share/claude/versions/2.1.337`. Box grants its execution implicitly; no `[agent.filesystem].exec` entry is required.
- **Required network hosts:** `api.anthropic.com:443` only.
  - Observed permitted gateway calls during a successful run: `32x net:connect` and `http:request` to `api.anthropic.com:443` (`/v1/messages`, `/api/claude_cli/bootstrap`, `/api/oauth/profile`, `/v1/mcp_servers`, `/api/claude_code/metrics`, and synced skill/plugin metadata downloads).
  - Observed denied gateway calls (non-blocking, safely blocked by default-deny):
    - `mcp-proxy.anthropic.com:443` (`9x net:connect` denied — remote Claude.ai MCP proxies such as Gmail/Google Drive/Docs/Meetings/Data remain unreachable).
    - `http-intake.logs.us5.datadoghq.com:443` (`1x net:connect` denied — Datadog log intake).
- **Auth files:** `["~/.claude/.credentials.json"]` linked read-only into `<box-home>/.claude/.credentials.json` via `read_file`. Host `~/.claude.json` was not required; Claude created a fresh `$HOME/.claude.json` and state under the isolated box home (`.claude/projects/`, `.claude/plugins/`, `.claude/skills/`, `.claude/sessions/`, `.claude/policy-limits.json`, `.claude/remote-settings.json`, `.cache/claude-cli-nodejs/`).
  - Note: token refresh persistence back to the host was not tested because the host token was valid through `2026-12-18T23:24:10.689Z` and did not need refresh.
- **Read paths:** none (`[]`). Workspace and isolated `HOME` are granted automatically by `src/box.ts`.
- **Write paths:** none (`[]`). Workspace and isolated `HOME` are writable automatically.
- **Env:** none (`[]`). `src/box.ts` supplies `HOME=<box-home>` and `PATH=/usr/bin:/bin`, and Box injects proxy and CA variables.
- **Hooks and config under `HOME`:**
  - Host `~/.claude/settings.json` (which configures 10 `PreToolUse` Python VCE guards, `SessionStart`, `UserPromptSubmit`, `Stop`, `PostToolUse`, `enabledPlugins`, and `outputStyle`), `~/.claude/hooks/*`, `~/.claude/CLAUDE.md`, and `~/.claude.json` are **not** readable inside Box and are **not** required for `claude -p` to answer prompts.
  - Because host hooks (including VCE client guards and `route-check`) do not load in the isolated `HOME`, this profile is strictly for **non-client** work, relying on Box's filesystem deny-list and network allowlist for containment.
  - Note for future tool-using tasks: only the `claude` ELF binary has implicit `exec`; if a boxed `claude` prompt needs to invoke subcommands via its `Bash` tool, shell/tool binaries will require `[agent.filesystem].exec` support.

### Observed answers

- Default model (`agents.json` has `"model": null`, ran `claude-opus-5-5`): exit `0`, duration `1677 ms`, stdout JSON projected to `is_error: false`, `subtype: "success"`, `result: "OK"`, `tokens_in: 2` (`output_tokens: 4`, cache read `12328`, cache creation `6051`).
- Explicit `-m haiku` (`claude-haiku-5-5`): exit `0`, duration `934 ms`, stdout JSON projected to `is_error: false`, `subtype: "success"`, `result: "OK"`, `tokens_in: 2` (`output_tokens: 4`).

### Failures and fixes

1. **Empty `box: {}`:** `claude` exited `1` in `163 ms` with JSON `api_error: "no_credential"`, `result: "Not logged in · Please run /login"`. No outbound network request was attempted.
   - **Fix:** add `"auth_files": ["~/.claude/.credentials.json"]`.
2. **With `auth_files` only (default-deny network):** `claude` authenticated locally, started a session, and retried `net:connect` to `api.anthropic.com:443` (`24x` denied in Box OTLP telemetry) until the lab timeout (`EXIT=143`).
   - **Fix:** add `"network": ["api.anthropic.com:443"]` -> `EXIT=0`, `result: "OK"`.

## 2. `gentle-shell`

Status: **Could not be made to work** under current `src/box.ts` with read-only `auth_files`.

### Best-effort `box` JSON block (not working end-to-end)

With unmodified `agents.json` (`"command": "gentle-shell"`), no `box` JSON block under the current `src/box.ts` schema can even launch the process. Overriding `command`/`args` in `policy.json` reaches `pi` startup but still fails at credential read (`EROFS`):

```json
{
  "command": "/home/agente/.gentle-shell/runtime/node-24.21.0/bin/node",
  "args": [
    "/home/agente/.gentle-shell/versions/5.0.0-1.6.0/node_modules/gentle-pi/bin/gentle-shell.mjs",
    "--",
    "-p",
    "--no-session",
    "{model_args}",
    "{extra_args}",
    "{prompt}"
  ],
  "box": {
    "network": [
      "chatgpt.com:443",
      "auth.openai.com:443"
    ],
    "read": [
      "~/.gentle-shell/versions/5.0.0-1.6.0",
      "~/.gentle-shell/runtime"
    ],
    "auth_files": [
      "~/.gentle-shell/agent/auth.json"
    ],
    "env": [
      "GENTLE_SHELL_NO_AUTO_SETUP"
    ]
  }
}
```

### Blockers (why it could not be made to work)

1. **Blocker 1 — POSIX shell wrapper + missing `[agent.filesystem].exec` in `src/box.ts` + symlink canonicalization:**
   - `gentle-shell` (`~/.local/bin/gentle-shell` -> `/home/agente/.gentle-shell/bin/gentle-shell`) is a `#!/bin/sh` wrapper script that checks `/home/agente/.gentle-shell/current/node_modules/gentle-pi/bin/gentle-shell.mjs` and `exec`s `/home/agente/.gentle-shell/runtime/node-24.21.0/bin/node` on it.
   - `src/config.ts` and `src/box.ts` do not support `[agent.filesystem].exec`. On the baseline run, Box immediately rejected the config (`EXIT=1`):
     `strands-box: error[B0101]: invalid [agent] table: /home/agente/.gentle-shell/bin/gentle-shell names the interpreter /bin/sh, which no exec entry of [agent] authorizes; add /usr/bin/dash to exec in that table`
   - A lab-only test adding `[agent.filesystem].exec = ["/usr/bin/dash", "/home/agente/.gentle-shell/runtime/node-24.21.0/bin/node"]` launched the shell script, which then failed with `gentle-shell: no active Gentle Shell version; run the Gentle Shell installer again.` because `src/box.ts` resolves every `read` entry with `realpathSync` (`~/.gentle-shell/current` -> `~/.gentle-shell/versions/5.0.0-1.6.0`), leaving the `~/.gentle-shell/current` symlink itself invisible unless the whole `~/.gentle-shell` directory (including host `agent/auth.json`, `mcp.json`, `sessions/`) is granted.
   - Workaround tested without modifying `src/box.ts`: overriding `command` to the bundled `node` ELF binary and `args` to the canonical version path `/home/agente/.gentle-shell/versions/5.0.0-1.6.0/node_modules/gentle-pi/bin/gentle-shell.mjs` with `read: ["~/.gentle-shell/versions/5.0.0-1.6.0", "~/.gentle-shell/runtime"]`. This launched `gentle-shell.mjs`, and `node` could re-exec itself to start bundled `pi` (`@earendil-works/pi-coding-agent`). However, it is version-pinned (breaks on upgrades), and on a fresh isolated `HOME` `gentle-shell` first attempts auto-setup by spawning its bundled `gentle-ai` binary, failing with `EACCES` before continuing anyway. Forwarding `GENTLE_SHELL_NO_AUTO_SETUP` (when set to `1` in the caller environment; `src/box.ts` only forwards existing env vars, not literal values) cleanly skipped the `gentle-ai` spawn.

2. **Blocker 2 (hard blocker) — `pi` locks the `realpath` of `auth.json` via `proper-lockfile` on every read:**
   - `src/box.ts` binds `auth_files: ["~/.gentle-shell/agent/auth.json"]` as a symlink `<box-home>/.gentle-shell/agent/auth.json -> /home/agente/.gentle-shell/agent/auth.json` with read-only `read_file`, and explicitly forbids `auth_files` overlapping `write` (`src/box.ts:116`).
   - `@earendil-works/pi-coding-agent`'s `FileAuthStorageBackend` (`dist/core/auth-storage.js:50-51, 92-93`) invokes `proper-lockfile` with default `realpath: true` (`// Lock the resolved file so symlinked aliases of auth.json share one lock (#11655)`) on **every** credential read. (`ReadOnlyAuthStorage` exists in `auth-storage.js`, but `dist/main.js:178` wires it only to `pi auth check --no-refresh`, not to `pi -p`.)
   - For the configured provider (`openai-codex`, model `openai-codex/gpt-6.2-sol`), `@earendil-works/pi-ai` (`dist/providers/openai-codex.js`) supports OAuth only (no API-key environment variable fallback).
   - Consequently, `pi` aborts before making any network request (`0` gateway policy decisions in Box telemetry, `EXIT=1`):
     `Credential store read failed for openai-codex: EROFS: read-only file system, mkdir '/home/agente/.gentle-shell/agent/auth.json.lock'`
   - Making host `~/.gentle-shell/agent` writable was not attempted because it violates read-only auth isolation (exposing host `auth.json`, `settings.json`, `mcp.json`, `extensions/vce-guards.js`, and `sessions/` read-write) and the experiment's no-edit rule for host auth stores.
   - Note: this same `proper-lockfile` `EROFS` blocker also affects `codex` (bare `pi`) if configured with `auth_files: ["~/.pi/agent/auth.json"]`.

### Hosts, hooks, and config under `HOME` (`gentle-shell`)

- **Network hosts (code-derived, not runtime-verified due to Blocker 2):** from `@earendil-works/pi-ai` (`dist/providers/openai-codex.js`, `dist/api/openai-codex-responses.js`, `dist/auth/oauth/openai-codex.js`), `openai-codex` connects to `chatgpt.com:443` (`https://chatgpt.com/backend-api`) and refreshes OAuth at `auth.openai.com:443` (`https://auth.openai.com/oauth/token`). Neither could be verified through Box telemetry because `pi` failed at credential read first.
- **Hooks, extensions, and config under `HOME`:**
  - Host `~/.gentle-shell/config.json`, `~/.gentle-shell/agent/settings.json` (which disables `builtin:codemode`/`builtin:mcp` and configures `npm:pi-web-access`, `npm:pi-btw`, `npm:gentle-engram`), `~/.gentle-shell/agent/extensions/vce-guards.js` (symlink to `~/.claude/hooks/pi-extension/vce-guards.js`), `~/.gentle-shell/agent/mcp.json`, and `~/.gentle-shell/gentle-ai/*` are **not** loaded in the isolated box home.
  - Without host `settings.json`, `pi` emitted a non-fatal warning that bundled `quiet-tools.ts` shadowed `builtin:codemode`, and initialized fresh state under `<box-home>/.gentle-shell/agent/` (`agents/`, `chains/`, `gentle-agents/`, `gentle-ai/`, `models-store.json`) and `<box-home>/.pi/agent/pi-pretty/`.
  - Because `extensions/vce-guards.js` is absent inside Box, a boxed `gentle-shell` would lack VCE client guards and would likewise be restricted to non-client work.

### What would be needed to support `gentle-shell` (and `codex`) in Box

- Add optional `exec` (mapped to `[agent.filesystem].exec`) and/or literal `env` support in `src/config.ts` and `src/box.ts` so script-wrapped CLIs (`gentle-shell`, `pi`) and subcommands can run without version-pinned `command`/`args` overrides.
- Solve `pi`'s `proper-lockfile` `realpath` lock on `auth.json` without granting write access to host `~/.gentle-shell/agent` or `~/.pi/agent` — for example: upstream `pi` supporting a read-only credential mode for `-p` runs, a host-side OAuth/egress credential injection gateway (`[egress.*]` in Box), or an explicitly designed per-run ephemeral credential copy lifecycle if acceptable under the router's threat model.

## 3. Additional finding in `src/box.ts`

- **Telemetry archive path mismatch (fixed):** Strands Box v0.4.0 writes OTLP telemetry to `<box_dir>/private/telemetry/records.jsonl` (a nested `private/` subdirectory inside `box_dir`). `src/box.ts` now reads `join(privateDir, "private/telemetry/records.jsonl")`.

## 4. Follow-up (2026-12-06): `box.exec`, `box.home_links`, `gentle-shell` working in Box, and shell-tool verification

After user authorization (2026-12-06) to grant `gentle-shell` write access to its own login directory (`~/.gentle-shell/agent`) inside Box for non-client work, two generic per-agent `box` settings were added in `src/config.ts` and `src/box.ts`:

- `box.exec`: absolute or `~/`-relative paths of extra executables, interpreters, or executable runtime directories, canonicalized and deduplicated into `[agent.filesystem].exec` (subject to the mandatory deny list and private-state overlap checks).
- `box.home_links`: `~/`-relative directories symlinked into the sandbox `HOME` at the same relative path (using `O_NOFOLLOW` parent traversal), pointing to their canonical host target. The target must be a directory, pass the deny list, and be covered by `read` or `write`.

### 4.1 `gentle-shell` in Box — Working (non-client use only)

Shipped `agents.gentle-shell.box` in `agents.json` (unmodified `"command": "gentle-shell"`):

```json
{
  "network": [
    "chatgpt.com:443",
    "auth.openai.com:443"
  ],
  "read": [
    "~/.gentle-shell"
  ],
  "write": [
    "~/.gentle-shell/agent"
  ],
  "home_links": [
    "~/.gentle-shell/agent"
  ],
  "exec": [
    "/usr/bin/dash",
    "/usr/bin/bash",
    "/usr/bin/env",
    "/usr/bin/git",
    "/usr/bin/node",
    "~/.gentle-shell/runtime"
  ],
  "env": [
    "GENTLE_SHELL_NO_AUTO_SETUP",
    "SHELL"
  ]
}
```

Key findings:

- **Version-independent bundled Node execution:** Strands Box v0.4.0 inspects ELF `DT_NEEDED` shared libraries for individual files in `exec`, not recursively for directories. Granting `"/usr/bin/node"` alongside `"~/.gentle-shell/runtime"` supplies the identical 7 shared libraries (`libdl.so.2`, `libstdc++.so.6`, `libm.so.6`, `libgcc_s.so.1`, `libpthread.so.0`, `libc.so.6`, `ld-linux-x86-64.so.2`) so `~/.gentle-shell/runtime/node-24.21.0/bin/node` runs without version-pinning `agents.json`.
- **Network:** Box telemetry showed `chatgpt.com:443` `websocket:connect` denied (`<default-deny>`), after which `pi` transparently fell back to HTTPS POST (`http:request` to `chatgpt.com:443/backend-api/codex/responses`, permitted) and succeeded. `auth.openai.com:443` remains allowlisted for OAuth refresh.
- **Auto-setup:** works both with `GENTLE_SHELL_NO_AUTO_SETUP=1` forwarded (clean stderr) and unset (non-fatal stderr notice when bundled `gentle-ai` hits `EACCES`, then continues to `OK`).
- **Non-client scope:** host `~/.gentle-shell/agent/extensions/vce-guards.js` symlinks into `~/.claude/hooks/pi-extension/vce-guards.js`, which is outside Box grants and unreachable inside the sandbox.

### 4.2 Shell-tool (`echo ok`) verification via `src/box.ts` (`boxRun`)

Tested by importing `boxRun`, `loadConfig`, and `commandArgs` directly against `agents.json` in fresh `mktemp` workspaces (respecting `ASK_AGENT_DEPTH=1`):

- **Critical Box shim finding:** Strands Box v0.4.0 prepends `<box_dir>/bin` (`bash`, `sh`, `zsh`, `python`, `python3` host-side socket shims) to `PATH`. **Do NOT add `shell:exec` / `fs:read` / `fs:write` permits to `policy.dw`:** verified experimentally that permitting those executes commands on the host side outside the mount namespace (exposing `~/.ssh`). Instead, leave `policy.dw` default-deny for shell/fs actions and forward `SHELL` (`env: ["SHELL"]`, `/bin/bash` -> `/usr/bin/bash`) plus `exec` grants so agents invoke `/bin/bash` directly inside the Linux mount namespace (verified: `/usr/bin/bash` inside Box cannot see `~/.ssh` or `~/clientes`, while `<box_dir>/bin/bash` stays denied).

Observed end-to-end runs through `boxRun()` + `agents.json`:

| Agent | Prompt | Model | Exit | Duration | Observed result |
| --- | --- | --- | --- | --- | --- |
| `gentle-shell` | `Reply with the single word OK` | `openai-codex/gpt-6.2-sol` | `0` | `21917 ms` | `OK` |
| `gentle-shell` | Run `echo ok` via bash tool | `openai-codex/gpt-6.2-sol` | `0` | `25700 ms` | `ok` |
| `claude` | Run `echo ok` via Bash tool (`--allowedTools Bash`) | `haiku` | `0` | `4223 ms` | `ok` (note: `--dangerously-skip-permissions` is rejected by Claude because Box maps the user to UID 0 inside the user namespace; `--allowedTools Bash` works) |
| `agy` | Run `echo ok` via `run_command` | `gemini-4-hydrogen-high` | `0` | `25699 ms` | `run_command` failed in both modes: default sandbox `fork/exec /home/agente/.local/bin/agy: read-only file system` (Box mounts `/proc` read-only, blocking Go's `CLONE_NEWUSER` `uid_map` write); `BypassSandbox: true` `read unix @->@: recvmsg: operation not permitted` (proven directly with Python `socketpair`: Box v0.4.0 seccomp allows `recv` and returns `EPERM` on `recvmsg`). Prompt answers and file tools remain functional. |
| `opencode` | Run `echo ok` via shell tool | `opencode/big-pickle` | `1` | `6671 ms` | Provider returned HTTP 429 `FreeUsageLimitError` (`retryAfterMs: 68008000`) before tool invocation. |
