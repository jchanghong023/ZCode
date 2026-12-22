import { join } from "node:path";
import { expect, it } from "bun:test";
import {
  scoutFile,
  watchOmpChildStatus,
  type OmpAgentRef,
  type OmpAgentRegistry,
} from "../../../packages/server/src/production/omp-native-events.js";

function scoutObservation() {
  type State = "idle" | "running";
  type RegistryListener = Parameters<OmpAgentRegistry["onChange"]>[0];
  const statusListeners = new Set<(state: State) => void>();
  const registryListeners = new Set<RegistryListener>();
  const file = join("chat-history", "planning.jsonl");
  const runningSession = {
    messages: [],
    isStreaming: true,
    subscribeRunState(listener: (state: State) => void) {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
  const ref: OmpAgentRef = {
    id: "reviewer-1",
    kind: "sub",
    parentSessionKey: "web-parent",
    status: "idle",
    history: { rootSessionId: "native-parent" },
    session: runningSession,
    sessionFile: scoutFile(file, "reviewer-1"),
  };
  const refs = new Map([[ref.id, ref]]);
  const registry: OmpAgentRegistry = {
    get: (id) => refs.get(id),
    list: () => [...refs.values()],
    onChange(listener) {
      registryListeners.add(listener);
      return () => {
        registryListeners.delete(listener);
      };
    },
  };
  const projected: Array<[string, boolean]> = [];
  const scout = { status: "success" as const, task: "Check the source material" };
  let owned = true;
  const off = watchOmpChildStatus(
    registry,
    {
      file,
      nativeId: "native-parent",
      session: { instanceKey: "web-parent" },
      children: new Set<string>(),
      scouts: new Map([[ref.id, scout]]),
      onScout: (update, changed) => projected.push([update.status, changed]),
    },
    undefined,
    () => owned,
  );
  function refresh() {
    for (const listener of registryListeners) listener({ type: "status_changed", ref });
  }
  function runState(state: State) {
    runningSession.isStreaming = state === "running";
    for (const listener of statusListeners) listener(state);
  }
  return {
    off,
    projected,
    ref,
    refs,
    refresh,
    runState,
    replaceJournal: () => {
      owned = false;
    },
  };
}

it("keeps a Scout visibly running after a premature registry idle event, then restores its recorded result", () => {
  const f = scoutObservation();
  f.refresh();
  f.runState("running");
  expect(f.projected).toEqual([["running", true]]);
  f.runState("idle");
  expect(f.projected).toEqual([
    ["running", true],
    ["success", true],
  ]);
  f.off?.();
  f.refresh();
  expect(f.projected).toEqual([
    ["running", true],
    ["success", true],
  ]);
});

it.each(["registry replacement", "native session replacement", "parent journal replacement"])(
  "does not apply a pending Scout idle event after %s",
  (change) => {
    const f = scoutObservation();
    f.refresh();
    if (change === "registry replacement") f.refs.set(f.ref.id, { ...f.ref });
    else if (change === "native session replacement") f.ref.session = { messages: [] };
    else f.replaceJournal();
    f.runState("idle");
    expect(f.projected).toEqual([["running", true]]);
    f.off?.();
  },
);
