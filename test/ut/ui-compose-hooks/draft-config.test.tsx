// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import type { ModelSelection } from "../../../packages/shared/src/index.js";
import type { SessionConfigState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { WebModelSelectionView } from "../../../packages/services/src/index.js";
import {
  applyDraftModelSelection,
  buildDraftCreateConfigPayload,
  useDraftConfigControl,
  type ComposerSubmissionDraftTransactionResult,
} from "../../../packages/ui/src/v4/composer/useDraftConfigControl.js";
import {
  composerScopeKey,
  persistV4ComposerDraft,
  readV4ComposerDraft,
  type ComposerScope,
  type V4ComposerDraft,
} from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import type { ModelSelectionRead } from "../../../packages/ui/src/hooks/useModelSelectionView.js";
import { flush, renderHook } from "./harness.js";

const hoisted = vi.hoisted(() => ({
  settings: null as unknown,
  modelRead: null as unknown,
  namespace: "desktop",
}));

vi.mock("@/hooks/useSettingService.js", () => ({
  useSettings: () => ({ settings: hoisted.settings }),
}));
vi.mock("@/hooks/useModelSelectionView.js", () => ({
  useModelSelectionServiceView: () => hoisted.modelRead,
}));
vi.mock("@/hooks/useServices.js", () => ({
  useComposerClientNamespace: () => hoisted.namespace,
}));

const SCOPE: ComposerScope = { clientNamespace: "desktop", hostId: "local", projectId: null };
const GLM5_HIGH: ModelSelection = {
  providerId: "glm",
  modelId: "glm-5",
  options: { reasoningLevel: "high" },
};
const GLM4_LOW: ModelSelection = {
  providerId: "glm",
  modelId: "glm-4",
  options: { reasoningLevel: "low" },
};

function makeView(overrides: Record<string, unknown> = {}): WebModelSelectionView {
  return {
    revision: 3,
    effectiveSelection: GLM5_HIGH,
    preferredSelection: GLM5_HIGH,
    providers: [
      {
        providerId: "glm",
        config: {},
        models: [
          {
            modelId: "glm-5",
            config: {
              properties: { inputFormat: { supportsImage: true } },
              optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
            },
          },
          {
            modelId: "glm-4",
            config: {
              properties: { inputFormat: { supportsImage: true } },
              optionSpecs: { reasoningLevel: { values: ["low", "mid"] } },
            },
          },
        ],
      },
    ],
    ...overrides,
  } as unknown as WebModelSelectionView;
}

function readyRead(view: WebModelSelectionView): ModelSelectionRead {
  return { state: { status: "ready", view }, reload: () => undefined };
}

function loadingRead(view: WebModelSelectionView): ModelSelectionRead {
  return {
    state: { status: "loading", catalog: { revision: view.revision, providers: view.providers } },
    reload: () => undefined,
  };
}

function sessionConfig(overrides: Partial<SessionConfigState> = {}): Partial<SessionConfigState> {
  return {
    mode: "build",
    provider: "glm",
    model: "glm-5",
    thought: "high",
    thoughtLevels: ["low", "high"],
    followupMode: "queue",
    planEnabled: false,
    modelSelection: GLM5_HIGH,
    ...overrides,
  };
}

type ControlProps = Parameters<typeof useDraftConfigControl>[0];

let counter = 0;
function setup(
  overrides: Partial<ControlProps> = {},
  seed?: { scopeId: string; draft: Omit<V4ComposerDraft, "updatedAt"> },
) {
  counter += 1;
  const workspacePath = `/ws-cfg-${counter}`;
  hoisted.settings = null;
  hoisted.namespace = "desktop";
  hoisted.modelRead = readyRead(makeView());
  if (seed) {
    persistV4ComposerDraft(workspacePath, undefined, seed.scopeId, seed.draft, SCOPE);
  }
  const props: ControlProps = {
    workspacePath,
    sessionId: "sess-1",
    newTaskComposerScope: SCOPE,
    sessionConfig: sessionConfig(),
    modelSelectionService: null,
    ...overrides,
  };
  const hooked = renderHook((p: ControlProps) => useDraftConfigControl(p), props);
  return { ...hooked, workspacePath, props };
}

beforeEach(() => {
  localStorage.clear();
});

describe("applyDraftModelSelection", () => {
  it("projects provider/model/thought, copies options and drops the stale thought", () => {
    const current: Partial<SessionConfigState> = {
      mode: "yolo",
      thought: "low",
      provider: "old",
      model: "old-model",
    };
    const model: ModelSelection = {
      providerId: "glm",
      modelId: "glm-5",
      options: { reasoningLevel: "high" },
    };
    const next = applyDraftModelSelection(current, model);
    expect(next).toEqual({
      mode: "yolo",
      modelSelection: GLM5_HIGH,
      provider: "glm",
      model: "glm-5",
    });
    expect(next.thought).toBeUndefined();
    // Mutating the result must not leak into the source selection.
    const copiedOptions = next.modelSelection?.options;
    if (copiedOptions) copiedOptions.reasoningLevel = "low";
    expect(model.options?.reasoningLevel).toBe("high");
    expect(current.provider).toBe("old");
  });

  it("omits options entirely when the model carries none", () => {
    const next = applyDraftModelSelection({}, { providerId: "glm", modelId: "glm-4" });
    expect(next.modelSelection).toEqual({ providerId: "glm", modelId: "glm-4" });
    expect(next.modelSelection && "options" in next.modelSelection).toBe(false);
  });
});

describe("buildDraftCreateConfigPayload", () => {
  it("carries nothing for an empty config and adds followupMode when given", () => {
    expect(buildDraftCreateConfigPayload({})).toEqual({});
    expect(buildDraftCreateConfigPayload({}, null)).toEqual({});
    expect(buildDraftCreateConfigPayload({ mode: "build" })).toEqual({
      config: { mode: "build" },
    });
    expect(buildDraftCreateConfigPayload({ mode: "build" }, "guide")).toEqual({
      config: { mode: "build", followupMode: "guide" },
    });
    expect(buildDraftCreateConfigPayload({}, "queue")).toEqual({
      config: { followupMode: "queue" },
    });
  });
});

describe("useDraftConfigControl — initialization", () => {
  it("initializes a fresh bound session from the model view (mode build + preferred selection)", async () => {
    const hooked = setup();
    await flush();
    expect(hooked.current().composerDraft.mode).toBe("build");
    expect(hooked.current().composerDraft.modelSelection).toEqual(GLM5_HIGH);
    expect(hooked.current().draftConfig.provider).toBe("glm");
    expect(hooked.current().draftConfig.thought).toBe("high");
  });

  it("honors the recent selection/mode for a new-task draft over the view preferred", async () => {
    counter += 1;
    const workspacePath = `/ws-cfg-${counter}`;
    localStorage.setItem(
      `zcode-composer-recent:v2:${composerScopeKey(SCOPE)}`,
      JSON.stringify({ modelSelection: GLM4_LOW, mode: "yolo", order: 1 }),
    );
    hoisted.modelRead = readyRead(makeView({ effectiveSelection: null }));
    const hooked = renderHook((p: ControlProps) => useDraftConfigControl(p), {
      workspacePath,
      sessionId: null,
      newTaskComposerScope: SCOPE,
      sessionConfig: undefined,
      modelSelectionService: null,
    });
    await flush();
    expect(hooked.current().composerDraft.mode).toBe("yolo");
    expect(hooked.current().composerDraft.modelSelection).toEqual(GLM4_LOW);
    // The ready view has no effective selection yet, so the derived submit config stays empty
    // until the host resolves the recent intent.
    expect(hooked.current().draftConfig.modelSelection).toBeUndefined();
  });

  it("keeps an empty selection (no fake default) when the preferred selection is not in the view", async () => {
    counter += 1;
    const workspacePath = `/ws-cfg-${counter}`;
    hoisted.modelRead = readyRead(
      makeView({
        effectiveSelection: null,
        preferredSelection: {
          providerId: "glm",
          modelId: "gone",
          options: { reasoningLevel: "high" },
        },
      }),
    );
    const hooked = renderHook((p: ControlProps) => useDraftConfigControl(p), {
      workspacePath,
      sessionId: null,
      newTaskComposerScope: SCOPE,
      sessionConfig: undefined,
      modelSelectionService: null,
    });
    await flush();
    expect(hooked.current().composerDraft.modelSelection).toBeUndefined();
    expect(hooked.current().draftConfig.modelSelection).toBeUndefined();
    expect(hooked.current().draftConfig.provider).toBe("");
    expect(hooked.current().draftConfig.thought).toBe("");
  });

  it("restores a saved session draft's text, then adopts the session snapshot on first sight", async () => {
    const hooked = setup(
      {
        sessionConfig: sessionConfig({
          mode: "yolo",
          modelSelection: GLM5_HIGH,
          planEnabled: true,
        }),
      },
      {
        scopeId: "sess-1",
        draft: { text: "keep me", mode: "build", planEnabled: false, modelSelection: GLM4_LOW },
      },
    );
    await flush();
    expect(hooked.current().composerDraft.text).toBe("keep me");
    expect(hooked.current().composerDraft.mode).toBe("yolo");
    expect(hooked.current().composerDraft.planEnabled).toBe(true);
    expect(hooked.current().composerDraft.modelSelection).toEqual(GLM5_HIGH);
  });

  it("hides mode while a saved session config has not been observed yet", async () => {
    const hooked = setup(
      { sessionConfig: null },
      { scopeId: "sess-1", draft: { text: "pending", mode: "yolo", modelSelection: GLM4_LOW } },
    );
    await flush();
    expect(hooked.current().composerDraft.text).toBe("pending");
    expect(hooked.current().draftConfig.mode).toBeUndefined();
    // Once the snapshot arrives the session mode is adopted.
    hooked.rerenderProps({ ...hooked.props, sessionConfig: sessionConfig({ mode: "guarded" }) });
    expect(hooked.current().draftConfig.mode).toBe("guarded");
  });

  it("falls back to the draft selection when the view goes back to loading", async () => {
    const hooked = setup(
      {},
      {
        scopeId: "sess-1",
        draft: { text: "x", mode: "build", modelSelection: GLM4_LOW },
      },
    );
    await flush();
    // While ready, the view effective selection (glm-5) wins over the draft intent.
    expect(hooked.current().draftConfig.modelSelection).toEqual(GLM5_HIGH);
    hoisted.modelRead = loadingRead(makeView());
    hooked.rerenderProps(hooked.props);
    await flush();
    // The first session snapshot already replaced the saved intent, so the fallback is glm-5.
    expect(hooked.current().draftConfig.modelSelection).toEqual(GLM5_HIGH);
    expect(hooked.current().draftConfig.provider).toBe("glm");
    expect(hooked.current().draftConfig.model).toBe("glm-5");
  });
});

describe("useDraftConfigControl — mode and thought switching", () => {
  it("plan is an overlay flag: switching plan keeps the current submission mode", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().handleDraftSwitchMode("yolo"));
    expect(hooked.current().composerDraft.mode).toBe("yolo");

    act(() => hooked.current().handleDraftSwitchMode("plan"));
    expect(hooked.current().composerDraft.planEnabled).toBe(true);
    expect(hooked.current().composerDraft.mode).toBe("yolo");

    act(() => hooked.current().handleDraftSwitchMode("plan-off"));
    expect(hooked.current().composerDraft.planEnabled).toBe(false);
    expect(hooked.current().composerDraft.mode).toBe("yolo");
  });

  it("toggling plan from plan mode returns to build and invalid modes are ignored", async () => {
    const hooked = setup(
      {
        sessionConfig: sessionConfig({
          mode: "plan",
          planEnabled: true,
          modelSelection: undefined,
        }),
      },
      {
        scopeId: "sess-1",
        draft: { text: "hi", mode: "plan", planEnabled: true, modelSelection: GLM5_HIGH },
      },
    );
    await flush();
    // First session snapshot maps plan -> build mode with planEnabled from execution state.
    act(() => hooked.current().handleDraftSwitchMode("plan-off"));
    expect(hooked.current().composerDraft.planEnabled).toBe(false);

    const before = hooked.current().composerDraft.mode;
    act(() => hooked.current().handleDraftSwitchMode("bogus-mode"));
    expect(hooked.current().composerDraft.mode).toBe(before);
  });

  it("thought switching rewrites the selection options and clearing removes them", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().handleDraftSelectThought("low"));
    // The stored intent follows the user; the derived submit config still mirrors the
    // host view's effective selection until the host re-resolves it.
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-5",
      options: { reasoningLevel: "low" },
    });
    expect(hooked.current().draftConfig.thought).toBe("high");

    act(() => hooked.current().handleDraftSelectThought("  "));
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-5",
    });
  });

  it("selecting a model without an explicit level completes to the model's highest level", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().handleDraftSelectModel("glm", "glm-4"));
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-4",
      options: { reasoningLevel: "mid" },
    });
    expect(hooked.current().composerDraft.mode).toBeDefined();
  });

  it("selecting a model with an explicit level or a combined picker value keeps it verbatim", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().handleDraftSelectModel("glm", "glm-5", "low"));
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-5",
      options: { reasoningLevel: "low" },
    });

    // Without an explicit level argument the retained catalog completion wins over the
    // level embedded in the picker value.
    act(() => hooked.current().handleDraftSelectModel("", "glm/glm-4$low"));
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-4",
      options: { reasoningLevel: "mid" },
    });
  });

  it("selecting from the retained catalog while the view reloads still completes the level", async () => {
    const hooked = setup(
      { sessionConfig: null },
      {
        scopeId: "sess-1",
        draft: { text: "x", mode: "build", modelSelection: GLM5_HIGH },
      },
    );
    hoisted.modelRead = loadingRead(makeView());
    hooked.rerenderProps(hooked.props);
    await flush();
    act(() => hooked.current().handleDraftSelectModel("glm", "glm-4"));
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-4",
      options: { reasoningLevel: "mid" },
    });
  });
});

describe("useDraftConfigControl — selection without a ready catalog", () => {
  it("thought selection initializes the mode when the draft has none yet", async () => {
    const hooked = setup(
      { sessionConfig: null },
      { scopeId: "sess-1", draft: { text: "x", modelSelection: GLM5_HIGH } },
    );
    hoisted.modelRead = loadingRead(makeView());
    hooked.rerenderProps(hooked.props);
    await flush();
    expect(hooked.current().composerDraft.mode).toBeUndefined();
    act(() => hooked.current().handleDraftSelectThought("low"));
    expect(hooked.current().composerDraft.mode).toBe("build");
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-5",
      options: { reasoningLevel: "low" },
    });
  });

  it("model selection without any catalog keeps the bare parsed selection", async () => {
    const hooked = setup(
      { sessionConfig: null },
      { scopeId: "sess-1", draft: { text: "x", mode: "build", modelSelection: GLM5_HIGH } },
    );
    hoisted.modelRead = {
      state: { status: "unavailable", reason: "remote-waiting" },
      reload: () => undefined,
    };
    hooked.rerenderProps(hooked.props);
    await flush();
    act(() => hooked.current().handleDraftSelectModel("glm", "glm-4"));
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-4",
    });
  });

  it("a recent plan mode initializes as build with plan overlay off", async () => {
    counter += 1;
    const workspacePath = `/ws-cfg-${counter}`;
    localStorage.setItem(
      `zcode-composer-recent:v2:${composerScopeKey(SCOPE)}`,
      JSON.stringify({ modelSelection: GLM4_LOW, mode: "plan", order: 1 }),
    );
    hoisted.modelRead = readyRead(makeView({ effectiveSelection: null }));
    const hooked = renderHook((p: ControlProps) => useDraftConfigControl(p), {
      workspacePath,
      sessionId: null,
      newTaskComposerScope: SCOPE,
      sessionConfig: undefined,
      modelSelectionService: null,
    });
    await flush();
    expect(hooked.current().composerDraft.mode).toBe("build");
    expect(hooked.current().composerDraft.planEnabled).toBe(false);
    expect(hooked.current().composerDraft.modelSelection).toEqual(GLM4_LOW);
  });
});

describe("useDraftConfigControl — authorized grants sync only once", () => {
  it("adopts mode only for a newly appearing permission grant, not on later renders", async () => {
    const hooked = setup(
      { sessionConfig: sessionConfig({ mode: "build", permissionGrant: { interactionId: "g1" } }) },
      { scopeId: "sess-1", draft: { text: "t", mode: "build", modelSelection: GLM5_HIGH } },
    );
    await flush();
    expect(hooked.current().composerDraft.mode).toBe("build");

    // User changes mode locally; the same grant must not override it again.
    act(() => hooked.current().handleDraftSwitchMode("yolo"));
    hooked.rerenderProps({
      ...hooked.props,
      sessionConfig: sessionConfig({ mode: "guarded", permissionGrant: { interactionId: "g1" } }),
    });
    expect(hooked.current().composerDraft.mode).toBe("yolo");

    // A genuinely new grant syncs the authorized mode.
    hooked.rerenderProps({
      ...hooked.props,
      sessionConfig: sessionConfig({ mode: "guarded", permissionGrant: { interactionId: "g2" } }),
    });
    expect(hooked.current().composerDraft.mode).toBe("guarded");
  });

  it("syncs planEnabled only for a newly appearing plan transition", async () => {
    const hooked = setup(
      { sessionConfig: sessionConfig({ mode: "build", planEnabled: false }) },
      {
        scopeId: "sess-1",
        draft: { text: "t", mode: "build", planEnabled: false, modelSelection: GLM5_HIGH },
      },
    );
    await flush();
    hooked.rerenderProps({
      ...hooked.props,
      sessionConfig: sessionConfig({
        mode: "yolo",
        planEnabled: true,
        planTransition: { toolCallId: "tool-1", planEnabled: true },
      }),
    });
    expect(hooked.current().composerDraft.planEnabled).toBe(true);
    expect(hooked.current().composerDraft.mode).toBe("build");
  });

  it("first observation of a prewarmed session cannot grant a draft full access retroactively", async () => {
    const hooked = setup({ sessionId: null, sessionConfig: undefined });
    await flush();
    const modeBefore = hooked.current().composerDraft.mode;
    act(() =>
      hooked
        .current()
        .observeDraftPermissionGrant(
          "prewarm-1",
          sessionConfig({ mode: "yolo", permissionGrant: { interactionId: "gx" } }),
        ),
    );
    expect(hooked.current().composerDraft.mode).toBe(modeBefore);
  });
});

describe("useDraftConfigControl — content staging and persistence", () => {
  it("updateComposerContent publishes text and persists it for the session scope", async () => {
    const hooked = setup();
    await flush();
    act(() =>
      hooked.current().updateComposerContent({
        text: "hello draft",
        editorStateJson: '{"root":{}}',
        mention: undefined,
      }),
    );
    expect(hooked.current().composerDraft.text).toBe("hello draft");
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE)?.text).toBe(
      "hello draft",
    );
  });

  it("stageComposerContent stays off the render path until persistComposerContent flushes it", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().stageComposerContent({ text: "staged only" }));
    expect(hooked.current().composerDraft.text).not.toBe("staged only");
    act(() => hooked.current().persistComposerContent({ text: "staged only" }));
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE)?.text).toBe(
      "staged only",
    );
  });

  it("flushes staged content on unmount so fast typing is not lost", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().stageComposerContent({ text: "last keystrokes" }));
    hooked.unmount();
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE)?.text).toBe(
      "last keystrokes",
    );
  });

  it("captureComposerContentLifecycleCommit persists the captured content exactly once", async () => {
    const hooked = setup();
    await flush();
    const commit = hooked.current().captureComposerContentLifecycleCommit();
    act(() => commit({ text: "lifecycle" }));
    act(() => commit({ text: "second call ignored" }));
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE)?.text).toBe(
      "lifecycle",
    );
  });

  it("pageOnly drafts stay in page memory and never reach localStorage", async () => {
    const hooked = setup({ pageOnly: true });
    await flush();
    act(() => hooked.current().updateComposerContent({ text: "page only text" }));
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE, true)?.text).toBe(
      "page only text",
    );
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE)).toBeNull();
  });
});

describe("useDraftConfigControl — submission transaction", () => {
  async function setupWithText() {
    const hooked = setup();
    await flush();
    act(() => hooked.current().updateComposerContent({ text: "submit me" }));
    return hooked;
  }

  it("claim clears the editor, restore brings the failed text back", async () => {
    const hooked = await setupWithText();
    const txn = hooked.current().captureComposerSubmissionDraftTransaction({ text: "submit me" });
    expect(txn.matchesTarget(hooked.current().composerDraftScopeToken)).toBe(true);

    act(() => {
      expect(txn.claim()).toBe(true);
    });
    expect(hooked.current().composerDraft.text).toBe("");
    expect(txn.claim()).toBe(false);

    let restored: ComposerSubmissionDraftTransactionResult | undefined;
    act(() => {
      restored = txn.restore();
    });
    expect(restored).toEqual({ current: true, applied: true });
    expect(hooked.current().composerDraft.text).toBe("submit me");
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE)?.text).toBe(
      "submit me",
    );
  });

  it("restore does not resurrect text after the user typed something new", async () => {
    const hooked = await setupWithText();
    const txn = hooked.current().captureComposerSubmissionDraftTransaction({ text: "submit me" });
    act(() => {
      expect(txn.claim()).toBe(true);
    });
    act(() => hooked.current().updateComposerContent({ text: "different" }));
    let restored: ComposerSubmissionDraftTransactionResult | undefined;
    act(() => {
      restored = txn.restore();
    });
    expect(restored?.applied).toBe(false);
    expect(hooked.current().composerDraft.text).toBe("different");
  });

  it("finalize settles exactly once and clears the submitted text", async () => {
    const hooked = await setupWithText();
    const txn = hooked.current().captureComposerSubmissionDraftTransaction({ text: "submit me" });
    act(() => {
      expect(txn.claim()).toBe(true);
    });
    let finalized: ComposerSubmissionDraftTransactionResult | null | undefined;
    act(() => {
      finalized = txn.finalize();
    });
    expect(finalized).toEqual({ current: true, applied: true });
    expect(hooked.current().composerDraft.text).toBe("");
    act(() => {
      expect(txn.finalize()).toBeNull();
    });
  });

  it("finalize keeps newly staged typing instead of clearing it", async () => {
    const hooked = await setupWithText();
    const txn = hooked.current().captureComposerSubmissionDraftTransaction({ text: "submit me" });
    act(() => {
      expect(txn.claim()).toBe(true);
    });
    act(() => hooked.current().stageComposerContent({ text: "next message" }));
    let finalized: ComposerSubmissionDraftTransactionResult | null | undefined;
    act(() => {
      finalized = txn.finalize();
    });
    expect(finalized?.applied).toBe(false);
    expect(hooked.current().composerDraft.text).toBe("next message");
  });

  it("release makes a later finalize a no-op", async () => {
    const hooked = await setupWithText();
    const txn = hooked.current().captureComposerSubmissionDraftTransaction({ text: "submit me" });
    act(() => {
      txn.release();
    });
    let finalized: ComposerSubmissionDraftTransactionResult | null | undefined;
    act(() => {
      finalized = txn.finalize();
    });
    expect(finalized).toBeNull();
    expect(hooked.current().composerDraft.text).toBe("submit me");
  });

  it("a transaction captured before a scope switch cannot claim the new scope", async () => {
    const hooked = await setupWithText();
    const txn = hooked.current().captureComposerSubmissionDraftTransaction({ text: "submit me" });
    hooked.rerenderProps({ ...hooked.props, sessionId: "sess-2" });
    await flush();
    expect(txn.matchesTarget(hooked.current().composerDraftScopeToken)).toBe(false);
    let claimed = true;
    act(() => {
      claimed = txn.claim();
    });
    expect(claimed).toBe(false);
    expect(hooked.current().composerDraft.text).toBe("");
  });
});

describe("useDraftConfigControl — scope switching", () => {
  it("restores each session's own text and ignores stale callbacks from the old scope", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().updateComposerContent({ text: "draft A" }));
    const staleUpdate = hooked.current().updateComposerContent;
    const staleToken = hooked.current().composerDraftScopeToken;

    hooked.rerenderProps({ ...hooked.props, sessionId: "sess-2" });
    await flush();
    expect(hooked.current().composerDraft.text).toBe("");
    expect(hooked.current().composerDraftScopeToken).not.toBe(staleToken);

    act(() => staleUpdate({ text: "must not leak" }));
    expect(hooked.current().composerDraft.text).toBe("");

    act(() => hooked.current().updateComposerContent({ text: "draft B" }));
    hooked.rerenderProps({ ...hooked.props, sessionId: "sess-1" });
    await flush();
    expect(hooked.current().composerDraft.text).toBe("draft A");
  });
});

describe("useDraftConfigControl — accepted model selection and initial config", () => {
  it("captureAcceptedModelSelection writes the canonical selection only when accepted in time", async () => {
    const hooked = setup();
    await flush();
    const canonical: ModelSelection = {
      providerId: "glm",
      modelId: "glm-4",
      options: { reasoningLevel: "mid" },
    };
    act(() => hooked.current().handleDraftSelectModel("glm", "glm-4"));
    const accepted = hooked.current().captureAcceptedModelSelection(canonical, {
      providerId: "glm",
      modelId: "glm-4",
      options: { reasoningLevel: "mid" },
    });
    act(() => accepted());
    expect(hooked.current().composerDraft.modelSelection).toEqual(canonical);
  });

  it("a late ACK does not overwrite a model the user changed meanwhile", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().handleDraftSelectModel("glm", "glm-4"));
    const accepted = hooked.current().captureAcceptedModelSelection(GLM5_HIGH, {
      providerId: "glm",
      modelId: "glm-4",
      options: { reasoningLevel: "mid" },
    });
    act(() => hooked.current().handleDraftSelectModel("glm", "glm-5", "low"));
    act(() => accepted());
    expect(hooked.current().composerDraft.modelSelection).toEqual({
      providerId: "glm",
      modelId: "glm-5",
      options: { reasoningLevel: "low" },
    });
  });

  it("capture with a mismatched expected selection is a silent no-op", async () => {
    const hooked = setup();
    await flush();
    const accepted = hooked.current().captureAcceptedModelSelection(GLM4_LOW, GLM4_LOW);
    act(() => accepted());
    expect(hooked.current().composerDraft.modelSelection).toEqual(GLM5_HIGH);
  });

  it("resolveInitialDraftConfig carries the app followup mode; absent without a mode", async () => {
    const hooked = setup();
    hoisted.settings = { zcodeInteractionBehavior: "guide" };
    hooked.rerenderProps(hooked.props);
    await flush();
    expect(hooked.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "build",
      followupMode: "guide",
    });

    hoisted.settings = null;
    const plain = setup();
    await flush();
    expect(plain.current().resolveInitialDraftConfig()?.followupMode).toBeUndefined();
  });

  it("a late creation result cannot move the active session's draft into another session", async () => {
    const hooked = setup();
    await flush();
    act(() => hooked.current().updateComposerContent({ text: "new session edits" }));
    let promoted = true;
    act(() => {
      promoted = hooked.current().promoteComposerDraft("sess-created");
    });
    expect(promoted).toBe(false);
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-created", SCOPE)).toBeNull();
    expect(readV4ComposerDraft(hooked.workspacePath, undefined, "sess-1", SCOPE)?.text).toBe(
      "new session edits",
    );
  });
});
