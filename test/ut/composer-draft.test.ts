import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearV4ComposerDraft,
  composerDraftScopeKey,
  getV4ComposerDraftStorageKey,
  persistV4ComposerDraft,
  readV4ComposerDraft,
  V4_DRAFT_SCOPE_ROOT,
  type ComposerScope,
} from "../../packages/ui/src/v4/composer/composerDraftStore.js";
import {
  readPromptHistoryEntries,
  persistPromptHistoryEntries,
} from "../../packages/ui/src/lib/promptHistoryStorage.js";
import {
  readComposerAttachmentScope,
  updateComposerAttachmentScope,
} from "../../packages/ui/src/store/composerAttachmentUploadStore.js";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  failWrites = false;
  get length() {
    return this.values.size;
  }
  clear() {
    this.values.clear();
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string) {
    if (this.failWrites) throw new Error("Storage quota exhausted");
    this.values.delete(key);
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new Error("Storage quota exhausted");
    this.values.set(key, value);
  }
}

// conversation.md：私有草稿不跨身份接管，编辑与导航不得清空其他草稿。
// 只替换浏览器存储端口，不替换被测 store。
describe("composer draft persistence", () => {
  let storage: MemoryStorage;
  const path = "/projects/requirements";
  const identity = "workspace-a";
  const scope: ComposerScope = {
    clientNamespace: "j00000001:client-1",
    hostId: "workspace-a",
    projectId: "project-a",
  };
  const otherEmployee = { ...scope, clientNamespace: "j00000002:client-1" };
  const otherClient = { ...scope, clientNamespace: "j00000001:client-2" };
  const otherIdentity = "workspace-b";
  const otherWorkspaceScope = { ...scope, hostId: otherIdentity };

  beforeEach(() => {
    storage = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("restores the unsent text and composer choices through the public read API", () => {
    const draft = {
      text: "补充需求：保留换行\n和中文内容",
      editorStateJson: '{"root":{"children":[]}}',
      mode: "build" as const,
      planEnabled: true,
      modelSelection: { providerId: "provider-a", modelId: "model-a" },
      projectId: "project-a",
    };
    expect(persistV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, draft, scope)).toBe(true);
    expect(readV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, scope)).toMatchObject(draft);
  });

  it("isolates private drafts by client namespace and project on the same directory", () => {
    const alternatives: ComposerScope[] = [
      { ...scope, clientNamespace: "j00000002:client-1" },
      { ...scope, clientNamespace: "j00000001:client-2" },
      { ...scope, projectId: "project-b" },
      otherWorkspaceScope,
    ];
    persistV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, { text: "我的草稿" }, scope);
    for (const other of alternatives) {
      expect(readV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, other)).toBeNull();
      persistV4ComposerDraft(
        path,
        identity,
        V4_DRAFT_SCOPE_ROOT,
        { text: other.clientNamespace + other.projectId + other.hostId },
        other,
      );
    }
    expect(readV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, scope)?.text).toBe("我的草稿");
  });

  it("keeps the live Skill draft when removing its old persisted copy", () => {
    const skillSession = "skill-design:yellow:private-session";
    persistV4ComposerDraft(path, identity, skillSession, { text: "旧版落盘草稿" }, scope);
    persistV4ComposerDraft(path, identity, "other-session", { text: "其他会话草稿" }, scope);
    expect(readV4ComposerDraft(path, identity, skillSession, scope, true)).toBeNull();

    persistV4ComposerDraft(path, identity, skillSession, { text: "本页草稿" }, scope, true);
    clearV4ComposerDraft(path, identity, skillSession, scope);
    expect(readV4ComposerDraft(path, identity, skillSession, scope, true)?.text).toBe("本页草稿");
    expect(readV4ComposerDraft(path, identity, skillSession, scope)).toBeNull();
    expect(readV4ComposerDraft(path, identity, "other-session", scope)?.text).toBe("其他会话草稿");
  });

  it("switching the author on a shared session restores only that author's unsent text", () => {
    const session = "shared-session";
    persistV4ComposerDraft(path, identity, session, { text: "旧的无归属草稿" });
    persistV4ComposerDraft(path, identity, session, { text: "甲的未发消息" }, scope);
    expect(readV4ComposerDraft(path, identity, session, otherEmployee)).toBeNull();
    expect(readV4ComposerDraft(path, identity, session, otherClient)).toBeNull();
    persistV4ComposerDraft(path, identity, session, { text: "乙的未发消息" }, otherEmployee);

    expect(readV4ComposerDraft(path, identity, session, scope)?.text).toBe("甲的未发消息");
    expect(readV4ComposerDraft(path, identity, session, otherEmployee)?.text).toBe("乙的未发消息");
    clearV4ComposerDraft(path, identity, session, scope);
    expect(readV4ComposerDraft(path, identity, session, scope)).toBeNull();
    expect(readV4ComposerDraft(path, identity, session, otherEmployee)?.text).toBe("乙的未发消息");
  });

  it("returning to a draft restores its original File without exposing it to another author", async () => {
    const session = "attachment-session";
    const ownerKey = composerDraftScopeKey(identity, session, scope.clientNamespace);
    const file = new File(["真实附件内容"], "requirements.txt", { type: "text/plain" });
    updateComposerAttachmentScope(ownerKey, () => [
      {
        id: "attachment-a",
        filename: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
        referenceOwnership: "composer",
        uploadStatus: "waitingSession",
        uploadProgress: 0,
        autoRetryCount: 0,
        connectionReplacementRetryCount: 0,
        showComplete: false,
        localZeroCopy: false,
      },
    ]);
    try {
      for (const [workspace, target, namespace] of [
        [identity, session, otherEmployee.clientNamespace],
        [identity, session, otherClient.clientNamespace],
        ["workspace-b", session, scope.clientNamespace],
        [identity, "another-session", scope.clientNamespace],
      ] as const) {
        expect(
          readComposerAttachmentScope(composerDraftScopeKey(workspace, target, namespace)),
        ).toEqual([]);
      }
      const restored = readComposerAttachmentScope(ownerKey);
      expect(restored.map((item) => item.filename)).toEqual(["requirements.txt"]);
      expect(await restored[0]?.file?.text()).toBe("真实附件内容");
    } finally {
      updateComposerAttachmentScope(ownerKey, () => []);
    }
  });

  it("prompt recall stays with the author, client, workspace and original session", () => {
    const session = "history-session";
    const ownerKey = composerDraftScopeKey(identity, session, scope.clientNamespace);
    const otherKey = composerDraftScopeKey(identity, session, otherEmployee.clientNamespace);
    persistPromptHistoryEntries(ownerKey, ["甲会话中的指令"]);
    expect(readPromptHistoryEntries(otherKey)).toEqual([]);
    persistPromptHistoryEntries(otherKey, ["乙会话中的指令"]);
    expect(
      readPromptHistoryEntries(
        composerDraftScopeKey(identity, session, otherClient.clientNamespace),
      ),
    ).toEqual([]);
    expect(
      readPromptHistoryEntries(
        composerDraftScopeKey(identity, "other-session", scope.clientNamespace),
      ),
    ).toEqual([]);
    expect(
      readPromptHistoryEntries(
        composerDraftScopeKey("workspace-b", session, scope.clientNamespace),
      ),
    ).toEqual([]);
    expect(readPromptHistoryEntries(ownerKey)).toEqual(["甲会话中的指令"]);
    expect(readPromptHistoryEntries(otherKey)).toEqual(["乙会话中的指令"]);
  });

  it("a full history storage cannot interrupt the next send", () => {
    const key = composerDraftScopeKey(identity, "history-failure", scope.clientNamespace);
    persistPromptHistoryEntries(key, ["甲会话中的指令"], storage);
    storage.failWrites = true;
    expect(() =>
      persistPromptHistoryEntries(key, ["甲会话中的指令", "乙会话中的指令"], storage),
    ).not.toThrow();
    expect(readPromptHistoryEntries(key, storage)).toEqual(["甲会话中的指令"]);
    storage.failWrites = false;
    persistPromptHistoryEntries(key, ["甲会话中的指令", "乙会话中的指令"], storage);
    expect(readPromptHistoryEntries(key, storage)).toEqual(["甲会话中的指令", "乙会话中的指令"]);
  });

  it("isolates session drafts by workspace identity and session, even when paths are equal", () => {
    persistV4ComposerDraft(path, identity, "session-a", { text: "会话 A" }, scope);
    persistV4ComposerDraft(path, identity, "session-b", { text: "会话 B" }, scope);
    persistV4ComposerDraft(
      path,
      otherIdentity,
      "session-a",
      { text: "另一工作区" },
      otherWorkspaceScope,
    );
    expect(readV4ComposerDraft(path, identity, "session-a", scope)?.text).toBe("会话 A");
    expect(readV4ComposerDraft(path, identity, "session-b", scope)?.text).toBe("会话 B");
    expect(readV4ComposerDraft(path, otherIdentity, "session-a", otherWorkspaceScope)?.text).toBe(
      "另一工作区",
    );
    expect(readV4ComposerDraft(path, "workspace-c", "session-a", scope)).toBeNull();
  });

  it("uses stable workspace identity when the display path changes", () => {
    persistV4ComposerDraft(path, identity, "session-a", { text: "按身份恢复" }, scope);
    expect(readV4ComposerDraft("/renamed/path", identity, "session-a", scope)?.text).toBe(
      "按身份恢复",
    );
  });

  it("preserves project intent when only the text changes, and honors explicit clearing", () => {
    persistV4ComposerDraft(
      path,
      identity,
      V4_DRAFT_SCOPE_ROOT,
      {
        text: "原文",
        projectId: "project-a",
      },
      scope,
    );
    persistV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, { text: "修改后的原文" }, scope);
    expect(readV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, scope)).toMatchObject({
      text: "修改后的原文",
      projectId: "project-a",
    });
    persistV4ComposerDraft(
      path,
      identity,
      V4_DRAFT_SCOPE_ROOT,
      {
        text: "仍保留正文",
        projectId: null,
      },
      scope,
    );
    expect(readV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, scope)).toMatchObject({
      text: "仍保留正文",
      projectId: null,
    });
  });

  it("clears only the requested session draft", () => {
    persistV4ComposerDraft(path, identity, "session-a", { text: "已发送正文" }, scope);
    persistV4ComposerDraft(path, identity, "session-b", { text: "其他未发送正文" }, scope);
    persistV4ComposerDraft(
      path,
      otherIdentity,
      "session-a",
      { text: "其他工作区正文" },
      otherWorkspaceScope,
    );
    expect(clearV4ComposerDraft(path, identity, "session-a", scope)).toBe(true);
    expect(readV4ComposerDraft(path, identity, "session-a", scope)).toBeNull();
    expect(readV4ComposerDraft(path, identity, "session-b", scope)?.text).toBe("其他未发送正文");
    expect(readV4ComposerDraft(path, otherIdentity, "session-a", otherWorkspaceScope)?.text).toBe(
      "其他工作区正文",
    );
  });

  it("deleting text does not resurrect the old draft or erase another project", () => {
    const other = { ...scope, projectId: "project-b" };
    persistV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, { text: "即将删除" }, scope);
    persistV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, { text: "其他项目" }, other);
    expect(
      persistV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, { text: " \n\t" }, scope),
    ).toBe(true);
    expect(readV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, scope)).toBeNull();
    expect(readV4ComposerDraft(path, identity, V4_DRAFT_SCOPE_ROOT, other)?.text).toBe("其他项目");
  });

  it("reports an unavailable browser store rather than a successful save", () => {
    vi.stubGlobal("window", {});
    expect(
      persistV4ComposerDraft(path, identity, "session-a", { text: "不能假报已保存" }, scope),
    ).toBe(false);
    expect(readV4ComposerDraft(path, identity, "session-a", scope)).toBeNull();
  });

  it("reports failed saves and clears without losing the last persisted text", () => {
    persistV4ComposerDraft(path, identity, "quota-case", { text: "最后一次保存" }, scope);
    storage.failWrites = true;
    expect(
      persistV4ComposerDraft(path, identity, "quota-case", { text: "保存失败的新输入" }, scope),
    ).toBe(false);
    expect(clearV4ComposerDraft(path, identity, "quota-case", scope)).toBe(false);
    expect(readV4ComposerDraft(path, identity, "quota-case", scope)?.text).toBe("最后一次保存");
  });

  it("ignores corrupt saved data without erasing it during a read or affecting other workspaces", () => {
    persistV4ComposerDraft(path, identity, "session-a", { text: "损坏前" }, scope);
    persistV4ComposerDraft(
      path,
      otherIdentity,
      "session-a",
      { text: "可恢复正文" },
      otherWorkspaceScope,
    );
    const key = getV4ComposerDraftStorageKey(path, identity, scope.clientNamespace);
    storage.setItem(key, "{broken-json");
    expect(readV4ComposerDraft(path, identity, "session-a", scope)).toBeNull();
    expect(storage.getItem(key)).toBe("{broken-json");
    expect(readV4ComposerDraft(path, otherIdentity, "session-a", otherWorkspaceScope)?.text).toBe(
      "可恢复正文",
    );
  });
});
