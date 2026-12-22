// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "bun:test";
import type { ModelSelection } from "../../../packages/shared/src/index.js";
import type { SessionConfigState } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { WebModelSelectionView } from "../../../packages/services/src/index.js";
import type { ModelSelectionRead } from "../../../packages/ui/src/hooks/useModelSelectionView.js";
import {
  persistV4ComposerDraft,
  readV4ComposerDraft,
  V4_DRAFT_SCOPE_ROOT,
  type ComposerScope,
  type V4ComposerDraft,
} from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import { useDraftConfigControl } from "../../../packages/ui/src/v4/composer/useDraftConfigControl.js";
import { act, renderHook } from "../ui-compose-hooks/harness.js";

const host = vi.hoisted(() => ({ read: undefined as ModelSelectionRead | undefined }));
vi.mock("@/hooks/useSettingService.js", () => ({ useSettings: () => ({ settings: null }) }));
vi.mock("@/hooks/useModelSelectionView.js", () => ({
  useModelSelectionServiceView: () => host.read,
}));

const SCOPE: ComposerScope = { clientNamespace: "desktop", hostId: "local", projectId: null };
const HIGH: ModelSelection = {
  providerId: "catalog",
  modelId: "example",
  options: { reasoningLevel: "high" },
};
const LOW: ModelSelection = { ...HIGH, options: { reasoningLevel: "low" } };
const CATALOG: WebModelSelectionView = {
  revision: 1,
  preferredSelection: HIGH,
  effectiveSelection: HIGH,
  providers: [
    {
      providerId: "catalog",
      config: {},
      models: [
        {
          modelId: "example",
          config: {
            properties: { inputFormat: { supportsImage: true } },
            optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
          },
        },
      ],
    },
  ],
};
const reload = () => {};
type Props = Parameters<typeof useDraftConfigControl>[0];
const CONFIG: Partial<SessionConfigState> = {
  mode: "build",
  planEnabled: false,
  modelSelection: HIGH,
};
const WORKSPACE = "/config-flow/workspace";

function setup(
  initial: Partial<Props> = {},
  saved: Omit<V4ComposerDraft, "updatedAt"> = { text: "original draft", mode: "build" },
) {
  const props: Props = {
    sessionId: "A",
    workspacePath: WORKSPACE,
    newTaskComposerScope: SCOPE,
    sessionConfig: CONFIG,
    modelSelectionService: null,
    ...initial,
  };
  persistV4ComposerDraft(
    props.workspacePath,
    props.workspaceIdentity,
    props.sessionId ?? V4_DRAFT_SCOPE_ROOT,
    saved,
    SCOPE,
  );
  const view = renderHook(useDraftConfigControl, props);
  return {
    ...view,
    update: (next: Partial<Props>) => view.rerenderProps({ ...props, ...next }),
    disk: (id = props.sessionId ?? V4_DRAFT_SCOPE_ROOT) =>
      readV4ComposerDraft(props.workspacePath, props.workspaceIdentity, id, SCOPE),
  };
}

beforeEach(() => {
  localStorage.clear();
  host.read = { state: { status: "loading" }, reload };
});

describe("draft permission and catalog transitions", () => {
  it.each([
    { snapshotMode: "plan", expectedPlan: true },
    { snapshotMode: "unknown-permission", expectedPlan: false },
  ])(
    "uses safe permissions when reopening a session with snapshot mode $snapshotMode",
    ({ snapshotMode, expectedPlan }) => {
      const view = setup(
        { sessionConfig: { mode: snapshotMode, modelSelection: HIGH } },
        { text: "retained text", mode: "yolo", planEnabled: true, modelSelection: LOW },
      );
      expect(view.current().resolveInitialDraftConfig()).toMatchObject({
        mode: "build",
        planEnabled: expectedPlan,
        modelSelection: HIGH,
      });
      expect(view.disk()).toMatchObject({
        text: "retained text",
        mode: "build",
        planEnabled: expectedPlan,
        modelSelection: HIGH,
      });
    },
  );

  it("applies independent new permission and plan events without losing staged input, and does not undo them when the events disappear", () => {
    const view = setup();
    act(() => view.current().stageComposerContent({ text: "still typing" }));
    view.update({
      sessionConfig: {
        ...CONFIG,
        mode: "guarded",
        permissionGrant: { interactionId: "grant-new" },
        planEnabled: true,
        planTransition: { toolCallId: "plan-new", planEnabled: true },
      },
    });
    expect(view.disk()).toMatchObject({ text: "still typing", mode: "guarded", planEnabled: true });
    view.update({ sessionConfig: CONFIG });
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "guarded",
      planEnabled: true,
    });
    view.update({
      sessionConfig: { ...CONFIG, mode: "edit", permissionGrant: { interactionId: "grant-after" } },
    });
    expect(view.disk()).toMatchObject({ text: "still typing", mode: "edit", planEnabled: true });
  });

  it("fills the missing root model when the catalog becomes ready without resetting saved permission or plan", () => {
    const view = setup(
      { sessionId: null, sessionConfig: null },
      { text: "new task details", mode: "guarded", planEnabled: true },
    );
    expect(view.current().composerDraft.modelSelection).toBeUndefined();
    host.read = { state: { status: "ready", view: CATALOG }, reload };
    view.update({});
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "guarded",
      planEnabled: true,
      modelSelection: HIGH,
    });
    expect(view.disk()).toMatchObject({
      text: "new task details",
      mode: "guarded",
      planEnabled: true,
      modelSelection: HIGH,
    });
  });

  it("does not write a stale accepted selection for another reasoning level or another conversation", () => {
    const view = setup();
    const acceptedForLow = view.current().captureAcceptedModelSelection(LOW);
    act(acceptedForLow);
    expect(view.disk()?.modelSelection).toEqual(HIGH);
    const acceptCanonical = view.current().captureAcceptedModelSelection(LOW, HIGH);
    view.update({ sessionId: "B", sessionConfig: { ...CONFIG, modelSelection: LOW } });
    act(() => view.current().updateComposerContent({ text: "B content" }));
    act(acceptCanonical);
    expect(view.disk("A")).toMatchObject({ text: "original draft", modelSelection: HIGH });
    expect(view.disk("B")?.text).toBe("B content");
  });
});

describe("draft ownership across delayed transaction callbacks", () => {
  it("declines a claim if newer input was staged after capture but before admission", () => {
    const view = setup();
    const submission = view
      .current()
      .captureComposerSubmissionDraftTransaction({ text: "original draft" });
    act(() => view.current().stageComposerContent({ text: "revised before admission" }));
    act(() => {
      expect(submission.claim()).toBe(false);
    });
    view.unmount();
    expect(view.disk()?.text).toBe("revised before admission");
  });

  it("can finalize a previously restored draft without resurrecting the sent text", () => {
    const view = setup();
    const submission = view.current().captureComposerSubmissionDraftTransaction({
      text: "original draft",
      editorStateJson: '{"root":{}}',
    });
    act(() => {
      expect(submission.claim()).toBe(true);
    });
    act(() => {
      expect(submission.restore()).toEqual({ current: true, applied: true });
    });
    expect(view.disk()).toMatchObject({ text: "original draft", editorStateJson: '{"root":{}}' });
    act(() => {
      expect(submission.finalize()).toEqual({ current: true, applied: true });
    });
    expect(view.current().composerDraft.text).toBe("");
    expect(view.disk()).toBeNull();
  });

  it("does not erase edits to restored text when a late authoritative result arrives", () => {
    const view = setup();
    const submission = view
      .current()
      .captureComposerSubmissionDraftTransaction({ text: "original draft" });
    act(() => {
      expect(submission.claim()).toBe(true);
    });
    act(() => {
      expect(submission.restore().applied).toBe(true);
    });
    act(() =>
      view.current().updateComposerContent({ text: "original draft with user corrections" }),
    );
    act(() => {
      expect(submission.finalize()?.applied).toBe(false);
    });
    expect(view.disk()?.text).toBe("original draft with user corrections");
  });

  it("settles a claimed draft's persisted state after switching to a different conversation", () => {
    const view = setup();
    const submission = view
      .current()
      .captureComposerSubmissionDraftTransaction({ text: "original draft" });
    act(() => {
      expect(submission.claim()).toBe(true);
    });
    view.update({ sessionId: "B" });
    act(() => view.current().updateComposerContent({ text: "a different conversation" }));
    act(() => {
      expect(submission.restore()).toEqual({ current: false, applied: true });
    });
    expect(view.disk("A")?.text).toBe("original draft");
    act(() => {
      expect(submission.finalize()).toEqual({ current: false, applied: true });
    });
    expect(view.disk("A")).toBeNull();
    expect(view.current().composerDraft.text).toBe("a different conversation");
    expect(view.disk("B")?.text).toBe("a different conversation");
  });

  it("does not let stale input or autosave callbacks leak across a switch away and back", () => {
    const view = setup();
    const oldOwner = view.current();
    view.update({ sessionId: "B" });
    view.update({ sessionId: "A" });
    act(() => {
      oldOwner.stageComposerContent({ text: "stale input" });
      oldOwner.persistComposerContent({ text: "stale autosave" });
    });
    expect(view.disk()?.text).toBe("original draft");
    act(() => view.current().persistComposerContent({ text: "fresh autosave" }));
    expect(view.disk()?.text).toBe("fresh autosave");
  });
});
