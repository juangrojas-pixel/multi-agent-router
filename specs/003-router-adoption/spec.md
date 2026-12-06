# Feature Specification: Router Adoption Enforcement

**Feature Branch**: `main` (repository practice: features land on main)

**Created**: 2026-12-06

**Status**: Draft

**Input**: User description: "quiero mejorar el multi-agent-router siento que a veces no se utiliza si no lo digo yo implicitamente" / "si dale, hazlo todo ... para complementar haz un .md en github que tambien haga lo mismo este mi agent-router en diferentes maquinas mias"

Measured problem (2026-12-06): the per-prompt router hint emitted 465 delegation directives across 1774 prompts, while the run history holds only 88 delegated runs. Directives exist but the orchestrator mostly ignores them, and nothing records whether a directive was followed.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ignored directives are caught (Priority: P1)

The user works with the orchestrator. A prompt matches a routing rule and the hint directs the orchestrator to delegate. If the orchestrator ends its turn without running the directed delegation, the turn is held once and the orchestrator is told which call was directed; it must run it or state its skip reason in one line before the turn ends.

**Why this priority**: This is the root cause the user feels: delegation only happens when they ask for it.

**Independent Test**: Feed the end-of-turn check a session whose last decision directs `gentle-shell` and a turn transcript with no delegated run; it holds the turn with a reason naming the call. With a transcript that contains the delegated run, it lets the turn end.

**Acceptance Scenarios**:

1. **Given** a directive for this session and a turn without a delegated run, **When** the turn ends with enforcement set to block, **Then** the turn is held once with a reason that names the directed call and asks to run it or state the skip reason in one line.
2. **Given** the same turn was already held once, **When** the turn ends again, **Then** it is let through and the outcome is recorded as skipped.
3. **Given** a directive and a turn that ran the delegation, **When** the turn ends, **Then** it is let through and the outcome is recorded as followed.
4. **Given** the last decision for this session carried no directive (inline rule, cooldown, or no match), **When** the turn ends, **Then** nothing is held and nothing is recorded.
5. **Given** enforcement set to log, **When** a directive was not followed, **Then** the outcome is recorded and the turn is not held. **Given** enforcement set to off, **Then** nothing is checked.

---

### User Story 2 - Conversion is visible (Priority: P2)

The user wants to know whether the router is actually used. The existing stats view shows, per rule, how many directives were issued, how many were followed, and how many were skipped.

**Why this priority**: Without a measure, the user cannot tell whether the fix works.

**Independent Test**: With a decisions log and an outcomes log in a scratch state directory, the stats view prints directives, followed and skipped per rule.

**Acceptance Scenarios**:

1. **Given** decisions and recorded outcomes, **When** the user runs the stats view, **Then** each rule shows its decision count plus followed and skipped counts where outcomes exist.
2. **Given** no outcomes recorded yet, **When** the user runs the stats view, **Then** it still prints the decision counts as today.

---

### User Story 3 - Less noise on unmatched prompts (Priority: P2)

Prompts that match no rule no longer receive the long generic guidance each time, since the session start already injects it. The user can switch the old behavior back on in config.

**Why this priority**: 1136 of 1774 prompts received the same long text; repeated noise teaches the orchestrator to ignore the hint.

**Independent Test**: Run the hint with an unmatched prompt: with the default config it prints nothing; with the guidance option set it prints the guidance as today.

**Acceptance Scenarios**:

1. **Given** default config, **When** a prompt matches no rule, **Then** the hint injects nothing and still logs the decision.
2. **Given** the config option set to guidance, **When** a prompt matches no rule, **Then** the hint injects the guidance as before.

---

### User Story 4 - Same setup on every machine (Priority: P3)

The user owns several machines. A setup guide in the repository explains how to install the router on another machine so it behaves the same: clone, dependencies, PATH, plugin, hook wiring, private policy file, and agent CLI logins.

**Why this priority**: The router is the user's own project and they want it everywhere.

**Independent Test**: Follow the guide on a clean checkout: every command it lists exists in the repository or in the agent CLIs, and the verification step it gives reports the router ready.

**Acceptance Scenarios**:

1. **Given** a machine with none of the setup, **When** the user follows the guide in order, **Then** the hint and the end-of-turn check are wired and `ask-agent status` runs.

---

### Edge Cases

- The hook input carries no session identifier: the decision is still logged without it, and the end-of-turn check does nothing for that session.
- The transcript path is missing or unreadable: the check lets the turn end and records nothing.
- Several prompts in the same session: only the decision of the latest prompt counts for the current turn.
- The delegated run happens through a background shell command: any shell call in the turn whose command runs the router counts as followed.
- The decisions log is missing or empty: the check does nothing.
- Any internal error in the check: the turn ends normally; the check must never trap the user.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The hint MUST record the session identifier from its input with each decision, when present.
- **FR-002**: The hint MUST inject nothing for prompts that match no rule, unless config selects the guidance behavior; the decision is logged either way.
- **FR-003**: Config MUST offer the unmatched-prompt behavior with values `silent` (default) and `guidance`, and enforcement with values `off`, `log`, `block` (default `block`); invalid values MUST be rejected by the existing config validation naming the key.
- **FR-004**: A new end-of-turn check MUST find the latest decision for the ending session and, when it carried a directive, determine whether the turn contains a shell call that runs the router.
- **FR-005**: The check MUST record one outcome per directed turn (followed or skipped) with time, session, rule and target, in the router state directory; under `off` it records nothing.
- **FR-006**: Under `block`, when the directive was not followed and the turn has not already been held, the check MUST hold the turn once with a reason naming the directed call and asking to run it or state the skip reason in one line.
- **FR-007**: The check MUST never hold a turn twice in a row and MUST let the turn end on any error.
- **FR-008**: The stats view MUST show followed and skipped counts per rule next to the decision counts.
- **FR-009**: The README MUST document the new options, the check and the stats; a setup guide MUST explain installing the router on another machine, including the hook wiring for both hooks.

### Key Entities

- **Decision**: one per prompt; time, rule, target agent or role, cooldown flag, prompt length, session identifier.
- **Outcome**: one per directed turn; time, session, rule, target, followed or skipped.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Every directed turn produces exactly one recorded outcome.
- **SC-002**: The user can read the share of followed directives per rule with one command.
- **SC-003**: Unmatched prompts receive no injected text under the default config.
- **SC-004**: A second machine reaches a working router by following only the setup guide.

## Assumptions

- The orchestrator runtime passes a session identifier, a transcript path and a "stop already held" flag to end-of-turn hooks, and accepts a block decision with a reason.
- A delegated run is any shell call in the turn whose command invokes `ask-agent` or `ask-agent-ts`.
- The guidance stays available through the session-start injection, so silencing it per prompt loses no information.
- Wiring the check into the user's settings on this machine is part of the change; other machines follow the guide.
- Out of scope: the sandbox backend (evaluated 2026-12-06, blocked without root) and changes to which rules exist.
