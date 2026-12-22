// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ModelSelection } from "../../../packages/shared/src/index.js";
import type { ModelSelectionRead } from "../../../packages/ui/src/hooks/useModelSelectionView.js";
import {
  getV4ComposerDraftStorageKey,
  persistV4ComposerDraft,
  readV4ComposerDraft,
  V4_DRAFT_SCOPE_ROOT,
  type ComposerScope,
  type V4ComposerDraft,
} from "../../../packages/ui/src/v4/composer/composerDraftStore.js";
import {
  useDraftConfigControl,
  type DraftConfigControl,
} from "../../../packages/ui/src/v4/composer/useDraftConfigControl.js";
import { render } from "../support/render.js";

const host = vi.hoisted(() => ({ read: undefined as ModelSelectionRead | undefined }));
vi.mock("@/hooks/useSettingService.js", () => ({ useSettings: () => ({ settings: null }) }));
vi.mock("@/hooks/useServices.js", () => ({ useComposerClientNamespace: () => "desktop" }));
vi.mock("@/hooks/useModelSelectionView.js", () => ({
  useModelSelectionServiceView: () => host.read,
}));

const SCOPE: ComposerScope = {
  clientNamespace: "desktop",
  hostId: "local",
  projectId: "requirements",
};
const HIGH: ModelSelection = {
  providerId: "catalog",
  modelId: "reasoner",
  options: { reasoningLevel: "high" },
};
const LOW: ModelSelection = { ...HIGH, options: { reasoningLevel: "low" } };
const NO_OPTIONS: ModelSelection = { providerId: "catalog", modelId: "quick" };
const reload = () => undefined;
let nextWorkspace = 0;
type Props = Parameters<typeof useDraftConfigControl>[0];

function fixture(pageOnly = false) {
  const props: Props = {
    workspacePath: `/new-task-draft-${++nextWorkspace}`,
    sessionId: null,
    newTaskComposerScope: SCOPE,
    modelSelectionService: null,
    pageOnly,
  };
  function mount(initial: Partial<Props> = {}) {
    let owner: DraftConfigControl | undefined;
    function Probe({ input }: { input: Props }) {
      owner = useDraftConfigControl(input);
      return null;
    }
    const view = render(<Probe input={{ ...props, ...initial }} />);
    return {
      current: () => {
        if (!owner) throw new Error("Draft hook did not render");
        return owner;
      },
      route: (next: Partial<Props>) =>
        view.rerender(<Probe input={{ ...props, ...initial, ...next }} />),
      unmount: view.unmount,
    };
  }
  return {
    mount,
    workspacePath: props.workspacePath,
    seed: (
      draft: Omit<V4ComposerDraft, "updatedAt">,
      id = V4_DRAFT_SCOPE_ROOT,
      inPage = pageOnly,
    ) => persistV4ComposerDraft(props.workspacePath, undefined, id, draft, SCOPE, inPage),
    saved: (id = V4_DRAFT_SCOPE_ROOT, inPage = pageOnly) =>
      readV4ComposerDraft(props.workspacePath, undefined, id, SCOPE, inPage),
  };
}

beforeEach(() => {
  localStorage.clear();
  host.read = { state: { status: "unavailable", reason: "remote-waiting" }, reload };
});
afterEach(() => vi.restoreAllMocks());

describe("unbound draft permissions and choices", () => {
  it("applies only fresh approvals from the observed prewarm session without reverting on expiry", () => {
    const draft = fixture();
    draft.seed({ text: "outline", mode: "build", planEnabled: true, modelSelection: LOW });
    const view = draft.mount();
    const observe = view.current().observeDraftPermissionGrant;

    act(() =>
      observe("prewarm-old", { mode: "yolo", permissionGrant: { interactionId: "historical" } }),
    );
    act(() =>
      observe("prewarm-new", { mode: "yolo", permissionGrant: { interactionId: "baseline" } }),
    );
    act(() =>
      observe("prewarm-new", {
        mode: "plan",
        permissionGrant: { interactionId: "not-permission" },
      }),
    );
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "build",
      planEnabled: true,
    });

    act(() => view.current().stageComposerContent({ text: "outline with latest edit" }));
    act(() =>
      observe("prewarm-new", { mode: "yolo", permissionGrant: { interactionId: "approved" } }),
    );
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "yolo",
      planEnabled: true,
      modelSelection: LOW,
    });
    expect(draft.saved()).toMatchObject({
      text: "outline with latest edit",
      mode: "yolo",
      planEnabled: true,
      modelSelection: LOW,
    });

    act(() => view.current().handleDraftSwitchMode("guarded"));
    act(() =>
      observe("prewarm-new", { mode: "yolo", permissionGrant: { interactionId: "approved" } }),
    );
    expect(view.current().draftConfig.mode).toBe("guarded");

    act(() =>
      observe("prewarm-new", {
        mode: "yolo",
        permissionGrant: { interactionId: "approved-again" },
      }),
    );
    expect(view.current().draftConfig.mode).toBe("yolo");
    act(() => observe("prewarm-new", { mode: "build" }));
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "yolo",
      planEnabled: true,
    });
    expect(draft.saved()?.mode).toBe("yolo");
  });

  it("ignores a delayed grant from the previous incarnation after returning to the same project", () => {
    const draft = fixture();
    draft.seed({ text: "requirements draft", mode: "guarded" });
    const view = draft.mount();
    const staleObserver = view.current().observeDraftPermissionGrant;
    const otherProject = { ...SCOPE, projectId: "release" };
    act(() => staleObserver("prewarm", { mode: "guarded" }));

    view.route({ newTaskComposerScope: otherProject });
    act(() => view.current().updateComposerContent({ text: "release draft" }));
    act(() => view.current().handleDraftSwitchMode("edit"));
    view.route({});
    const activeObserver = view.current().observeDraftPermissionGrant;
    act(() => activeObserver("prewarm", { mode: "guarded" }));
    act(() =>
      staleObserver("prewarm", {
        mode: "yolo",
        permissionGrant: { interactionId: "late-approval" },
      }),
    );
    expect(view.current().composerDraft).toMatchObject({
      text: "requirements draft",
      mode: "guarded",
    });
    expect(draft.saved()?.mode).toBe("guarded");

    view.route({ newTaskComposerScope: otherProject });
    expect(view.current().composerDraft).toMatchObject({ text: "release draft", mode: "edit" });
  });

  it("keeps Plan independent of the selected submission mode and restores both with the text", () => {
    const draft = fixture();
    const view = draft.mount();
    expect(view.current().resolveInitialDraftConfig()).toBeUndefined();
    act(() => view.current().stageComposerContent({ text: "investigate before making changes" }));
    act(() => view.current().handleDraftSwitchMode("plan"));
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "build",
      planEnabled: true,
    });
    act(() => view.current().handleDraftSwitchMode("guarded"));
    act(() => view.current().handleDraftSwitchMode("not-a-mode"));
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "guarded",
      planEnabled: true,
    });

    view.unmount();
    const reopened = draft.mount();
    expect(reopened.current().composerDraft).toMatchObject({
      text: "investigate before making changes",
      mode: "guarded",
      planEnabled: true,
    });
    act(() => reopened.current().handleDraftSwitchMode("plan-off"));
    expect(reopened.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "guarded",
      planEnabled: false,
    });
    expect(draft.saved()).toMatchObject({ mode: "guarded", planEnabled: false });
  });

  it("preserves model options during catalog reload without lending them to a model that has none", () => {
    const draft = fixture();
    const view = draft.mount();
    act(() => view.current().stageComposerContent({ text: "compare the two approaches" }));
    act(() => view.current().handleDraftSelectThought("high"));
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "build",
      modelSelection: undefined,
      thought: "",
    });

    host.read = {
      state: {
        status: "loading",
        catalog: {
          revision: 1,
          providers: [
            {
              providerId: "catalog",
              config: {},
              models: [
                {
                  modelId: "reasoner",
                  config: {
                    properties: { inputFormat: { supportsImage: false } },
                    optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
                  },
                },
                {
                  modelId: "quick",
                  config: {
                    properties: { inputFormat: { supportsImage: false } },
                    optionSpecs: { reasoningLevel: { values: [] } },
                  },
                },
              ],
            },
          ],
        },
      },
      reload,
    };
    view.route({});
    act(() => view.current().handleDraftSelectModel("catalog", "reasoner"));
    expect(view.current().resolveInitialDraftConfig()?.modelSelection).toEqual(HIGH);
    act(() => view.current().handleDraftSelectThought(" low "));
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      modelSelection: LOW,
      thought: "low",
    });
    act(() => view.current().handleDraftSelectModel("catalog", "quick"));
    expect(view.current().resolveInitialDraftConfig()).toMatchObject({
      model: "quick",
      thought: "",
    });
    expect(view.current().composerDraft.modelSelection).toEqual(NO_OPTIONS);

    view.unmount();
    const reopened = draft.mount();
    expect(reopened.current().composerDraft).toMatchObject({
      text: "compare the two approaches",
      mode: "build",
    });
    expect(reopened.current().resolveInitialDraftConfig()?.modelSelection).toEqual(NO_OPTIONS);
  });
});

describe("unbound draft promotion", () => {
  it("retries a failed destination write and restores the latest promoted edit on remount", () => {
    const draft = fixture();
    draft.seed({ text: "saved root", mode: "guarded", planEnabled: true, modelSelection: LOW });
    const view = draft.mount();
    const token = view.current().composerDraftScopeToken;
    const observe = view.current().observeDraftPermissionGrant;
    act(() => observe("created", { mode: "guarded" }));
    act(() =>
      view
        .current()
        .stageComposerContent({ text: "staged before promotion", editorStateJson: '{"root":{}}' }),
    );

    const key = getV4ComposerDraftStorageKey(draft.workspacePath);
    const originalSet = Storage.prototype.setItem;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, name, value) {
        if (name === key) throw new DOMException("Storage full", "QuotaExceededError");
        originalSet.call(this, name, value);
      });
    try {
      act(() => {
        expect(view.current().promoteComposerDraft("created")).toBe(false);
      });
      expect(write).toHaveBeenCalledWith(key, expect.any(String));
      expect(draft.saved()?.text).toBe("saved root");
      expect(draft.saved("created")).toBeNull();
    } finally {
      write.mockRestore();
    }

    act(() => {
      expect(view.current().promoteComposerDraft("  created  ")).toBe(true);
    });
    expect(draft.saved()).toBeNull();
    expect(draft.saved("created")).toMatchObject({
      text: "staged before promotion",
      editorStateJson: '{"root":{}}',
      mode: "guarded",
      planEnabled: true,
      modelSelection: LOW,
    });
    act(() =>
      observe("created", { mode: "yolo", permissionGrant: { interactionId: "late-prewarm" } }),
    );
    expect(view.current().draftConfig.mode).toBe("guarded");

    act(() => view.current().stageComposerContent({ text: "typed before navigation completed" }));
    expect(view.current().composerDraft.text).toBe("typed before navigation completed");
    view.route({ sessionId: "created" });
    expect(view.current().composerDraftScopeToken).toBe(token);
    expect(view.current().composerDraft).toMatchObject({
      text: "typed before navigation completed",
      mode: "guarded",
      planEnabled: true,
      modelSelection: LOW,
    });
    expect(draft.saved("created")?.editorStateJson).toBeUndefined();
    view.unmount();

    const reopened = draft.mount({
      sessionId: "created",
      sessionConfig: { mode: "guarded", planEnabled: true, modelSelection: LOW },
    });
    expect(reopened.current().composerDraftScopeToken).not.toBe(token);
    expect(reopened.current().composerDraft.text).toBe("typed before navigation completed");
    expect(reopened.current().resolveInitialDraftConfig()).toMatchObject({
      mode: "guarded",
      planEnabled: true,
      modelSelection: LOW,
    });
  });

  it("moves a page-only draft entirely in memory and leaves local drafts for both scopes untouched", () => {
    const draft = fixture(true);
    draft.seed({ text: "local task draft", mode: "build" }, V4_DRAFT_SCOPE_ROOT, false);
    draft.seed({ text: "local session draft", mode: "guarded" }, "page-session", false);
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const clear = vi.spyOn(Storage.prototype, "clear");
    const view = draft.mount();
    act(() => view.current().handleDraftSwitchMode("edit"));
    act(() => view.current().persistComposerContent({ text: "page-only discussion" }));
    expect(draft.saved()?.text).toBe("page-only discussion");
    act(() => {
      expect(view.current().promoteComposerDraft("page-session")).toBe(true);
    });
    expect(draft.saved()).toBeNull();
    expect(draft.saved("page-session")).toMatchObject({
      text: "page-only discussion",
      mode: "edit",
    });
    view.unmount();

    const reopened = draft.mount({ sessionId: "page-session", sessionConfig: { mode: "edit" } });
    expect(reopened.current().composerDraft.text).toBe("page-only discussion");
    const next = draft.mount();
    expect(next.current().composerDraft.text).toBe("");
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(draft.saved(V4_DRAFT_SCOPE_ROOT, false)?.text).toBe("local task draft");
    expect(draft.saved("page-session", false)?.text).toBe("local session draft");
  });
});
