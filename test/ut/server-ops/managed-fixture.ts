import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AIReqCatalogue } from "../../../packages/server/src/aireq/catalogue-source.js";
import { HandoffQueue } from "../../../packages/server/src/aireq/handoff-queue.js";
import { fileTransfer, readYellowHandoffStatus } from "../../../packages/server/src/aireq/handoff-sender.js";
import { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import { runProductCli } from "../../../packages/server/src/production/managed-service/cli.js";
import { StartupDiagnostics } from "../../../packages/server/src/production/startup-diagnostics.js";

// A real listener, exclusive SQLite writer and handoff queue. The background child
// is a gated local task, not a model or a simulated SDK.
await runProductCli({ args: Bun.argv.slice(2), version: "test-management", start: async (deployment) => {
  const { root, zone } = deployment;
  if (zone === "red" && existsSync(join(deployment.productRoot!, "red-unavailable"))) {
    while (existsSync(join(deployment.productRoot!, "red-start-gate"))) await Bun.sleep(20);
    throw new Error("red listener unavailable");
  }
  const refusal = join(deployment.productRoot!, "reject-port");
  if (existsSync(refusal) && Number(await readFile(refusal, "utf8")) === deployment.port) {
    throw new Error("candidate listener failed after preflight");
  }
  if (existsSync(join(dirname(deployment.productRoot ?? root), "reported-failure"))) {
    const startup = new StartupDiagnostics("managed-worker", "test-management", {
      product: "aireq", zone, productRoot: deployment.productRoot ?? root,
    });
    startup.stage = "listen";
    const error = Object.assign(new Error("reported bind failure"), { code: "EADDRINUSE" });
    startup.failure(error);
    throw error;
  }
  const store = new ProductionStore(zone, root, deployment.exchange);
  const previousWriter = store.get<number>("test-last-closed-writer");
  store.set("test-start-count", (store.get<number>("test-start-count") ?? 0) + 1);
  const catalogue: AIReqCatalogue = { projects: [], requirements: [], details: new Map(), failures: [] };
  const handoff = zone === "yellow" ? new HandoffQueue(store, fileTransfer(store), async () => {
    while (existsSync(join(root, "handoff-gate"))) await Bun.sleep(20);
    return catalogue;
  }, () => ({ projects: [] }), () => {}) : undefined;
  const stopChild = new AbortController();
  let child: Promise<void> | undefined;
  let draining = false;
  const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/writer") return Response.json({ previousWriter });
    if (url.pathname === "/child" && request.method === "POST") {
      if (draining || child) return new Response(null, { status: 409 });
      child = (async () => {
        while (!stopChild.signal.aborted && existsSync(join(root, "in-flight"))) await Bun.sleep(20);
        if (!stopChild.signal.aborted) await writeFile(join(root, "child-complete"), "");
      })().finally(() => { child = undefined; });
      return new Response("parent-complete");
    }
    if (url.pathname === "/handoff" && request.method === "POST" && handoff) {
      if (draining) return new Response(null, { status: 409 });
      handoff.wake();
      return new Response(null, { status: 202 });
    }
    return new Response(zone);
  } });
  return {
    stop: async () => {
      try {
        stopChild.abort();
        await child;
        await handoff?.stop(true);
        await listener.stop(true);
        if (existsSync(join(root, "close-gate"))) {
          await writeFile(join(root, "writer-closing"), "");
          while (existsSync(join(root, "close-gate"))) await Bun.sleep(20);
        }
        store.set("test-last-closed-writer", process.pid);
        await writeFile(join(root, "closed"), "");
      } finally { store.db.close(); }
    },
    activeTasks: () => Number(Boolean(child)) + (handoff?.active ?? 0),
    beginDrain: () => {
      draining = true;
      handoff?.pause();
      // 仅此测试实例暂停停机确认，管理进程超时后由测试释放。
      const gate = join(root, "drain-gate");
      while (existsSync(gate)) Bun.sleepSync(10);
    },
    handoff: () => ({ draining, transfer: handoff && readYellowHandoffStatus(store) }),
    modelProbe: () => ({ checkedAt: "2026-02-01T12:00:00.000Z", available: false, reason: "not-configured" }),
    addresses: [listener.url.href],
  };
} });
