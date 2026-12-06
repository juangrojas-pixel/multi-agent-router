import { accessSync, closeSync, constants, lstatSync, mkdirSync, openSync, mkdtempSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { agentEnv } from "./agents.ts";
import { boxDestination, type Config } from "./config.ts";
import type { ProcessResult } from "./hc.ts";
import { stateDir } from "./state.ts";

type Launcher = (command: string, args: string[], timeout: number) => Promise<ProcessResult & { spawnError?: string }>;
const defaultDeny = ["~/.ssh", "~/.oci", "~/.aws", "~/.gnupg", "~/clientes"];
const contains = (parent: string, path: string) => path === parent || path.startsWith(parent.endsWith(sep) ? parent : parent + sep);
const overlaps = (a: string, b: string) => contains(a, b) || contains(b, a);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

// Resolve existing ancestors even when the final path (e.g. a deny entry) does not exist.
function canonical(path: string): string {
  try {
    lstatSync(path);
  } catch (error) {
    if (!missing(error) || dirname(path) === path) throw error;
    return join(canonical(dirname(path)), basename(path));
  }
  return realpathSync(path);
}

function executable(command: string, path: string | undefined): string | undefined {
  const candidates = command.includes("/") ? [resolve(command)] : (path ?? "/usr/bin:/bin").split(delimiter).map((dir) => resolve(dir, command));
  return candidates.flatMap((candidate) => {
    try {
      const real = realpathSync(candidate);
      if (!statSync(real).isFile()) return [];
      accessSync(real, constants.X_OK);
      return [real];
    } catch { return []; }
  })[0];
}

// TOML basic strings use JSON escapes, except DEL must also be escaped.
const quote = (value: string) => JSON.stringify(value).replaceAll("\x7f", "\\u007f");
const list = (values: string[]) => `[${values.map(quote).join(",")}]`;

function networkPolicy(network: string[]): string {
  const hosts = new Set<string>();
  const rules = new Set<string>();
  for (const entry of network) {
    const [, host, port] = boxDestination.exec(entry)!;
    hosts.add(host);
    rules.add(`permit (principal, action == Box::Action::"net:connect", resource)\nwhen { context.input.host == ${quote(host)} && context.input.port == ${Number(port)} };`);
  }
  if (hosts.size) rules.add(`permit (principal, action == Box::Action::"http:request", resource)\nwhen { ${list([...hosts])}.contains(context.input.host) };`);
  return rules.size ? `${[...rules].join("\n\n")}\n` : "// No network grants.\n";
}

// Never follow a link created by an earlier sandbox when writing a host-side home link.
function plainDirectory(path: string): void {
  try { mkdirSync(path, { mode: 0o700 }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!lstatSync(path).isDirectory()) throw new Error(`not a plain directory: ${path}`);
}

function linkInHome(home: string, declared: string, source: string, kind: string): void {
  const parts = declared.slice(2).split("/");
  const name = parts.pop()!;
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let fd = openSync(home, flags);
  try {
    for (const part of parts) {
      const child = `/proc/self/fd/${fd}/${part}`;
      plainDirectory(child);
      const next = openSync(child, flags);
      closeSync(fd);
      fd = next;
    }
    const link = `/proc/self/fd/${fd}/${name}`;
    try { symlinkSync(source, link); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!lstatSync(link).isSymbolicLink() || readlinkSync(link) !== source) throw new Error(`${kind} link already exists: ${declared}`);
    }
  } finally {
    closeSync(fd);
  }
}

export async function boxRun(id: string, config: Config, args: string[], timeout: number, launch: Launcher): Promise<ProcessResult & { unavailable?: string }> {
  const failure = (cause: string) => ({ stdout: "", stderr: `${id} box unavailable: ${cause}\n`, status: 1, timedOut: false, unavailable: cause });
  const agent = config.agents[id];
  if (!agent.box) return failure(`agents.${id}.box settings missing`);
  let runDir: string | undefined;
  try {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id)) return failure("invalid agent ID for Box storage");
    const env = agentEnv();
    const boxCommand = config.box_command ?? "/opt/strands-box/box";
    const box = executable(boxCommand, env.PATH);
    if (!box) return failure(`box command not executable: ${boxCommand}`);
    const command = executable(agent.command, env.PATH);
    if (!command) return failure(`agent executable not found: ${agent.command}`);
    const hostHome = env.HOME || homedir();
    const expand = (item: string) => item.startsWith("~/") ? resolve(hostHome, item.slice(2)) : resolve(item);
    const deny = [...defaultDeny, ...(config.box_deny ?? [])].map(expand).flatMap((path) => [path, canonical(path)]);
    const grant = (path: string) => {
      const resolved = canonical(path);
      if (deny.some((blocked) => overlaps(blocked, path) || overlaps(blocked, resolved))) throw new Error(`denied path: ${path}`);
      return resolved;
    };
    grant(command);
    const workspace = grant(process.cwd());
    const homeRoot = resolve(env.XDG_DATA_HOME || join(hostHome, ".local/share"), "multi-agent-router/box-home");
    const homePath = join(homeRoot, id);
    const home = grant(homePath);
    const read = [workspace, home, ...(agent.box.read ?? []).map((item) => grant(expand(item)))];
    const write = [workspace, home, ...(agent.box.write ?? []).map((item) => grant(expand(item)))];
    const exec = [...new Set((agent.box.exec ?? []).map((item) => grant(expand(item))))];
    const auth = (agent.box.auth_files ?? []).map((item) => {
      const source = grant(expand(item));
      if (!statSync(source).isFile()) throw new Error(`auth source is not a regular file: ${item}`);
      if (write.some((dir) => overlaps(dir, source))) throw new Error(`auth file overlaps a writable grant: ${item}`);
      return { item, source };
    });
    const homeLinks = (agent.box.home_links ?? []).map((item) => {
      const source = grant(expand(item));
      if (!statSync(source).isDirectory()) throw new Error(`home link source is not a directory: ${item}`);
      if (![...read, ...write].some((dir) => contains(dir, source))) throw new Error(`home link target is not granted in read or write: ${item}`);
      return { item, source };
    });
    const root = canonical(resolve(stateDir(), "box"));
    if (deny.some((blocked) => overlaps(blocked, root))) throw new Error(`denied path: ${root}`);
    if ([...read, ...write, ...exec].some((dir) => overlaps(dir, root))) throw new Error(`Box private state overlaps a workspace or filesystem grant: ${root}`);

    mkdirSync(homeRoot, { recursive: true, mode: 0o700 });
    plainDirectory(homePath);
    for (const { item, source } of auth) linkInHome(home, item, source, "auth");
    for (const { item, source } of homeLinks) linkInHome(home, item, source, "home");
    // Box creates a Unix socket under box_dir, and socket paths are limited to about 108 bytes,
    // so the run dir is a short private (0700) temp dir rather than one under the state dir.
    runDir = mkdtempSync(join(realpathSync(tmpdir()), "mar-box-"));
    if ([...deny, ...read, ...write, ...exec].some((dir) => overlaps(dir, runDir!))) throw new Error(`Box private state overlaps a workspace or filesystem grant: ${runDir}`);
    const privateDir = join(runDir, "private");
    const configPath = join(runDir, "box.toml");
    const forwarded = (agent.box.env ?? []).filter((key) => key !== "HOME" && key !== "PATH" && env[key] !== undefined);
    const agentVars = Object.entries({ ...Object.fromEntries(forwarded.map((key) => [key, env[key]!])), HOME: home, PATH: "/usr/bin:/bin" });
    writeFileSync(configPath, [
      `name = ${quote(id)}`, `box_dir = ${quote(privateDir)}`, 'policy = "policy.dw"',
      "", "[agent]", `command = ${list([command, ...args])}`, `workspace = ${quote(workspace)}`,
      `env = { ${agentVars.map(([key, value]) => `${quote(key)} = ${quote(value)}`).join(", ")} }`,
      "", "[agent.filesystem]", `read = ${list(read)}`, `write = ${list(write)}`, `read_file = ${list(auth.map(({ source }) => source))}`, `exec = ${list(exec)}`, "",
    ].join("\n"), { mode: 0o600 });
    writeFileSync(join(runDir, "policy.dw"), networkPolicy(agent.box.network ?? []), { mode: 0o600 });
    const result = await launch(box, ["run", "--config", configPath], timeout);
    // Box v0.4.0 writes its default telemetry target under <box_dir>/private/telemetry/.
    const records = join(privateDir, "private/telemetry/records.jsonl");
    try {
      if (lstatSync(records).isFile()) {
        const telemetry = join(root, "telemetry");
        mkdirSync(telemetry, { recursive: true, mode: 0o700 });
        renameSync(records, join(telemetry, `${id}-${Date.now()}.jsonl`));
      }
    } catch (error) {
      if (!missing(error)) process.stderr.write(`[ask-agent] ${id} box telemetry: ${(error as Error).message}\n`);
    }
    return result.spawnError ? failure(result.spawnError) : result;
  } catch (error) {
    return failure((error as Error).message);
  } finally {
    if (runDir) {
      try { rmSync(runDir, { recursive: true, force: true }); } catch (error) {
        process.stderr.write(`[ask-agent] ${id} box cleanup: ${(error as Error).message}\n`);
      }
    }
  }
}
