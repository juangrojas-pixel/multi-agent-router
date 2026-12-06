# Setting up multi-agent-router on another machine

This guide makes a new machine behave like the main one: Claude Code delegates to the other agent CLIs through `ask-agent`. Per-prompt routing comes from `route-hint`, and `route-check` catches turns that ignored a routing directive.

Follow the steps in order. Each step ends with a check.

## 1. Prerequisites

| Tool | Why | Check |
|---|---|---|
| Node.js ≥ 22.18 (24 recommended) | `bin/ask-agent-ts` runs `src/cli.ts` directly | `node --version` |
| `jq`, `perl`, `bash` 5 | hooks and the bash fallback | `jq --version` |
| `rg` (ripgrep) | shell test suites | `rg --version` |
| Claude Code | the orchestrator | `claude --version` |
| Agent CLIs you want to use | executors and advisors | see step 6 |

## 2. Clone

The repository is private, and a GitHub deploy key works for one repository only. On a new machine, either use your personal SSH key or add a new deploy key for that machine. Reusing another machine's deploy key fails with `key already in use`.

```bash
mkdir -p ~/Proyectos && cd ~/Proyectos
git clone git@github.com:juangrojas-pixel/multi-agent-router.git
cd multi-agent-router
```

Check: `git log --oneline -1` prints a commit.

## 3. Put the router on PATH

```bash
mkdir -p ~/.local/bin
ln -sf "$PWD/bin/ask-agent-ts" ~/.local/bin/ask-agent
```

`~/.local/bin` must be on `PATH` (add `export PATH="$HOME/.local/bin:$PATH"` to your shell rc if it is not).

Check: `ask-agent status` lists the agents, each `ready` or `skip: <reason>`.

## 4. Install the Claude Code plugin

The plugin injects the routing guidance and the agent readiness at session start.

```bash
claude plugin marketplace add "$PWD"
claude plugin install multi-agent-router@multi-agent-router
```

In a running session, run `/reload-plugins`.

Check: a new session shows `agents:` with one mark per agent in the status line.

## 5. Wire the two hooks

Add both entries to `~/.claude/settings.json` under `hooks`. Merge them with any hooks already there, and do not replace those arrays. Replace `<REPO>` with the absolute path of the clone.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "matcher": "", "hooks": [ { "type": "command", "command": "<REPO>/bin/route-hint", "timeout": 5 } ] }
    ],
    "Stop": [
      { "matcher": "", "hooks": [ { "type": "command", "command": "<REPO>/bin/route-check", "timeout": 5 } ] }
    ]
  }
}
```

- `route-hint` turns each prompt into a routing directive and logs the decision.
- `route-check` runs at the end of each turn. If a directive was ignored, it holds the turn once and asks Claude to run the directed call or state why it skipped it. Set `routing.enforce` to `log` (record only) or `off` in the private policy file to soften it.

Check: send a prompt such as `que conviene, colas o cron?`. Then `bin/route-hint --stats` shows a `design` line. After the turn, that line ends in `followed N skipped M`.

## 6. Agent CLIs and logins

The router runs each vendor's official CLI with the login you already have in it. It never copies credentials. Install the ones you use and log in once per machine:

| Agent key | CLI | Update command |
|---|---|---|
| `codex` | `pi` | `pi update self` |
| `agy` | `agy` | `agy update` |
| `opencode` | `opencode` | `opencode upgrade` |
| `gentle-shell` | `gentle-shell` | `gentle-shell upgrade` |
| `claude` | `claude` | `claude update` |

An agent you do not install is reported as `skip:` and never chosen. You can also set `"enabled": false` for it in the private policy file.

Check: `ask-agent preflight` shows versions, quotas and usable models for every enabled agent.

### Optional: install Strands Box

For `--backend box` on Linux with AppArmor, download the **v0.4.0** Box release for your architecture from the official [Strands Box releases](https://github.com/strands-agents/box/releases). Verify the archive against the SHA256 digest published for that exact release asset **before** extracting it. In the command below, set `BOX_ARCHIVE` to the downloaded archive and `BOX_SHA256` to that published digest; stop if the check fails.

```bash
printf '%s  %s\n' "${BOX_SHA256:?set the published digest}" "${BOX_ARCHIVE:?set the archive path}" | sha256sum -c -
```

Extract the verified archive into a staging directory. Install its contents under `/opt/strands-box`, preserving the release layout and executable permissions. Verify that `/opt/strands-box/box --version` reports the expected version and that `/opt/strands-box/strands-box-contain-trampoline` exists. Keep the installation root-owned and non-writable by agents.

On hosts where AppArmor restricts unprivileged user namespaces, save this profile as `/etc/apparmor.d/strands-box-trampoline`. It grants `userns` to the Box trampoline without disabling AppArmor system-wide:

```apparmor
abi <abi/4.0>,
include <tunables/global>

profile strands-box-trampoline /opt/strands-box/strands-box-contain-trampoline flags=(unconfined) {
  userns,
  include if exists <local/strands-box-trampoline>
}
```

```bash
sudo apparmor_parser -r /etc/apparmor.d/strands-box-trampoline
```

To revert, stop Box runs and remove `backend: "box"` from your configuration first. Unload and remove the dedicated profile and remove the installation (only if you created both for Box):

```bash
sudo apparmor_parser -R /etc/apparmor.d/strands-box-trampoline
sudo rm -- /etc/apparmor.d/strands-box-trampoline
sudo rm -r -- /opt/strands-box
```

To give a boxed `claude` your skill plugins and let it use tools without a prompt for each one, create its sandbox settings once per machine. Box is the boundary here: the agent can only reach what `agents.claude.box` grants. Skills, `CLAUDE.md` and the plugin cache are already granted read-only by the repository defaults.

```bash
dir=~/.local/share/multi-agent-router/box-home/claude/.claude
mkdir -p "$dir" && chmod 700 "$dir"
cat > "$dir/settings.json" <<EOF
{
  "enabledPlugins": { "apex@oracle-skills": true, "db@oracle-skills": true, "oci@oracle-skills": true },
  "permissions": { "allow": [
    "Read(/$HOME/.claude/plugins/cache/**)", "Read(/$HOME/.claude/skills/**)", "Read(~/.claude/skills/**)",
    "Bash", "Edit", "Write"
  ] }
}
EOF
chmod 600 "$dir/settings.json"
```

List only plugins you have installed. If the sandbox home already has a real `skills` directory (from an earlier boxed run), move it aside first, because the router links `~/.claude/skills` there and refuses to replace a directory.

Check: `ask-agent -a claude -m haiku --backend box -C "$(mktemp -d)" "Invoke the db:db skill and quote its first heading"` answers with the heading.

The uninstall does not remove sandbox homes or telemetry. See [Box backend settings](README.md#box-backend-sandboxed-runs) for their locations.

## 7. Private policy file (optional, per site)

Site-specific rules stay out of the repository: client names, client guards, confirmation protocols and extra routing rules. They live in `~/.config/multi-agent-router/policy.json` (or the path in `ASK_AGENT_POLICY`). That file is merged over `agents.json`.

- To start fresh, copy `tests/fixtures/policy.example.json` and edit it.
- To match the main machine, copy that machine's file yourself (for example with `scp`). It holds site policy, so never commit it.

Check: `ask-agent config | jq '.routing.rules | length'` counts your merged rules.

## 8. Verify

```bash
ask-agent status
ask-agent preflight
bash tests/route-hint.test.sh
bash tests/route-check.test.sh
```

All suites pass and every agent you installed is `ready`. The router is set up.

## Keeping machines in sync

- Code: `git pull` in the clone. The PATH symlink and the hooks point into the clone, so they follow automatically.
- Policy: re-copy `policy.json` when you change it on the main machine.
- Agents: `ask-agent preflight --update` updates outdated agent CLIs.
