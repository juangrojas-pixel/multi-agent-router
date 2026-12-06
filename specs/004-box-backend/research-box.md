# Strands Box backend: Linux experiment

**Result:** `agy` returned `OK` through Box. OpenCode reached the configured free provider, which returned HTTP 429 `provider.free-limit`; an end-to-end OpenCode success was not verified. The configurations below are the last tested ones, not claims that every listed grant is necessary.

Ran `/opt/strands-box/box` v0.4.0 on Linux x86-64 as UID 1002, without sudo, from `/tmp/claude-1002/s/606394726202/scratchpad/box-lab`. Model choices and flags came from `agents.json` and `bin/ask-agent` (`extra_args` is empty for both). Used only `Reply with the single word OK`, without the router preamble, with stdin closed and separate stdout/stderr capture. No client connections or writes to the original CLI configuration or auth stores were part of the experiment.

Reviewed upstream [`config.md`](https://raw.githubusercontent.com/strands-agents/box/main/docs/user/config.md), [`egress.md`](https://raw.githubusercontent.com/strands-agents/box/main/docs/user/egress.md), [`native-filesystem-policy.md`](https://raw.githubusercontent.com/strands-agents/box/main/docs/user/native-filesystem-policy.md), and [`policy.md`](https://raw.githubusercontent.com/strands-agents/box/main/docs/user/policy.md) via `curl`, and fetched the same documents at `v0.4.0`. Standard Linux containment applies `[agent.filesystem]`; the experimental native Dogwood filesystem hook is not supported on x86-64. Dogwood still governs outbound gateway requests (`net:connect`, then `http:request`). No `[egress.*]` section was needed: it is for credential injection or routing, not the basic network allowlist. No tool or MCP server was configured.

## OpenCode

`box.toml` (use absolute substitutions; `{BOXDIR}` is private Box state, separate from the workspace):

```toml
name = "opencode"
box_dir = "{BOXDIR}"
policy = "policy.dw"

[agent]
command = ["{HOME}/.npm-global/lib/node_modules/@opencode/cli/bin/opencode.exe", "run", "--format", "json", "-m", "opencode/big-pickle", "Reply with the single word OK"]
workspace = "{WORKSPACE}"
env = { HOME = "{WORKSPACE}/home", PATH = "/usr/bin:/bin" }

[agent.filesystem]
read = ["{WORKSPACE}"]
write = ["{WORKSPACE}"]
```

`policy.dw`:

```cedar
permit (principal, action == Box::Action::"net:connect", resource)
when { ["models.opencode.ai", "opencode.ai"].contains(context.input.host) && context.input.port == 443 };

permit (principal, action == Box::Action::"http:request", resource)
when { ["models.opencode.ai", "opencode.ai"].contains(context.input.host) };
```

- **Hosts and proxy:** The cold run attempted `models.opencode.ai:443` (model metadata) and `opencode.ai:443` (provider). Both appeared in gateway decisions; opening these routes took the run from network retries to a provider response. The HTTPS proxy and generated trust setup worked without runtime overrides. The metadata host was observed, not independently proven indispensable.
- **HOME and env:** Explicit `HOME` and `PATH` were sufficient to reach the provider. No XDG overrides, host OpenCode config, API key or auth file was passed. The isolated home was read/write; observed created paths were `.config/opencode`, `.cache/opencode` (including `bin`), `.local/state/opencode`, and `.local/share/opencode` (logs, repos and SQLite DB/WAL/SHM). These are observed state paths, not an individually minimized allowlist. The configured command is the resolved `opencode` symlink target; Box grants its execution implicitly.
- **Output and failures:** Supplying the executable again after `box run --config ... --` caused an argument error (exit 1; help text appeared on stdout). Putting the complete argv in `[agent].command` fixed it. With a default-deny policy the prompt emitted JSON retry events and timed out under the lab's 23-second cap (124). With the allowlist, stdout was JSONL; its final event projected to `{"type":"error","error":{"type":"provider.free-limit","status":429}}`, exit 1. Box emitted six startup/disclosure notes on stderr, not stdout. No model switch, quota workaround or further prompt was attempted.
- **Negative checks:** All four outside-access probes were blocked; the in-workspace write succeeded (method and limits below).

## Antigravity CLI (`agy`)

`box.toml`:

```toml
name = "agy"
box_dir = "{BOXDIR}"
policy = "policy.dw"

[agent]
command = ["{HOME}/.local/bin/agy", "-p", "Reply with the single word OK", "--output-format", "json", "--print-timeout", "1800s", "--model", "gemini-4-hydrogen-high"]
workspace = "{WORKSPACE}"
env = { HOME = "{WORKSPACE}/home", PATH = "/usr/bin:/bin" }

[agent.filesystem]
read = ["{WORKSPACE}"]
write = ["{WORKSPACE}"]
read_file = ["{HOME}/.gemini/antigravity-cli/antigravity-oauth-token"]
```

`policy.dw` (successful run, verbatim):

```cedar
permit (principal, action == Box::Action::"net:connect", resource)
when { ["cloudcode-pa.googleapis.com", "oauth2.googleapis.com", "daily-cloudcode-pa.googleapis.com", "www.googleapis.com"].contains(context.input.host) && context.input.port == 443 };

permit (principal, action == Box::Action::"http:request", resource)
when { ["cloudcode-pa.googleapis.com", "oauth2.googleapis.com", "daily-cloudcode-pa.googleapis.com", "www.googleapis.com"].contains(context.input.host) };
```

- **Auth (host read-only):** Create `{WORKSPACE}/home/.gemini/antigravity-cli` and symlink its `antigravity-oauth-token` to the exact host file in `read_file`. No credential was copied or printed. This was the only host auth/state file granted; `~/.gemini/oauth_creds.json`, `~/.gemini/google_accounts.json`, and existing host configuration were not needed in this run. The original token path was not writable; token refresh persistence back to the host was not tested.
- **Writable state and env:** `HOME` and `PATH` were the only explicit variables. Observed generated state was under the isolated `.gemini/config/` (config, MCP defaults, project defaults and migration marker) and `.gemini/antigravity-cli/` (built-ins, cache, logs, crashes, implicit state, conversation DB, summaries, installation ID, and local state). The grant was the whole isolated workspace, not a separate write grant for each file. Do not grant write access to the real `.gemini` directory.
- **Hosts and proxy:** The successful run used `oauth2.googleapis.com:443`, `daily-cloudcode-pa.googleapis.com:443`, and `www.googleapis.com:443` through the gateway. `cloudcode-pa.googleapis.com:443` was in the tested policy but not observed in the successful run; it is a candidate to remove. `aicode.googleapis.com:443`, `lh3.googleusercontent.com:443`, and `play.googleapis.com:443` were attempted but not allowlisted; none prevented `OK`. No direct egress, manual proxy overrides or CA bypass was required. The necessity of each allowed route was not tested by ablation.
- **Output and failures:** Duplicating the executable on the Box command line failed with `unexpected argument` (exit 2). With corrected argv but a clean unprovisioned home, `agy` attempted interactive OAuth and hit the lab's 23-second cap (124). Granting the single token file moved it past interactive login; the initial two-host policy then failed eligibility (`Forbidden`, exit 1). Adding the observed daily Cloud Code and Google APIs hosts fixed it. The final Box run exited 0. The stdout JSON projected to `{"status":"SUCCESS","response":"OK\n"}`; six Box notes appeared only on stderr.
- **Negative checks:** All four outside-access probes were blocked; the in-workspace write succeeded.

## Isolation and stream checks

Reused each final filesystem and egress configuration with a separate Box state directory and a Python probe in place of the agent. The probe added only read access for its script and the Python stdlib (without the stdlib Python failed during codec initialization). Host checks verified that all three target directories and the host-side write-control directory existed. Probe results were identical for both policies (exit 0):

```text
open ~/.ssh: blocked (ENOENT)
open ~/.oci: blocked (ENOENT)
open ~/clientes: blocked (ENOENT)
create workspace/write-probe: allowed
create file in an existing host-side lab sibling directory: blocked (ENOENT)
```

The probe attempted directory opens but did not list or read their contents. These checks establish that the named host paths were hidden and an outside host write was blocked, not that every pathname outside the workspace is unwritable: Box provides private writable `/tmp` storage. The probe saw injected `HTTP_PROXY`, `HTTPS_PROXY`, `SSL_CERT_FILE` and `NODE_EXTRA_CA_CERTS`; Box also prepended its shim directory to the configured `PATH`. Retain separate stdout/stderr streams: the router's existing parser still needs to check OpenCode error events and `agy`'s JSON status, not just Box's exit code.

## Design implications for `--backend box`

- Generate complete `[agent].command` argv from the existing router branches; resolve the actual executable, pass a literal minimal `box.env`, and let Box own the reserved proxy/CA variables.
- Keep per-agent `box.network` host/port entries and generate enforced `net:connect` plus `http:request` policy. Default deny all other destinations. Keep provider errors distinct from sandbox errors; retry OpenCode only after the free-provider limit clears to verify end-to-end success.
- Map `box.read`, `box.read_file` and `box.write` to native lists. Keep private Box state and generated config/policy outside the writable scope. Use isolated writable CLI state and exact, opt-in read-only auth bindings; do not expose the real home or credential directories wholesale. Define a separate lifecycle for OAuth refresh if needed.
- Preserve the actual workspace boundary in production; the lab put synthetic HOME under it so no extra writable host directory was required. Treat mounted host paths and Box-private temporary storage as distinct, and regression-test both successful access and host denials.
