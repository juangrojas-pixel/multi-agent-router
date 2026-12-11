import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export type LiveDialog = { match: string; keys: string[] };
export type LiveConfig = { args: string[]; model_args?: string[]; dialogs?: LiveDialog[] };
const boxLists = ["network", "read", "write", "exec", "auth_files", "home_links", "env"] as const;
export type BoxConfig = Partial<Record<typeof boxLists[number], string[]>>;
export const backends = ["hc", "herdr", "live", "box", "subprocess"];
export const boxDestination = /^([a-zA-Z0-9.-]+):(\d{1,5})$/;

export type Agent = {
  enabled?: boolean; command: string; model?: string | null; timeout_seconds?: number;
  extra_args?: string[]; prompt_preamble?: string; fallback?: string[]; quota?: { group: string; min_remaining: number };
  args?: string[]; model_args?: string[]; effort_args?: string[];
  models?: string[]; effort_levels?: string[];
  output?: "text" | "agy-json" | "opencode-events" | "claude-json" | "pi-events";
  backend?: string;
  live?: LiveConfig;
  box?: BoxConfig;
  // Agentic dispatcher (specs/002-agentic-dispatcher/data-model.md).
  list_models?: { cmd: string[]; parse: string; timeout_seconds?: number };
  version_cmd?: string[]; latest_cmd?: string[] | null; update_cmd?: string;
  quota_groups?: Record<string, string>; shares_quota_with?: string;
};
// A role entry is an agent id, or an agent id with its own model and effort.
export type RoleAgent = string | { agent: string; model?: string; effort?: string };
export type Role = { description: string; agents: RoleAgent[]; model?: string; effort?: string; prompt_preamble?: string };
type BenchmarkFile = { file: string; model_column: string; score_column: string };
export type BenchmarkSource = {
  id: string; url: string; parse: string;
  categories?: Record<string, string[]>; tier_bands?: Record<string, number>; api_key?: string;
  files?: Record<string, BenchmarkFile>; score_bands?: Record<string, number>;
};
export type Config = {
  cooldown_seconds?: number; default_tier?: string; tiers?: Record<string, string[]>; agents: Record<string, Agent>;
  roles?: Record<string, Role>; orchestrator?: { agent: string }; routing?: { notes?: string; general?: string; on_none?: string; enforce?: string; rules?: Array<{ role?: string; min_chars?: unknown }> };
  prompt_preamble?: string; backend?: string;
  box_command?: string; box_deny?: string[];
  capability_tiers?: string[]; kinds?: string[]; sizes?: Record<string, number>; cost_ceiling?: number;
  dispatch?: { concurrency?: number }; models?: Record<string, { tier?: Record<string, string> }>;
  model_aliases?: Record<string, string>;
  benchmarks?: { max_age_days?: number; sources?: BenchmarkSource[] };
};

const outputs = ["text", "agy-json", "opencode-events", "claude-json", "pi-events"];
export const listParsers = ["tsv", "lines-first-field", "pi-table"];
export const benchmarkParsers = ["models-dev", "lmarena-hf", "openrouter", "artificial-analysis", "epoch-zip"];

function badCommand(cmd: unknown): boolean {
  return !Array.isArray(cmd) || typeof cmd[0] !== "string" || cmd[0] === "";
}

// Checks the rules of data-model.md and returns the first mistake as "KEY: MESSAGE", or null.
export function validateConfig(config: Config): string | null {
  const backendError = `must be one of ${backends.join(", ")}`;
  if (config.backend !== undefined && !backends.includes(config.backend)) return `backend: ${backendError}`;
  if (config.box_command !== undefined && (typeof config.box_command !== "string" || !config.box_command.trim() || config.box_command.includes("\0"))) {
    return "box_command: must be a non-empty command";
  }
  const denyError = validateBoxList("box_deny", config.box_deny, pathError);
  if (denyError) return denyError;
  const agents = config.agents ?? {};
  for (const [id, agent] of Object.entries(agents)) {
    if (agent.backend !== undefined && !backends.includes(agent.backend)) return `agents.${id}.backend: ${backendError}`;
    if (agent.box !== undefined) {
      const boxError = validateBox(id, agent.box);
      if (boxError) return boxError;
    }
    if (agent.output !== undefined && !outputs.includes(agent.output)) {
      return `agents.${id}.output: unknown output: ${agent.output} (use text, agy-json, opencode-events or claude-json)`;
    }
    if (agent.list_models) {
      if (badCommand(agent.list_models.cmd)) return `agents.${id}.list_models.cmd: must start with a non-empty command`;
      if (!listParsers.includes(agent.list_models.parse)) {
        return `agents.${id}.list_models.parse: unknown parser: ${agent.list_models.parse} (use tsv, lines-first-field or pi-table)`;
      }
    }
    if (agent.version_cmd !== undefined && badCommand(agent.version_cmd)) return `agents.${id}.version_cmd: must start with a non-empty command`;
    if (agent.live !== undefined) {
      const liveError = validateLive(id, agent.live);
      if (liveError) return liveError;
    }
  }
  const dispatcher = validateDispatcher(config);
  if (dispatcher) return dispatcher;
  for (const [name, role] of Object.entries(config.roles ?? {})) {
    if (!role.agents?.length) return `roles.${name}.agents: role has no agents`;
    for (const [index, item] of role.agents.entries()) {
      const key = `roles.${name}.agents[${index}]`;
      const entry = typeof item === "string" ? { agent: item } : item;
      const agent = agents[entry.agent];
      if (!agent) return `${key}: unknown agent: ${entry.agent}`;
      const model = entry.model ?? role.model;
      if (model && agent.models && !agent.models.includes(model)) return `${key}: model ${model} is not in agents.${entry.agent}.models`;
      const effort = entry.effort ?? role.effort;
      if (effort && !agent.effort_levels?.length) return `${key}: agent ${entry.agent} has no effort_levels`;
      if (effort && !agent.effort_levels!.includes(effort)) return `${key}: effort ${effort} is not in agents.${entry.agent}.effort_levels`;
    }
  }
  if (config.orchestrator && !agents[config.orchestrator.agent]) return `orchestrator.agent: unknown agent: ${config.orchestrator.agent}`;
  const onNone = config.routing?.on_none;
  if (onNone !== undefined && !["silent", "guidance"].includes(onNone)) return "routing.on_none: must be one of silent, guidance";
  const enforce = config.routing?.enforce;
  if (enforce !== undefined && !["off", "log", "block"].includes(enforce)) return "routing.enforce: must be one of off, log, block";
  for (const [index, rule] of (config.routing?.rules ?? []).entries()) {
    if (rule.role !== undefined && !config.roles?.[rule.role]) return `routing.rules[${index}].role: unknown role: ${rule.role}`;
    if (rule.min_chars !== undefined && !(Number.isInteger(rule.min_chars) && (rule.min_chars as number) >= 0))
      return `routing.rules[${index}].min_chars: must be a non-negative integer`;
  }
  return null;
}

function validateBoxList(key: string, list: unknown, check: (item: string) => string | null): string | null {
  if (list === undefined) return null;
  if (!Array.isArray(list)) return `${key}: must be an array of strings`;
  for (const [i, item] of list.entries()) {
    const error = typeof item === "string" ? check(item) : "must be a string";
    if (error) return `${key}[${i}]: ${error}`;
  }
  return null;
}

function pathError(item: string): string | null {
  return !item.includes("\0") && (isAbsolute(item) || item.startsWith("~/")) ? null : "must be absolute or start with ~/";
}

function validateBox(id: string, box: unknown): string | null {
  const base = `agents.${id}.box`;
  if (!isObject(box)) return `${base}: must be an object`;
  for (const field of boxLists) {
    const error = validateBoxList(`${base}.${field}`, box[field], (item) => {
      if (field === "network") {
        const port = Number(boxDestination.exec(item)?.[2]);
        return port >= 1 && port <= 65535 ? null : "must be host:port (port 1-65535)";
      }
      if (field === "env") return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(item) ? null : "must be an environment variable name";
      if (field === "auth_files" || field === "home_links") {
        const kind = field === "auth_files" ? "file" : "directory";
        return item.startsWith("~/") && !item.includes("\0") && item.slice(2).split("/").every((part) => part && part !== "." && part !== "..")
          ? null : `must name a ${kind} under ~/`;
      }
      return pathError(item);
    });
    if (error) return error;
  }
  return null;
}

function validateLive(id: string, live: unknown): string | null {
  const base = `agents.${id}.live`;
  if (!isObject(live)) return `${base}: must be an object`;
  if (!Array.isArray(live.args) || live.args.some((item) => typeof item !== "string")) {
    return `${base}.args: must be an array of strings`;
  }
  if (live.model_args !== undefined && (!Array.isArray(live.model_args) || live.model_args.some((item) => typeof item !== "string"))) {
    return `${base}.model_args: must be an array of strings`;
  }
  if (live.dialogs !== undefined) {
    if (!Array.isArray(live.dialogs)) return `${base}.dialogs: must be an array`;
    for (const [index, dialog] of live.dialogs.entries()) {
      const key = `${base}.dialogs[${index}]`;
      if (!isObject(dialog)) return `${key}: must be an object`;
      if (typeof dialog.match !== "string" || !dialog.match.trim()) return `${key}.match: must be a non-empty string`;
      if (!Array.isArray(dialog.keys) || dialog.keys.length === 0 || dialog.keys.some((k) => typeof k !== "string" || !k.trim())) {
        return `${key}.keys: must be a non-empty array of strings`;
      }
    }
  }
  return null;
}

function validateDispatcher(config: Config): string | null {
  const tiers = config.capability_tiers;
  if (tiers !== undefined && (!Array.isArray(tiers) || tiers.length === 0 || new Set(tiers).size !== tiers.length || tiers.some((name) => typeof name !== "string" || !name))) {
    return "capability_tiers: must be a non-empty list of unique names";
  }
  for (const [model, facts] of Object.entries(config.models ?? {})) {
    for (const [kind, tier] of Object.entries(facts.tier ?? {})) {
      if (!config.kinds?.includes(kind)) return `models.${model}.tier.${kind}: unknown kind: ${kind}`;
      if (!tiers?.includes(tier)) return `models.${model}.tier.${kind}: unknown tier: ${tier}`;
    }
  }
  for (const [size, tokens] of Object.entries(config.sizes ?? {})) {
    if (!Number.isInteger(tokens) || tokens <= 0) return `sizes.${size}: must be a positive integer`;
  }
  if (config.cost_ceiling !== undefined && !(typeof config.cost_ceiling === "number" && config.cost_ceiling > 0)) {
    return "cost_ceiling: must be greater than 0";
  }
  const concurrency = config.dispatch?.concurrency;
  if (concurrency !== undefined && !(Number.isInteger(concurrency) && concurrency >= 1)) return "dispatch.concurrency: must be an integer >= 1";
  for (const [index, source] of (config.benchmarks?.sources ?? []).entries()) {
    const key = `benchmarks.sources[${index}]`;
    if (!benchmarkParsers.includes(source.parse)) {
      return `${key}.parse: unknown parser: ${source.parse} (use models-dev, lmarena-hf, openrouter, artificial-analysis or epoch-zip)`;
    }
    if (source.parse === "epoch-zip") {
      if (!isObject(source.files) || !Object.keys(source.files).length) return `${key}.files: must be a non-empty object`;
      for (const [kind, entry] of Object.entries(source.files)) {
        const fileKey = `${key}.files.${kind}`;
        if (!config.kinds?.includes(kind)) return `${fileKey}: unknown kind: ${kind}`;
        if (!isObject(entry)) return `${fileKey}: must be an object`;
        for (const field of ["file", "model_column", "score_column"] as const) {
          if (typeof entry[field] !== "string" || !entry[field].trim()) return `${fileKey}.${field}: must be a non-empty string`;
        }
      }
    }
    if (source.score_bands !== undefined) {
      if (!isObject(source.score_bands)) return `${key}.score_bands: must be an object`;
      for (const [tier, score] of Object.entries(source.score_bands)) {
        if (!tiers?.includes(tier)) return `${key}.score_bands.${tier}: unknown tier: ${tier}`;
        if (!Number.isFinite(score) || score < 0 || score > 1) return `${key}.score_bands.${tier}: must be a number in [0,1]`;
      }
    }
  }
  return null;
}

// The private policy file: site text kept outside the repository, merged over agents.json.
export function policyPath(): string {
  if (process.env.ASK_AGENT_POLICY) return process.env.ASK_AGENT_POLICY;
  const base = process.env.XDG_CONFIG_HOME || join(process.env.HOME || "/tmp", ".config");
  return join(base, "multi-agent-router", "policy.json");
}

// Reads the private policy file; null when it does not exist. Errors name the file.
export function loadPolicy(): { path: string; data: Record<string, unknown> } | null {
  const path = policyPath();
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${path}: ${(error as Error).message}`);
  }
  let data: unknown;
  try { data = JSON.parse(text); } catch (error) { throw new Error(`${path}: ${(error as Error).message}`); }
  if (!isObject(data)) throw new Error(`${path}: not a JSON object`);
  return { path, data };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Objects merge key by key; scalars and arrays from `over` replace those of `base`.
export function mergeConfig<T>(base: T, over: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(over)) {
    out[key] = isObject(value) && isObject(out[key]) ? mergeConfig(out[key], value) : value;
  }
  return out as T;
}

export function configPath(): string { return process.env.ASK_AGENT_CONFIG || resolve(import.meta.dirname, "../agents.json"); }
export function loadConfig(): Config {
  const path = configPath();
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (error) { throw new Error(`${path}: ${(error as Error).message}`); }
  try { return JSON.parse(text) as Config; } catch (error) { throw new Error(`${path}: ${(error as Error).message}`); }
}
