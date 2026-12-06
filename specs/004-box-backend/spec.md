# Feature Specification: Box Backend (sandboxed agent runs)

**Feature Branch**: `main` (repository practice: features land on main)

**Created**: 2026-12-06

**Status**: Draft

**Input**: User description: "si dale, arranca con el backend box" (after approving Strands Box installed at /opt/strands-box with an AppArmor profile, 2026-12-06; proposal: "Si pasa, sumar `--backend box` al router").

Context: agents run today as plain processes with the user's full permissions. Policy (prompt preambles, hooks) is the only barrier between an agent and the user's SSH keys, cloud credentials and client folders. Strands Box gives OS-level isolation: by default no network and no access outside what is granted (verified on this host: network denied, `~/.ssh` and `~/.oci` unreadable).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Run an agent inside a sandbox (Priority: P1)

The user (or the orchestrator) runs an agent with the box backend. The agent works inside the directory given with `-C` (it can read and write there), reaches only the network destinations and home paths its config declares, and returns the same answer, exit code, quota detection, timeout behavior and run record as a plain run.

**Why this priority**: This is the feature: real isolation for executors such as agy and opencode.

**Independent Test**: With a stub agent declared in config and a fake box command, a run with the box backend invokes box with a generated configuration that grants the working directory and the declared paths, and the router records the stub's answer and exit code exactly like a subprocess run.

**Acceptance Scenarios**:

1. **Given** an agent with box settings and `--backend box`, **When** the user runs it with `-C DIR`, **Then** the agent runs inside box with `DIR` readable and writable, and the answer, exit code and run record match a subprocess run of the same stub.
2. **Given** the same run, **When** the agent tries to read a path that was not granted, **Then** the read fails inside the sandbox.
3. **Given** a run that exceeds the agent's timeout, **When** the timeout fires, **Then** the sandboxed process is stopped and the run is reported as timed out, as with a subprocess.

---

### User Story 2 - Never run unsandboxed by accident (Priority: P1)

When the box backend is selected but the sandbox cannot start (box missing, startup error, agent with no box settings), the router does not quietly run the agent without a sandbox. It fails that attempt with a clear message, and the agent fallback order declared in config applies.

**Why this priority**: A sandbox that silently falls back to an unsandboxed run gives false safety, which is worse than no sandbox (constitution VII).

**Independent Test**: Select the box backend with a box command that does not exist, or an agent with no box settings: the attempt fails with a message naming the cause, no agent process runs, and the run history records the failure.

**Acceptance Scenarios**:

1. **Given** the box backend and a missing box command, **When** the user runs an agent, **Then** the attempt fails with `box unavailable` and the configured fallback agent, if any, is tried.
2. **Given** the box backend and an agent without box settings, **When** the user runs it, **Then** the attempt fails naming the missing `agents.<id>.box` settings.

---

### User Story 3 - Declare what each agent may reach (Priority: P2)

The user declares per agent, in config, what the sandbox grants: network destinations, home paths readable, home paths writable, and environment variables passed through. Mistakes in these settings are caught by config validation before any agent starts.

**Why this priority**: Each CLI needs different hosts and state folders; the declaration must live in config (constitution II), not in code.

**Independent Test**: Invalid box settings (wrong types, relative paths, a granted path inside a forbidden area) stop every command with exit 2 naming the key.

**Acceptance Scenarios**:

1. **Given** box settings with a non-list `read`, **When** any command runs, **Then** it exits 2 with a message naming `agents.<id>.box.read`.
2. **Given** valid settings for opencode and agy shipped in the repository defaults, **When** the user runs each with the box backend, **Then** each answers a one-line prompt.

---

### Edge Cases

- The working directory itself sits inside a sensitive area (for example under `~/.ssh`): the run is refused.
- The agent writes temporary files: a private temporary directory is granted for the run and removed afterwards.
- Box's own notices on standard error must not be mistaken for the agent's answer or for quota errors.
- Two runs in parallel each get their own generated configuration and state directory.
- Changed-files detection keeps working: writes inside the working directory are visible to the router after the run.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The router MUST accept `box` as a backend value in the `--backend` flag, `agents.<id>.backend` and the global `backend`, with the existing precedence.
- **FR-002**: A box run MUST generate a fresh sandbox configuration per run that grants: read/write on the `-C` working directory, a persistent per-agent sandbox home (box itself provides a private temporary directory), and exactly the agent's declared network destinations, readable paths, writable paths and passed environment variables; nothing else.
- **FR-003**: A box run MUST return stdout, stderr, exit code and timeout behavior equivalent to a subprocess run, so answer parsing, quota detection and the run record are unchanged.
- **FR-004**: When the sandbox cannot be started, the router MUST NOT run the agent outside it; the attempt fails with a message naming the cause and the configured agent fallback applies.
- **FR-005**: Config MUST offer per-agent box settings and a box command path (default `/opt/strands-box/box`); invalid settings MUST stop every command with exit 2 naming the key.
- **FR-006**: The router MUST refuse a box run whose working directory or any granted path falls inside a configured deny list (default: `~/.ssh`, `~/.oci`, `~/.aws`, `~/.gnupg`, `~/clientes`).
- **FR-007**: Generated configurations and the private temporary directory MUST be removed after the run, except box's own telemetry file which stays in the router state directory for inspection.
- **FR-008**: Repository defaults MUST ship working box settings for `opencode` and `agy`, derived from the recorded experiments in `research-box.md`.
- **FR-009**: README and SETUP.md MUST document the backend, its settings, the AppArmor prerequisite and how to revert it.

### Key Entities

- **Box settings (per agent)**: network destinations, readable home paths, writable home paths, passed environment variable names.
- **Box run**: generated configuration, private temporary directory, state directory, working directory.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: opencode and agy each answer a one-line prompt under the box backend on this host.
- **SC-002**: Under the box backend, an agent cannot read `~/.ssh`, `~/.oci` or `~/clientes`, cannot reach undeclared network destinations, and cannot write outside its working directory and declared paths (checked by a probe run).
- **SC-003**: No run ever executes an agent unsandboxed when the box backend is selected (zero silent fallbacks in tests).
- **SC-004**: All existing test suites stay green.

## Assumptions

- Box is installed at `/opt/strands-box` with its AppArmor profile (done 2026-12-06 on this host); other machines follow SETUP.md.
- The box backend is opt-in: defaults do not change for existing users; the user chooses which agents use it.
- Client-server work keeps going through Claude or gentle-shell as today; the box backend is aimed at executors that should never reach client servers (agy, opencode).
- Interactive backends (`live`, `hc`, `herdr`) are not combined with box in this feature.
- Out of scope: box's credential-injection gateway (agents keep using their own CLI logins, constitution I), MCP policy, and macOS.
