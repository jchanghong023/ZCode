import { Database } from "bun:sqlite";
import { access, chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "bun:test";
import { isolatedManagement, windows, zone } from "./managed-process.js";

let testHost: Awaited<ReturnType<typeof isolatedManagement>>;
let flags: string[];
beforeEach(async () => { testHost = await isolatedManagement(); flags = []; });
afterEach(async () => { await testHost.cleanup(flags); });

it("status is read-only even before setup or after configuration corruption", async () => {
  const first = await testHost.run("status");
  expect(first).toMatchObject({ exit: 0, stderr: "", result: { state: "stopped", running: false, zone } });
  expect(first.result).not.toHaveProperty("runtime");
  expect(first.result).not.toHaveProperty("configuredCloud");
  expect(first.result).not.toHaveProperty("handoff");
  expect(await testHost.run("config", "show")).toMatchObject({ exit: 0, result: { configured: {}, running: false } });
  await expect(access(testHost.root)).rejects.toMatchObject({ code: "ENOENT" });
  await mkdir(testHost.root);
  await writeFile(first.result.configPath, "mode: [invalid");
  const corrupted = await testHost.run("status");
  expect(corrupted).toMatchObject({ exit: 0, result: { running: false } });
  expect(corrupted.result).not.toHaveProperty("configuredCloud");
  expect(await testHost.run("config", "show")).toMatchObject({ exit: 2, result: { ok: false, configPath: first.result.configPath } });
  expect(await testHost.run("start")).toMatchObject({ result: { ok: false, running: false, state: "failed" } });
});

it("reports saved cloud mode and persisted handoff while stopped without writing the database", async () => {
  await mkdir(testHost.root);
  await writeFile(join(testHost.root, "aireq.yaml"), "product: aireq\nuseClouddragon: false\n");
  await mkdir(testHost.zoneRoot);
  const yellow = zone === "yellow"
    ? { zone: "yellow", status: "confirmed", sequence: 4, updatedAt: 1700000000000, projectCount: 2, count: 3, documentCount: 1 }
    : undefined;
  const database = new Database(join(testHost.zoneRoot, "aireq.sqlite"));
  try {
    database.exec("CREATE TABLE records (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
    if (yellow) database.query("INSERT INTO records VALUES (?,?)").run("outgoing-status", JSON.stringify(yellow));
    else database.query("INSERT INTO records VALUES (?,?)").run("received-catalogue", JSON.stringify({
      sequence: 4, digest: "0".repeat(64), acceptedAt: 1700000000000,
      projects: [{ id: "p1", name: "项目一", requirements: [] }, { id: "p2", name: "项目二", requirements: [] }],
      count: 3, documentCount: 1,
    }));
  } finally { database.close(); }
  const before = await readFile(join(testHost.zoneRoot, "aireq.sqlite"));
  const stopped = await testHost.run("status");
  expect(stopped).toMatchObject({
    exit: 0, stderr: "", result: {
      state: "stopped", running: false, configuredCloud: "disabled",
      handoff: yellow ?? {
        zone: "red", status: "landed", sequence: 4, updatedAt: 1700000000000,
        projectCount: 2, count: 3, documentCount: 1, pendingProjects: [],
      },
    },
  });
  expect(stopped.result).not.toHaveProperty("runtime");
  expect(await readFile(join(testHost.zoneRoot, "aireq.sqlite"))).toEqual(before);
  expect(await readdir(testHost.zoneRoot)).toEqual(["aireq.sqlite"]);
});

it("rejects missing operands and conflicting flags without an interactive prompt", async () => {
  for (const args of [["restore"], ["config", "save"], ["stop", "--wait", "--force"], ["status", "--zone"]]) {
    const answer = await testHost.run(...args);
    expect(answer).toMatchObject({ exit: 2, result: { ok: false, running: false, error: { code: "invalid-input" } } });
    expect(answer.stderr.trim()).not.toEqual("");
  }
});

it("records controlled root and configuration failures for foreground and background starts", async () => {
  await writeFile(testHost.root, "root path is a file, secret=do-not-persist");
  for (const command of ["run", "start"]) {
    expect(await testHost.run(command)).toMatchObject({
      exit: 2, result: { ok: false, error: { code: "invalid-configuration" } },
    });
  }
  expect(await testHost.run("status")).toMatchObject({
    exit: 2, result: { ok: false, error: { code: "invalid-configuration" } },
  });
  let lines = (await readFile(testHost.startupLog, "utf8")).trimEnd().split("\n");
  expect(lines).toHaveLength(3);
  expect(lines[2]).toContain("\toperation=status\tstage=config\t");
  for (const line of lines) {
    expect(line).toContain("\tstage=config\t");
    expect(line).toContain("\treason=invalid-configuration\t");
    expect(line).toContain("\tcode=INVALID_CONFIG\t");
    expect(line).not.toContain(testHost.root);
    expect(line).not.toContain("secret");
  }

  await rm(testHost.root);
  await mkdir(testHost.root);
  await writeFile(join(testHost.root, "aireq.yaml"), "mode: [secret-token-not-for-diagnostics");
  for (const command of ["run", "start"]) {
    expect(await testHost.run(command)).toMatchObject({
      exit: 2, result: { ok: false, error: { code: "invalid-yaml" } },
    });
  }
  lines = (await readFile(testHost.startupLog, "utf8")).trimEnd().split("\n");
  expect(lines).toHaveLength(5);
  for (const line of lines.slice(-2)) {
    expect(line).toContain("\tstage=config\t");
    expect(line).toContain("\treason=invalid-yaml\t");
    expect(line).toContain("\tcode=INVALID_YAML\t");
    expect(line).not.toContain(testHost.root);
    expect(line).not.toContain("secret-token");
  }
}, 8000);

it("classifies a zone path that is a file without duplicating parent diagnostics", async () => {
  await mkdir(testHost.root);
  await writeFile(join(testHost.root, "aireq.yaml"), "product: aireq\napiPort: 24444\n");
  await writeFile(testHost.zoneRoot, "not a directory");
  for (const command of ["run", "start"]) {
    expect(await testHost.run(command)).toMatchObject({
      exit: 2, result: { ok: false, error: { code: "invalid-configuration" } },
    });
  }
  const lines = (await readFile(testHost.startupLog, "utf8")).trimEnd().split("\n");
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    expect(line).toContain("\tstage=config\t");
    expect(line).toContain("\treason=invalid-configuration\t");
    expect(line).not.toContain(testHost.root);
    expect(line).not.toContain("not a directory");
  }
}, 8000);

it("does not duplicate or mislabel a controlled diagnostic already reported by the worker host", async () => {
  await mkdir(testHost.root);
  await writeFile(join(testHost.root, "aireq.yaml"), "product: aireq\napiPort: 24445\n");
  await writeFile(join(testHost.directory, "reported-failure"), "");
  expect(await testHost.run("start")).toMatchObject({
    exit: 1, result: { ok: false, error: { code: "address-in-use" } },
  });
  const lines = (await readFile(testHost.startupLog, "utf8")).trimEnd().split("\n");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("\torigin=managed-worker\t");
  expect(lines[0]).toContain("\tstage=listen\t");
  expect(lines[0]).toContain("\treason=address-in-use\t");
  expect(lines[0]).toContain("\tcode=EADDRINUSE\t");
  expect(lines[0]).not.toContain("reported bind failure");
}, 8000);

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
  "reports real directory preparation EACCES at dirs for run and start without exposing the path",
  async () => {
    await mkdir(testHost.root);
    await mkdir(testHost.zoneRoot);
    await writeFile(join(testHost.root, "aireq.yaml"), "product: aireq\napiPort: 24446\n");
    await chmod(testHost.zoneRoot, 0o555);
    try {
      for (const command of ["run", "start"]) {
        expect(await testHost.run(command)).toMatchObject({
          exit: 1, result: { ok: false, error: { code: "permission-denied" } },
        });
      }
    } finally { await chmod(testHost.zoneRoot, 0o755); }
    const lines = (await readFile(testHost.startupLog, "utf8")).trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toContain("\tstage=dirs\t");
      expect(line).toContain("\treason=permission-denied\t");
      expect(line).toContain("\tcode=EACCES\t");
      expect(line).not.toContain(testHost.root);
      expect(line).not.toContain("启动目录不可用");
    }
  },
  8000,
);

it("keeps a child busy after its parent responds, refuses default stop, then waits for the child", async () => {
  const first = await testHost.run("start");
  expect(first).toMatchObject({ exit: 0, result: { running: true, state: "running", started: true } });
  expect(await (await fetch(first.result.addresses[0]!)).text()).toBe(zone);
  const repeated = await testHost.run("start");
  expect(repeated.result.generation).toBe(first.result.generation);
  expect(repeated.result).toMatchObject({ started: false });
  expect(await testHost.run("stop", "--zone", zone, "--if-generation", "stale")).toMatchObject({
    exit: 3, result: { running: true, generation: first.result.generation, error: { code: "generation-changed" } },
  });
  const gate = join(testHost.zoneRoot, "in-flight");
  const childUrl = new URL("/child", first.result.addresses[0]!);
  await writeFile(gate, "");
  expect(await (await fetch(childUrl, { method: "POST" })).text()).toBe("parent-complete");
  expect(await testHost.run("stop")).toMatchObject({ exit: 3, result: { running: true, activeTasks: 1, error: { code: "tasks-active" } } });
  const stopped = testHost.run("stop", "--wait");
  try {
    await expect.poll(async () => (await testHost.run("status")).result, { timeout: 1800 }).toMatchObject({ state: "draining", handoff: { draining: true } });
    expect((await fetch(childUrl, { method: "POST" })).status).toBe(409);
    await expect(access(join(testHost.zoneRoot, "closed"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(gate, { force: true }); }
  expect(await stopped).toMatchObject({ exit: 0, result: { running: false, state: "stopped" } });
  await expect(readFile(join(testHost.zoneRoot, "child-complete"), "utf8")).resolves.toBe("");
  await expect(readFile(join(testHost.zoneRoot, "closed"), "utf8")).resolves.toBe("");
  await expect(fetch(first.result.addresses[0]!)).rejects.toThrow();
}, 8000);

it("forces an unfinished child to stop without recording completion or spawning another worker", async () => {
  const first = (await testHost.run("start")).result;
  const gate = join(testHost.zoneRoot, "in-flight");
  await writeFile(gate, "");
  expect(await (await fetch(new URL("/child", first.addresses[0]!), { method: "POST" })).text()).toBe("parent-complete");
  expect(await testHost.run("stop", "--force")).toMatchObject({ exit: 0, result: { running: false, state: "stopped" } });
  await expect(access(join(testHost.zoneRoot, "child-complete"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fetch(first.addresses[0]!)).rejects.toThrow();
  // A recovery retry would fire after 4 × 75 ms and change the durable launch count.
  await Bun.sleep(350);
  expect(await testHost.run("status")).toMatchObject({ exit: 0, result: { running: false, state: "stopped" } });
  const data = new Database(join(testHost.zoneRoot, "aireq.sqlite"), { readonly: true });
  try {
    expect(data.query<{ value: string }, []>("SELECT value FROM records WHERE name='test-start-count'").get()?.value).toBe("1");
  } finally { data.close(); }
}, 8000);

it.skipIf(!windows)("refuses a default stop during real handoff and waits for the old writer before restarting", async () => {
  const first = (await testHost.run("start")).result;
  const handoffGate = join(testHost.zoneRoot, "handoff-gate");
  const writerGate = join(testHost.zoneRoot, "close-gate");
  await writeFile(handoffGate, "");
  await writeFile(writerGate, "");
  try {
    expect((await fetch(new URL("/handoff", first.addresses[0]!), { method: "POST" })).status).toBe(202);
    expect(await testHost.run("stop")).toMatchObject({
      exit: 3, result: { running: true, activeTasks: 1, generation: first.generation, error: { code: "tasks-active" } },
    });
    const restarted = testHost.run("restart", "--wait");
    try {
      await expect.poll(async () => (await testHost.run("status")).result, { timeout: 3000 }).toMatchObject({
        state: "draining", activeTasks: 1, generation: first.generation,
      });
      await rm(handoffGate);
      await expect.poll(async () => {
        try { await access(join(testHost.zoneRoot, "writer-closing")); return true; }
        catch { return false; }
      }, { timeout: 3000 }).toBe(true);
      expect(await testHost.run("status")).toMatchObject({
        result: { state: "draining", running: false, generation: first.generation, handoff: { transfer: { status: "confirmed" } } },
      });
      const held = new Database(join(testHost.zoneRoot, "aireq.sqlite"));
      try { expect(() => held.exec("BEGIN EXCLUSIVE")).toThrow(/locked/i); }
      finally { held.close(); }
    } finally { await rm(writerGate, { force: true }); }
    const next = (await restarted).result;
    expect(next).toMatchObject({ running: true, handoff: { transfer: { status: "confirmed", sequence: 1 } } });
    expect(next.generation).not.toBe(first.generation);
    expect(await (await fetch(new URL("/writer", next.addresses[0]!))).json()).toEqual({ previousWriter: first.pid });
  } finally {
    await Promise.all([rm(handoffGate, { force: true }), rm(writerGate, { force: true })]);
  }
}, 10_000);

it("prevents stale edits from replacing the file or restarting the running generation", async () => {
  const first = (await testHost.run("start")).result;
  const shown = await testHost.run("config", "show");
  const revision = shown.result.configRevision!;
  const candidate = join(testHost.directory, "settings.yaml");
  const edited = "profile: saved-only\n";
  await writeFile(candidate, edited);
  expect(await testHost.run("config", "save", "--file", candidate, "--expected-revision", revision)).toMatchObject({
    exit: 0, result: { pendingRestart: true },
  });
  await writeFile(candidate, "profile: stale-editor\n");
  expect(await testHost.run("config", "save", "--file", candidate, "--expected-revision", revision, "--restart")).toMatchObject({
    exit: 3, result: { ok: false, running: true, generation: first.generation, error: { code: "config-changed" } },
  });
  expect(await readFile(first.configPath, "utf8")).toBe(edited);
  expect(await readFile(testHost.startupLog, "utf8")).toContain("reason=config-changed\tcode=CONFIG_CHANGED");
  expect(await testHost.run("stop", "--if-generation", first.generation)).toMatchObject({ exit: 0, result: { running: false } });
}, 8000);

it.skipIf(windows)("rejects a saved Linux yellow or home source even when overrides select company red", async () => {
  await mkdir(testHost.root);
  for (const source of ["zone: yellow\n", "mode: home\nzone: red\n"]) {
    await writeFile(join(testHost.root, "aireq.yaml"), source);
    for (const command of [["config", "validate"], ["start"]]) {
      expect(await testHost.run(...command, "--mode", "company", "--zone", "red")).toMatchObject({
        exit: 2, result: { running: false, error: { code: "invalid-configuration" } },
      });
    }
  }
}, 8000);

it.skipIf(!windows)("validates home independently and keeps a pending retired red instance manageable", async () => {
  await mkdir(testHost.root);
  await writeFile(join(testHost.root, "aireq.yaml"), "mode: company\n");
  const candidate = join(testHost.directory, "settings.yaml");
  const yellow = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const red = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const redPort = red.port!;
  const common = `host: 127.0.0.1\napiPort: ${yellow.port}\n`;
  await Promise.all([yellow.stop(true), red.stop(true)]);
  await writeFile(candidate, `${common}mode: home\nredApiPort: ${redPort}\n`);
  expect(await testHost.run("config", "validate", "--file", candidate)).toMatchObject({
    exit: 0, result: { valid: true, configuredMode: "home", effective: { cloud: "mock" } },
  });
  expect(await testHost.run("config", "save", "--file", candidate)).toMatchObject({ exit: 0 });
  expect(await testHost.run("start")).toMatchObject({ exit: 0, result: { running: true } });
  for (const extra of [[], ["--file", candidate]]) {
    expect(await testHost.run("config", "validate", "--zone", "red", ...extra)).toMatchObject({
      exit: 0, result: { valid: true, pendingRestart: false, configuredMode: "home", effective: { port: redPort, cloud: "disabled" } },
    });
  }
  await writeFile(candidate, `${common}mode: company\n`);
  expect(await testHost.run("config", "save", "--file", candidate)).toMatchObject({ exit: 0, result: { pendingRestart: true } });
  const status = await testHost.run("status");
  expect(status).toMatchObject({ exit: 0, result: { configuredMode: "company", instances: [
    { zone: "yellow", mode: "home", running: true }, { zone: "red", mode: "home", running: true, runtime: { port: redPort } },
  ] } });
  const gate = join(testHost.zoneRoot, "in-flight");
  await writeFile(gate, "");
  try {
    const url = new URL("/child", status.result.instances[0]!.addresses[0]!);
    expect((await fetch(url, { method: "POST" })).ok).toBe(true);
    expect(await testHost.run("restart")).toMatchObject({ exit: 3, result: { instances: [
      { running: true }, { running: true, generation: status.result.instances[1]!.generation },
    ] } });
  } finally { await rm(gate, { force: true }); }
  expect(await testHost.run("stop", "--wait")).toMatchObject({ exit: 0, result: { instances: [
    { zone: "yellow", running: false }, { zone: "red", running: false },
  ] } });
  expect(await testHost.run("status", "--zone", "red")).toMatchObject({ exit: 0, result: { running: false } });
}, 12000);

it.skipIf(!windows)("keeps work accepted by the new yellow generation if red fails during configuration restart", async () => {
  const first = (await testHost.run("start")).result;
  const original = await readFile(first.configPath, "utf8");
  const gate = join(testHost.root, "red-start-gate");
  const child = join(testHost.zoneRoot, "in-flight");
  const candidate = join(testHost.directory, "settings.yaml");
  const redPort = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  await writeFile(candidate, `mode: home\nredApiPort: ${redPort.port}\n`);
  await redPort.stop(true);
  await writeFile(gate, "");
  await writeFile(child, "");
  await writeFile(join(testHost.root, "red-unavailable"), "");
  const saving = testHost.run("config", "save", "--file", candidate, "--restart");
  try {
    const status = async () => (await testHost.run("status", "--zone", "yellow")).result;
    await expect.poll(status, { timeout: 4500 }).toMatchObject({ running: true, mode: "home" });
    const yellow = await status();
    const url = new URL("/child", yellow.addresses[0]!);
    expect((await fetch(url, { method: "POST" })).ok).toBe(true);
    await rm(gate);
    expect(await saving).toMatchObject({
      exit: 1, result: { ok: false, error: { code: "config-rollback-failed" }, running: true, activeTasks: 1, generation: yellow.generation },
    });
    expect(await readFile(first.configPath, "utf8")).toBe(original);
    expect(await readFile(testHost.startupLog, "utf8")).toContain("code=CONFIG_ROLLBACK_FAILED\tcauseReason=tasks-active");
    await rm(child);
    await expect.poll(status).toMatchObject({ activeTasks: 0, generation: yellow.generation });
    await expect(readFile(join(testHost.zoneRoot, "child-complete"), "utf8")).resolves.toBe("");
  } finally {
    await rm(gate, { force: true });
    await rm(child, { force: true });
    await saving;
  }
}, 12000);

it("rejects a configuration with a live port conflict without changing saved settings", async () => {
  const first = (await testHost.run("start")).result;
  const original = await readFile(first.configPath, "utf8");
  const blocker = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("other listener") });
  try {
    const candidate = join(testHost.directory, "settings.yaml");
    await writeFile(candidate, `host: 127.0.0.1\napiPort: ${blocker.port}\n`);
    expect(await testHost.run("config", "save", "--file", candidate)).toMatchObject({
      exit: 3, result: { running: true, generation: first.generation, error: { code: "port-in-use" } },
    });
    expect(await readFile(first.configPath, "utf8")).toBe(original);
  } finally { await blocker.stop(true); }
}, 8000);

it("restores saved B and running A independently after C fails during restart", async () => {
  const first = (await testHost.run("start")).result;
  const original = "profile: pending-only\n";
  const pending = join(testHost.directory, "pending.yaml");
  await writeFile(pending, original);
  expect(await testHost.run("config", "save", "--file", pending)).toMatchObject({ exit: 0, result: { pendingRestart: true } });
  const portSource = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = portSource.port!;
  await portSource.stop(true);
  const candidate = join(testHost.directory, "settings.yaml");
  await writeFile(join(testHost.root, "reject-port"), String(port));
  await writeFile(candidate, `host: 127.0.0.1\napiPort: ${port}\n`);
  expect(await testHost.run("config", "save", "--file", candidate, "--restart")).toMatchObject({
    exit: 1, result: { running: true, error: { code: "operation-failed" } },
  });
  expect(await readFile(first.configPath, "utf8")).toBe(original);
  const restored = (await testHost.run("status")).result;
  expect(restored.generation).not.toBe(first.generation);
  const shown = await testHost.run("config", "show");
  expect(shown).toMatchObject({ exit: 0, result: { pendingRestart: true, effective: { profile: "pending-only" } } });
  expect(shown.result).not.toHaveProperty("runtime.profile");
  expect(await (await fetch(restored.addresses[0]!)).text()).toBe(zone);
}, 8000);

it("reports foreground readiness and allows a separate CLI to stop it", async () => {
  const foreground = testHost.run("run");
  try {
    await expect.poll(async () => (await testHost.run("status")).result, { timeout: 3500 }).toMatchObject({
      state: "running", running: true,
    });
  } finally {
    expect(await testHost.run("stop", "--force")).toMatchObject({ exit: 0, result: { running: false } });
  }
  expect(await foreground).toMatchObject({ exit: 0, result: { state: "running", running: true } });
}, 8000);

it.skipIf(!windows)("reports partial home readiness without changing the successful instance", async () => {
  flags = ["--mode", "home"];
  await mkdir(testHost.root);
  await writeFile(join(testHost.root, "aireq.yaml"), "product: aireq\nmode: home\n");
  await writeFile(join(testHost.root, "red-unavailable"), "");
  const started = await testHost.run("start", ...flags);
  expect(started).toMatchObject({ exit: 1, result: { ok: false, running: false, instances: [
    { zone: "yellow", running: true, ok: true }, { zone: "red", running: false, ok: false, state: "failed" },
  ] } });
  expect(await testHost.run("status", ...flags, "--zone", "yellow")).toMatchObject({ result: { running: true } });
}, 8000);
