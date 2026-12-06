import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fixture, runCli, scratchConfig } from "./fixtures/helpers.ts";

function setup({ box = {}, timeout = 2, missing = false, fallback = false, bare = false, backend, agentBackend, script, deny, commandMissing = false }: {
  box?: object; timeout?: number; missing?: boolean; fallback?: boolean; bare?: boolean; backend?: string; agentBackend?: string; script?: string; deny?: string[]; commandMissing?: boolean;
} = {}) {
  const { root, config, env } = scratchConfig({});
  const home = join(root, "home");
  const data = join(root, "data");
  const cwd = join(root, "work");
  const capture = join(root, "capture.json");
  const executable = join(root, "stub-real");
  mkdirSync(home);
  mkdirSync(cwd);
  if (!commandMissing) {
    writeFileSync(executable, `#!/bin/sh\n${script ?? 'touch marker; printf "%s\\n" "$1"'}\n`, { mode: 0o700 });
    symlinkSync(executable, join(root, "stub-executable"));
  }
  const stub = { enabled: true, command: "stub-executable", args: ["{prompt}"], output: "text", timeout_seconds: timeout, backend: agentBackend, ...(bare ? {} : { box }) };
  writeFileSync(config, JSON.stringify({ backend, box_command: missing ? join(root, "missing") : fixture("fake-box"), box_deny: deny,
    agents: { stub: { ...stub, fallback: fallback ? ["backup"] : [] }, backup: { ...stub, backend: "subprocess", box: {} } } }));
  Object.assign(env, { HOME: home, XDG_DATA_HOME: data, PATH: `${root}:${env.PATH}`, FAKE_BOX_CAPTURE: capture, STUB_ENV: 'quote " backslash \\ newline\n' });
  const state = join(env.XDG_CACHE_HOME!, "multi-agent-router");
  const run = (selected = "box", dir = cwd) => runCli(["-a", "stub", ...(selected ? ["--backend", selected] : []), "-C", dir, 'answer "\\"'], env);
  const history = () => readFileSync(join(state, "runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { home, cwd, data, run, history, state, executable, capture, captured: () => JSON.parse(readFileSync(capture, "utf8")) };
}

test("box runs the full argv and records the same answer as a subprocess", () => {
  const s = setup({ box: { read: ["~/read"], write: ["~/write"], auth_files: ["~/auth/token"], env: ["STUB_ENV", "HOME", "PATH"], network: ["example.com:443", "other.example:8080"] } });
  for (const dir of ["read", "write", "auth"]) mkdirSync(join(s.home, dir));
  writeFileSync(join(s.home, "auth/token"), "fixture");
  const plain = s.run("subprocess");
  assert.deepEqual(s.run(), plain);
  assert.deepEqual(plain, { stdout: 'answer "\\"\n', stderr: "[ask-agent] using stub\n", status: 0 });
  assert.deepEqual(s.history().map(({ exit, answer, cwd }) => [exit, answer.trimEnd(), cwd]), [[0, plain.stdout.trimEnd(), s.cwd], [0, plain.stdout.trimEnd(), s.cwd]]);
  const { path, settings, policy } = s.captured();
  const home = join(s.data, "multi-agent-router/box-home/stub");
  assert.equal(settings.box_dir, join(dirname(path), "private"));
  // Box puts a Unix socket under box_dir; the run dir stays short (sockets are limited to ~108 bytes).
  assert.ok(dirname(path).startsWith(join(realpathSync(tmpdir()), "mar-box-")), dirname(path));
  assert.deepEqual(settings.agent, {
    command: [s.executable, plain.stdout.trimEnd()], workspace: s.cwd,
    env: { HOME: home, PATH: "/usr/bin:/bin", STUB_ENV: 'quote " backslash \\ newline\n' },
    filesystem: { read: [s.cwd, home, join(s.home, "read")], write: [s.cwd, home, join(s.home, "write")], read_file: [join(s.home, "auth/token")], exec: [] },
  });
  assert.deepEqual(policy.trim().split("\n\n"), [
    'permit (principal, action == Box::Action::"net:connect", resource)\nwhen { context.input.host == "example.com" && context.input.port == 443 };',
    'permit (principal, action == Box::Action::"net:connect", resource)\nwhen { context.input.host == "other.example" && context.input.port == 8080 };',
    'permit (principal, action == Box::Action::"http:request", resource)\nwhen { ["example.com","other.example"].contains(context.input.host) };',
  ]);
  assert.equal(readlinkSync(join(home, "auth/token")), join(s.home, "auth/token"));
  assert.equal(existsSync(dirname(path)), false);
  const telemetry = join(s.state, "box/telemetry");
  const files = readdirSync(telemetry);
  assert.equal(files.length, 1);
  assert.match(files[0], /^stub-.*\.jsonl$/);
  assert.equal(readFileSync(join(telemetry, files[0]), "utf8"), '{"event":"stub"}\n');
});

test("box preserves timeout and cleans up", () => {
  const s = setup({ timeout: 0.5, script: "sleep 10; touch marker" });
  assert.deepEqual(s.run(), { status: 2, stdout: "", stderr: "[ask-agent] using stub\n[ask-agent] stub timed out after 0.5s\n[ask-agent] error: no agent could answer (tried: stub)\n" });
  assert.deepEqual(s.history().map(({ exit, answer }) => [exit, answer]), [[142, ""]]);
  assert.equal(existsSync(join(s.cwd, "marker")), false);
  assert.equal(existsSync(dirname(s.captured().path)), false);
});

for (const [name, options, cause] of [
  ["missing Box with fallback", { missing: true, fallback: true, agentBackend: "box" }, /box command not executable/],
  ["no settings", { bare: true }, /agents\.stub\.box/],
  ["denied workspace", { deny: ["~/blocked"] }, /denied path/],
  ["denied grant via symlink", { deny: ["~/blocked"], box: { read: ["~/alias"] } }, /denied path/],
  ["denied exec via symlink", { deny: ["~/blocked"], box: { exec: ["~/alias"] } }, /denied path/],
  ["denied home_links via symlink", { deny: ["~/blocked"], box: { home_links: ["~/alias"] } }, /denied path/],
  ["missing agent executable", { commandMissing: true }, /agent executable not found/],
] as const) {
  test(`box refuses ${name}`, () => {
    const s = setup(options);
    const cwd = name === "denied workspace" ? join(s.home, "blocked", "work") : s.cwd;
    mkdirSync(cwd, { recursive: true });
    if ("box" in options) {
      mkdirSync(join(s.home, "blocked"));
      symlinkSync(join(s.home, "blocked"), join(s.home, "alias"));
    }
    const result = s.run("fallback" in options ? "" : "box", cwd);
    assert.equal(result.stdout, "");
    assert.equal(result.status, 2);
    assert.match(result.stderr, new RegExp(`stub box unavailable: ${cause.source}`));
    assert.match(result.stderr, /error: no agent could answer/);
    assert.equal(existsSync(join(cwd, "marker")), false);
    assert.equal(existsSync(s.capture), false);
    assert.deepEqual(s.history().map(({ agent, exit }) => [agent, exit]), "fallback" in options ? [["stub", 1], ["backup", 1]] : [["stub", 1]]);
  });
}

test("box selection respects global, agent and CLI precedence", () => {
  for (const [backend, agentBackend, flag, boxed] of [["box", undefined, "", true], ["box", "subprocess", "", false], ["subprocess", "box", "", true], ["box", "box", "subprocess", false]] as const) {
    const s = setup({ backend, agentBackend });
    assert.deepEqual(s.run(flag), { status: 0, stdout: 'answer "\\"\n', stderr: "[ask-agent] using stub\n" });
    assert.equal(existsSync(s.capture), boxed);
    assert.deepEqual(s.history().map(({ exit }) => exit), [0]);
  }
});

// Verifier blockers (specs/004-box-backend, independent verification 2026-12-06).
test("box_deny adds to the default deny list instead of replacing it", () => {
  const s = setup({ deny: ["~/extra"] });
  const ssh = join(s.home, ".ssh");
  mkdirSync(ssh);
  const result = s.run("box", ssh);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /box unavailable: .*denied/);
  assert.equal(existsSync(join(ssh, "marker")), false);
  assert.equal(existsSync(s.capture), false);
});

test("a box agent skipped before running still forces box on its fallback", () => {
  const s = setup({ agentBackend: "box", fallback: true });
  mkdirSync(s.state, { recursive: true });
  writeFileSync(join(s.state, "cooldown.json"), JSON.stringify({ stub: 9999999999 }));
  const result = s.run("");
  assert.equal(result.status, 0);
  assert.match(result.stderr, /skip stub/);
  assert.equal(existsSync(s.capture), true, "fallback must run inside box, not as a plain subprocess");
  assert.equal(s.captured().settings.agent.workspace, s.cwd);
});

test("box maps canonical box.exec paths into [agent.filesystem].exec and deduplicates", () => {
  const s = setup({ box: { exec: ["~/bin/tool-link", "~/bin/tool"] } });
  mkdirSync(join(s.home, "bin"));
  writeFileSync(join(s.home, "bin/tool"), "#!/bin/sh\n", { mode: 0o700 });
  symlinkSync(join(s.home, "bin/tool"), join(s.home, "bin/tool-link"));
  assert.equal(s.run().status, 0);
  assert.deepEqual(s.captured().settings.agent.filesystem.exec, [join(s.home, "bin/tool")]);
});

test("box symlinks box.home_links directories into the sandbox home using canonical targets", () => {
  const s = setup({
    box: {
      read: ["~/linked-state"],
      write: ["~/nested/agent"],
      home_links: ["~/linked-state", "~/nested/agent"],
    },
  });
  mkdirSync(join(s.home, "real-state"));
  symlinkSync(join(s.home, "real-state"), join(s.home, "linked-state"));
  mkdirSync(join(s.home, "nested/agent"), { recursive: true });
  assert.equal(s.run().status, 0);
  // Repeat run must stay idempotent when the matching symlink already exists.
  assert.equal(s.run().status, 0);
  const home = join(s.data, "multi-agent-router/box-home/stub");
  assert.equal(readlinkSync(join(home, "linked-state")), join(s.home, "real-state"));
  assert.equal(readlinkSync(join(home, "nested/agent")), join(s.home, "nested/agent"));
  assert.ok(s.captured().settings.agent.filesystem.read.includes(join(s.home, "real-state")));
  assert.ok(s.captured().settings.agent.filesystem.write.includes(join(s.home, "nested/agent")));
});

test("box refuses box.home_links that are ungranted, not directories, or collide with existing entries", () => {
  const ungranted = setup({ box: { home_links: ["~/ungranted"] } });
  mkdirSync(join(ungranted.home, "ungranted"));
  const r1 = ungranted.run();
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /home link target is not granted in read or write/);
  assert.equal(existsSync(ungranted.capture), false);

  const notDir = setup({ box: { read: ["~/plain-file"], home_links: ["~/plain-file"] } });
  writeFileSync(join(notDir.home, "plain-file"), "x");
  const r2 = notDir.run();
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /home link source is not a directory/);
  assert.equal(existsSync(notDir.capture), false);

  const collide = setup({ box: { write: ["~/nested/agent"], home_links: ["~/nested/agent"] } });
  mkdirSync(join(collide.home, "nested/agent"), { recursive: true });
  mkdirSync(join(collide.data, "multi-agent-router/box-home/stub/nested/agent"), { recursive: true });
  const r3 = collide.run();
  assert.equal(r3.status, 2);
  assert.match(r3.stderr, /home link already exists/);
  assert.equal(existsSync(collide.capture), false);
});
