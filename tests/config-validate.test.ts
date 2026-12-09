import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fixture, runCli, scratchConfig } from "./fixtures/helpers.ts";

function agent(extra: object = {}): object {
  return { enabled: true, command: fixture("stub-ok"), timeout_seconds: 1, args: ["{prompt}"], output: "text", ...extra };
}

function base(extra: object): object {
  return {
    default_tier: "execute",
    tiers: { execute: ["one"] },
    agents: {
      one: agent({ models: ["m1", "m2"], effort_args: ["--e", "{effort}"], effort_levels: ["low", "high"] }),
      plain: agent(),
    },
    ...extra,
  };
}

const cases: Array<[string, object, string]> = [
  ["role with no agents", { roles: { coder: { description: "d", agents: [] } } },
    "config: roles.coder.agents: role has no agents"],
  ["entry naming an unknown agent", { roles: { coder: { description: "d", agents: ["one", "ghost"] } } },
    "config: roles.coder.agents[1]: unknown agent: ghost"],
  ["model not in the agent's models", { roles: { coder: { description: "d", agents: [{ agent: "one", model: "m9" }] } } },
    "config: roles.coder.agents[0]: model m9 is not in agents.one.models"],
  ["role default model not in the agent's models", { roles: { coder: { description: "d", agents: ["one"], model: "m9" } } },
    "config: roles.coder.agents[0]: model m9 is not in agents.one.models"],
  ["effort on an agent with no effort_levels", { roles: { coder: { description: "d", agents: ["plain"], effort: "high" } } },
    "config: roles.coder.agents[0]: agent plain has no effort_levels"],
  ["effort level not in effort_levels", { roles: { coder: { description: "d", agents: [{ agent: "one", effort: "max" }] } } },
    "config: roles.coder.agents[0]: effort max is not in agents.one.effort_levels"],
  ["unknown orchestrator agent", { orchestrator: { agent: "ghost" } },
    "config: orchestrator.agent: unknown agent: ghost"],
  ["unknown routing rule role", { roles: { coder: { description: "d", agents: ["one"] } }, routing: { rules: [{ id: "a" }, { id: "b", role: "ghost" }] } },
    "config: routing.rules[1].role: unknown role: ghost"],
  // Router adoption keys (specs/003-router-adoption/data-model.md).
  ["unknown routing.on_none value", { routing: { on_none: "loud" } },
    "config: routing.on_none: must be one of silent, guidance"],
  ["unknown routing.enforce value", { routing: { enforce: "always" } },
    "config: routing.enforce: must be one of off, log, block"],
  ["routing rule min_chars given as a string", { routing: { rules: [{ id: "a", min_chars: "30" }] } },
    "config: routing.rules[0].min_chars: must be a non-negative integer"],
  ["routing rule min_chars negative", { routing: { rules: [{ id: "a", min_chars: -1 }] } },
    "config: routing.rules[0].min_chars: must be a non-negative integer"],
  // Agentic dispatcher keys (specs/002-agentic-dispatcher/data-model.md).
  ["empty capability tiers", { capability_tiers: [] },
    "config: capability_tiers: must be a non-empty list of unique names"],
  ["duplicate capability tier", { capability_tiers: ["light", "light"] },
    "config: capability_tiers: must be a non-empty list of unique names"],
  ["empty capability tier name", { capability_tiers: ["light", ""] },
    "config: capability_tiers: must be a non-empty list of unique names"],
  ["model tier not in capability_tiers", { capability_tiers: ["light", "strong"], kinds: ["code"], models: { m1: { tier: { code: "ultra" } } } },
    "config: models.m1.tier.code: unknown tier: ultra"],
  ["model tier kind not in kinds", { capability_tiers: ["light"], kinds: ["code"], models: { m1: { tier: { poetry: "light" } } } },
    "config: models.m1.tier.poetry: unknown kind: poetry"],
  ["size not a positive integer", { sizes: { s: 0 } },
    "config: sizes.s: must be a positive integer"],
  ["cost ceiling not positive", { cost_ceiling: 0 },
    "config: cost_ceiling: must be greater than 0"],
  ["dispatch concurrency below 1", { dispatch: { concurrency: 0 } },
    "config: dispatch.concurrency: must be an integer >= 1"],
  ["unknown benchmark parser", { benchmarks: { sources: [{ id: "x", url: "file:///x", parse: "csv" }] } },
    "config: benchmarks.sources[0].parse: unknown parser: csv (use models-dev, lmarena-hf, openrouter, artificial-analysis or epoch-zip)"],
];

const epochFile = { file: "x.csv", model_column: "Model", score_column: "Score" };
const epochCases: Array<[string, object, string]> = [
  ["missing files", { files: undefined }, "files: must be a non-empty object"],
  ["unknown kind", { files: { typo: epochFile } }, "files.typo: unknown kind: typo"],
  ...["file", "model_column", "score_column"].map((field): [string, object, string] =>
    [`empty ${field}`, { files: { code: { ...epochFile, [field]: " " } } }, `files.code.${field}: must be a non-empty string`]),
  ["unknown band", { score_bands: { wrong: 0.5 } }, "score_bands.wrong: unknown tier: wrong"],
  ["high band threshold", { score_bands: { strong: 1.01 } }, "score_bands.strong: must be a number in [0,1]"],
  ["low band threshold", { score_bands: { strong: -0.01 } }, "score_bands.strong: must be a number in [0,1]"],
];
for (const [name, fields, error] of epochCases) {
  test(`Epoch config rejects ${name}`, (t) => {
    const s = scratchConfig(base({ kinds: ["code"], capability_tiers: ["light", "strong"], benchmarks: { sources: [
      { id: "epoch", url: "file:///x", parse: "epoch-zip", files: { code: epochFile }, ...fields },
    ] } }));
    t.after(() => rmSync(s.root, { recursive: true, force: true }));
    const result = runCli(["catalog", "--refresh"], s.env);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `[ask-agent] config: benchmarks.sources[0].${error}\n`);
    assert.equal(existsSync(join(s.env.XDG_CACHE_HOME!, "multi-agent-router", "benchmarks.json")), false);
  });
}

const agentCases: Array<[string, object, string]> = [
  ["unknown list_models parser", { list_models: { cmd: ["x"], parse: "xml" } },
    "config: agents.plain.list_models.parse: unknown parser: xml (use tsv, lines-first-field or pi-table)"],
  ["empty list_models command", { list_models: { cmd: [], parse: "tsv" } },
    "config: agents.plain.list_models.cmd: must start with a non-empty command"],
  ["empty version_cmd", { version_cmd: [""] },
    "config: agents.plain.version_cmd: must start with a non-empty command"],
  ["non-object live config", { live: "yes" },
    "config: agents.plain.live: must be an object"],
  ["missing live.args", { live: {} },
    "config: agents.plain.live.args: must be an array of strings"],
  ["non-string item in live.args", { live: { args: [123] } },
    "config: agents.plain.live.args: must be an array of strings"],
  ["non-string item in live.model_args", { live: { args: [], model_args: [42] } },
    "config: agents.plain.live.model_args: must be an array of strings"],
  ["non-array live.dialogs", { live: { args: [], dialogs: "bad" } },
    "config: agents.plain.live.dialogs: must be an array"],
  ["empty live dialog match", { live: { args: [], dialogs: [{ match: " ", keys: ["enter"] }] } },
    "config: agents.plain.live.dialogs[0].match: must be a non-empty string"],
  ["empty live dialog keys", { live: { args: [], dialogs: [{ match: "Trust?", keys: [] }] } },
    "config: agents.plain.live.dialogs[0].keys: must be a non-empty array of strings"],
  ["blank key in live dialog keys", { live: { args: [], dialogs: [{ match: "Trust?", keys: [" "] }] } },
    "config: agents.plain.live.dialogs[0].keys: must be a non-empty array of strings"],
];

for (const [name, extra, message] of agentCases) {
  test(`${name} stops every command before any agent starts`, () => {
    const config = base({}) as { agents: Record<string, Record<string, unknown>> };
    Object.assign(config.agents.plain, extra);
    const s = scratchConfig(config);
    const result = runCli(["-a", "one", "hello"], s.env);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `[ask-agent] ${message}\n`);
  });
}

test("valid dispatcher keys are accepted", () => {
  const config = base({
    capability_tiers: ["light", "standard", "strong", "frontier"], kinds: ["code", "writing"],
    sizes: { s: 20000, m: 80000 }, cost_ceiling: 5, dispatch: { concurrency: 3 },
    models: { m1: { tier: { code: "strong" } } }, model_aliases: { m1: "m-one" },
    benchmarks: { max_age_days: 7, sources: [{ id: "md", url: "file:///x", parse: "models-dev" }] },
  }) as { agents: Record<string, Record<string, unknown>> };
  Object.assign(config.agents.plain, {
    list_models: { cmd: ["x", "models"], parse: "tsv" },
    version_cmd: ["x", "--version"],
    quota_groups: { "*": "G" },
    live: { args: ["{model_args}"], model_args: ["--model", "{model}"], dialogs: [{ match: "Trust this folder?", keys: ["enter"] }] },
  });
  const s = scratchConfig(config);
  const result = runCli(["-a", "one", "hello"], s.env);
  assert.equal(result.status, 0, result.stderr);
});

for (const [name, extra, message] of cases) {
  test(`${name} stops every command before any agent starts`, () => {
    const s = scratchConfig(base(extra));
    for (const args of [["-a", "one", "hello"], ["roles"], ["status"]]) {
      const result = runCli(args, s.env);
      assert.equal(result.status, 2, `${args.join(" ")}`);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `[ask-agent] ${message}\n`);
    }
    assert.equal(existsSync(join(s.root, "cache", "multi-agent-router", "runs.jsonl")), false);
  });
}

test("unknown output parser stops every command", () => {
  const config = base({}) as { agents: Record<string, Record<string, unknown>> };
  config.agents.plain.output = "xml";
  const s = scratchConfig(config);
  const result = runCli(["-a", "one", "hello"], s.env);
  assert.equal(result.status, 2);
  assert.equal(result.stderr, "[ask-agent] config: agents.plain.output: unknown output: xml (use text, agy-json, opencode-events or claude-json)\n");
});

test("a duplicate agent in a role is not an error and is tried once", () => {
  const s = scratchConfig(base({ roles: { coder: { description: "d", agents: ["one", "one"] } } }));
  const result = runCli(["roles"], s.env);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.split("\n").filter(Boolean).length, 1);
});

test("a valid role with effort and model passes validation and runs", () => {
  const s = scratchConfig(base({ roles: { coder: { description: "d", agents: [{ agent: "one", model: "m2", effort: "low" }] } } }));
  const result = runCli(["-r", "coder", "hello"], s.env);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "hello\n");
});

for (const [extra, key, message] of [
  [{ box: [] }, "box", "must be an object"],
  [{ box: { read: "~/sample" } }, "box.read", "must be an array of strings"],
  [{ box: { read: [9] } }, "box.read[0]", "must be a string"],
  [{ box: { network: ["example.com"] } }, "box.network[0]", "must be host:port (port 1-65535)"],
  [{ box: { network: ["h:70000"] } }, "box.network[0]", "must be host:port (port 1-65535)"],
  [{ box: { write: ["relative"] } }, "box.write[0]", "must be absolute or start with ~/"],
  [{ box: { exec: "/usr/bin/bash" } }, "box.exec", "must be an array of strings"],
  [{ box: { exec: [9] } }, "box.exec[0]", "must be a string"],
  [{ box: { exec: ["relative"] } }, "box.exec[0]", "must be absolute or start with ~/"],
  [{ box: { auth_files: ["/sample"] } }, "box.auth_files[0]", "must name a file under ~/"],
  [{ box: { home_links: "~/.state" } }, "box.home_links", "must be an array of strings"],
  [{ box: { home_links: ["/sample"] } }, "box.home_links[0]", "must name a directory under ~/"],
  [{ box: { home_links: ["~/a/../b"] } }, "box.home_links[0]", "must name a directory under ~/"],
  [{ box: { home_links: ["~/dir/"] } }, "box.home_links[0]", "must name a directory under ~/"],
  [{ backend: "bogus" }, "backend", "must be one of hc, herdr, live, box, subprocess"],
] as const) {
  test(`box config rejects ${key}: ${JSON.stringify(extra)}`, () => {
    const { env } = scratchConfig(base({ agents: { one: agent(extra) } }));
    assert.deepEqual(runCli(["config"], env), { status: 2, stdout: "", stderr: `[ask-agent] config: agents.one.${key}: ${message}\n` });
    assert.equal(existsSync(join(env.XDG_CACHE_HOME!, "multi-agent-router/runs.jsonl")), false);
  });
}

test("box is valid globally and per agent", () => {
  const config = base({
    backend: "box",
    agents: { one: agent({ backend: "box", box: { exec: ["/usr/bin/bash", "~/.local/bin/tool"], home_links: ["~/.agent/state"] } }) },
  });
  const { env } = scratchConfig(config);
  assert.deepEqual(runCli(["config"], env), { status: 0, stdout: `${JSON.stringify(config, null, 2)}\n`, stderr: "" });
  assert.equal(existsSync(join(env.XDG_CACHE_HOME!, "multi-agent-router/runs.jsonl")), false);
});
