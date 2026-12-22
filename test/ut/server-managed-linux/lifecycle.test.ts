import { expect, it } from "bun:test";
import { isolatedManagement, zone } from "../server-ops/managed-process.js";

it("limits crash recovery, and restarts a failed instance only on request", async () => {
  const fixture = await isolatedManagement();
  try {
    const first = (await fixture.run("start")).result;
    expect(first).toMatchObject({ running: true, zone });
    let prior = first;
    for (let retry = 0; retry < 3; retry++) {
      process.kill(prior.pid, "SIGKILL");
      const crashed = prior;
      await expect.poll(async () => {
        prior = (await fixture.run("status")).result;
        return prior.running && prior.workerGeneration !== crashed.workerGeneration;
      }, { timeout: 3500 }).toBe(true);
      expect(prior.generation).toBe(first.generation);
      expect(await (await fetch(prior.addresses[0]!)).text()).toBe(zone);
    }
    process.kill(prior.pid, "SIGKILL");
    await expect.poll(async () => (await fixture.run("status")).result, { timeout: 3500 }).toMatchObject({
      running: false, state: "failed", lastFailure: expect.stringContaining("三次自动重启上限"),
    });
    const retry = (await fixture.run("start")).result;
    expect(retry.running).toBe(true);
    expect(retry.generation).not.toBe(first.generation);
    expect(await fixture.run("stop", "--force")).toMatchObject({ exit: 0, result: { running: false } });
    expect(await fixture.run("status")).toMatchObject({ exit: 0, result: { state: "stopped", running: false } });
  } finally { await fixture.cleanup(); }
}, 19_000);

it("does not reuse stale IPC status after a supervisor dies", async () => {
  const fixture = await isolatedManagement();
  try {
    const first = (await fixture.run("start")).result;
    expect(first.running).toBe(true);
    process.kill(first.supervisorPid, "SIGKILL");
    await expect.poll(async () => (await fixture.run("status")).result, { timeout: 3500 }).toMatchObject({
      running: false, state: "stopped",
    });
    await expect.poll(async () => {
      try {
        await fetch(first.addresses[0]!);
        return false;
      } catch { return true; }
    }, { timeout: 3500 }).toBe(true);
    const next = (await fixture.run("start")).result;
    expect(next.running).toBe(true);
    expect(next.generation).not.toBe(first.generation);
    // The current endpoint and authentication token work, but cannot authorize
    // a stop for the former generation even though the product/root/zone match.
    expect(JSON.parse(await fixture.control("status", next.generation))).toMatchObject({
      status: { generation: next.generation, running: true },
    });
    expect(await fixture.control("stop", first.generation)).toBe("");
    expect(await fixture.run("status")).toMatchObject({
      exit: 0, result: { state: "running", running: true, generation: next.generation, pid: next.pid },
    });
  } finally { await fixture.cleanup(); }
}, 12_000);
