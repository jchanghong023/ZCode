import { describe, expect, it, vi } from "bun:test";
import {
  journalInputIdentity,
  OmpInputDispatch,
  webSkillInputId,
} from "../../../packages/server/src/production/omp-input.js";
import type { OmpSessionManager } from "../../../packages/server/src/production/omp-sdk.js";
import type { OmpTurn } from "../../../packages/server/src/production/omp-turn.js";
import {
  isOmpUserSkillMessage,
  ompSkillDraft,
  ompSkillSummaries,
  type OmpInput,
  type OmpInputSession,
  type OmpSkillSdk,
} from "../../../packages/server/src/production/omp-skill-command.js";
import type { OmpEvent } from "../../../packages/server/src/production/omp-native-events.js";

type SkillDef = {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  source: string;
  pluginRoot?: string;
};

function skill(name: string, extra: Partial<SkillDef> = {}): SkillDef {
  return {
    name,
    description: `描述 ${name}`,
    filePath: `/skills/${name}.md`,
    baseDir: "/skills",
    source: "user",
    ...extra,
  };
}

type BuiltMessage = {
  customType: "skill-prompt";
  content: string;
  display: true;
  details: Record<string, unknown>;
  attribution: "user";
};

function builtMessage(details: Record<string, unknown> = { name: "x" }): {
  message: BuiltMessage;
  options: { streamingBehavior: "steer"; queueChipText: string };
} {
  return {
    message: {
      customType: "skill-prompt",
      content: "built",
      display: true,
      details,
      attribution: "user",
    },
    options: { streamingBehavior: "steer", queueChipText: "/skill:review" },
  };
}

interface FakeSession {
  session: OmpInputSession;
  promptCalls: Array<{ text: string; options: unknown }>;
  steerCalls: Array<{ text: string; images: unknown; options: unknown }>;
  customCalls: Array<{ message: BuiltMessage; options: unknown }>;
  state: { isStreaming?: boolean; customResult: boolean; onCustom?: (m: BuiltMessage) => void };
}

function fakeSession(
  skills: SkillDef[],
  enabled: boolean | undefined,
  state?: Partial<FakeSession["state"]>,
): FakeSession {
  const promptCalls: FakeSession["promptCalls"] = [];
  const steerCalls: FakeSession["steerCalls"] = [];
  const customCalls: FakeSession["customCalls"] = [];
  const full: FakeSession["state"] = { customResult: true, ...state };
  const session = {
    skills,
    isStreaming: full.isStreaming,
    skillsSettings: enabled === undefined ? undefined : { enableSkillCommands: enabled },
    prompt: async (text: string, options: unknown) => {
      promptCalls.push({ text, options });
      return true;
    },
    steer: async (text: string, images: unknown, options: unknown) => {
      steerCalls.push({ text, images, options });
      return true;
    },
    buildUserSkillPrompt: async () => ({ message: "unused", details: {} }),
    promptCustomMessage: async (message: BuiltMessage, options: unknown) => {
      customCalls.push({ message, options });
      full.onCustom?.(message);
      return full.customResult;
    },
  } as unknown as OmpInputSession;
  // keep isStreaming mutable through state proxy via getter
  Object.defineProperty(session, "isStreaming", { get: () => full.isStreaming });
  return { session, promptCalls, steerCalls, customCalls, state: full };
}

function fakeSdk(impl?: (ctx: unknown, text: string) => Promise<unknown>): {
  sdk: OmpSkillSdk;
  calls: unknown[];
} {
  const calls: unknown[] = [];
  const sdk = {
    buildSkillCommandPrompt: async (
      context: unknown,
      text: string,
      behavior: string,
      images?: unknown,
      skillContext?: string,
    ) => {
      calls.push({ context, text, behavior, images, skillContext });
      if (impl) return (await impl(context, text)) as never;
      return builtMessage() as never;
    },
  } as unknown as OmpSkillSdk;
  return { sdk, calls };
}

const skillMsg = { role: "custom", customType: "skill-prompt", attribution: "user" };

describe("ompSkillSummaries", () => {
  it("未启用、缺失设置时返回空目录，即便会话里存在技能", () => {
    for (const enabled of [undefined, false] as const) {
      const { session } = fakeSession([skill("a")], enabled);
      expect(ompSkillSummaries(session)).toEqual([]);
    }
  });

  it("启用时按 pluginRoot > project/workspace > user 映射作用域并清掉正文", () => {
    const skills = [
      skill("plug", { pluginRoot: "/plugins/p", source: "project" }),
      skill("proj", { source: "project" }),
      skill("ws", { source: "workspace" }),
      skill("usr", { source: "user" }),
      skill("other", { source: "builtin" }),
    ];
    const { session } = fakeSession(skills, true);
    expect(ompSkillSummaries(session)).toEqual([
      {
        id: "plug",
        name: "plug",
        description: "描述 plug",
        path: "/skills/plug.md",
        body: "",
        enabled: true,
        scope: "plugin",
      },
      {
        id: "proj",
        name: "proj",
        description: "描述 proj",
        path: "/skills/proj.md",
        body: "",
        enabled: true,
        scope: "workspace",
      },
      {
        id: "ws",
        name: "ws",
        description: "描述 ws",
        path: "/skills/ws.md",
        body: "",
        enabled: true,
        scope: "workspace",
      },
      {
        id: "usr",
        name: "usr",
        description: "描述 usr",
        path: "/skills/usr.md",
        body: "",
        enabled: true,
        scope: "user",
      },
      {
        id: "other",
        name: "other",
        description: "描述 other",
        path: "/skills/other.md",
        body: "",
        enabled: true,
        scope: "user",
      },
    ]);
  });
});

describe("纯标识与草稿转换", () => {
  it("isOmpUserSkillMessage 只认 custom/skill-prompt/user 三元组", () => {
    expect(isOmpUserSkillMessage(skillMsg)).toBe(true);
    expect(
      isOmpUserSkillMessage({ role: "user", customType: "skill-prompt", attribution: "user" }),
    ).toBe(false);
    expect(
      isOmpUserSkillMessage({ role: "custom", customType: "other", attribution: "user" }),
    ).toBe(false);
    expect(
      isOmpUserSkillMessage({ role: "custom", customType: "skill-prompt", attribution: "model" }),
    ).toBe(false);
    expect(isOmpUserSkillMessage({ role: "custom", customType: "skill-prompt" })).toBe(false);
  });

  it("webSkillInputId 只接受含字符串 webSkillInputId 的对象", () => {
    expect(webSkillInputId({ webSkillInputId: "w-1" })).toBe("w-1");
    expect(webSkillInputId({})).toBeUndefined();
    expect(webSkillInputId({ webSkillInputId: 42 })).toBeUndefined();
    expect(webSkillInputId({ webSkillInputId: undefined })).toBeUndefined();
    expect(webSkillInputId(null)).toBeUndefined();
    expect(webSkillInputId("w-1")).toBeUndefined();
    expect(webSkillInputId(undefined)).toBeUndefined();
    expect(webSkillInputId([{ webSkillInputId: "x" }])).toBeUndefined();
  });

  it("journalInputIdentity：普通用户消息保留对象身份，技能消息用 webSkillInputId", () => {
    const userMsg = { role: "user", content: "hi" };
    expect(journalInputIdentity({ type: "message", message: userMsg })).toBe(userMsg);
    expect(
      journalInputIdentity({
        type: "custom_message",
        customType: "skill-prompt",
        attribution: "user",
        details: { webSkillInputId: "w-9" },
      }),
    ).toBe("w-9");
    // 助手消息、非技能 custom、模型归属都不绑定
    expect(
      journalInputIdentity({ type: "message", message: { role: "assistant" } }),
    ).toBeUndefined();
    expect(journalInputIdentity({ type: "message" })).toBeUndefined();
    expect(
      journalInputIdentity({
        type: "custom_message",
        customType: "skill-prompt",
        attribution: "model",
        details: { webSkillInputId: "w-9" },
      }),
    ).toBeUndefined();
    expect(
      journalInputIdentity({
        type: "custom_message",
        customType: "skill-prompt",
        attribution: "user",
        details: { webSkillInputId: 7 },
      }),
    ).toBeUndefined();
    expect(
      journalInputIdentity({
        type: "custom_message",
        customType: "skill-prompt",
        attribution: "user",
        details: undefined,
      }),
    ).toBeUndefined();
  });

  it("ompSkillDraft：显式 prompt 优先，老格式的 name/args 次之，绝不用其他字段兜底", () => {
    expect(ompSkillDraft({ prompt: "原始草稿", name: "x", args: "y" })).toBe("原始草稿");
    expect(ompSkillDraft({ prompt: "", name: "x" })).toBe("");
    expect(ompSkillDraft({ name: "review", args: "PR-1" })).toBe("/skill:review PR-1");
    expect(ompSkillDraft({ name: "review" })).toBe("/skill:review");
    expect(ompSkillDraft({ name: "review", args: "" })).toBe("/skill:review");
    expect(ompSkillDraft({ name: "review", args: 5 as unknown as string })).toBe("/skill:review");
    expect(ompSkillDraft({ args: "孤参" })).toBeUndefined();
    expect(ompSkillDraft({ name: "" })).toBeUndefined();
    expect(ompSkillDraft(undefined)).toBeUndefined();
    expect(ompSkillDraft({})).toBeUndefined();
  });
});

describe("OmpInputDispatch.prompt（普通消息）", () => {
  it("无 skillName 时透传 prompt 与 throwOnDrop，有图片才带 images", async () => {
    const { session, promptCalls } = fakeSession([], true);
    const { sdk, calls } = fakeSdk();
    const dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    await dispatch.prompt({ prompt: "你好" });
    await dispatch.prompt({ prompt: "带图", images: [] });
    await dispatch.prompt({
      prompt: "图",
      images: [{ type: "image", mimeType: "image/png", data: "AA" }],
    });
    expect(promptCalls).toEqual([
      { text: "你好", options: { throwOnDrop: true } },
      { text: "带图", options: { throwOnDrop: true } },
      {
        text: "图",
        options: {
          throwOnDrop: true,
          images: [{ type: "image", mimeType: "image/png", data: "AA" }],
        },
      },
    ]);
    expect(calls).toEqual([]);
  });
});

describe("OmpInputDispatch.prompt（技能消息）", () => {
  it("前台技能：以会话实际技能构建、注入 webSkillInputId、交付后回调且仅回调一次", async () => {
    const delivered: unknown[] = [];
    let dispatch!: OmpInputDispatch;
    const { session, customCalls } = fakeSession([skill("review")], true, {
      onCustom: (m) => {
        // SDK 交付时同步触发观察；重复观察不应再次回调。交付帧带 role:"custom"。
        const event: OmpEvent = {
          type: "message_start",
          message: { ...m, role: "custom" } as never,
        };
        dispatch.observe(event);
        dispatch.observe(event);
      },
    });
    const { sdk, calls } = fakeSdk(async () => builtMessage({ name: "review", args: "A" }));
    dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    const input: OmpInput = {
      prompt: "/skill:review A",
      skillName: "review",
      skillContext: "ctx",
      webSkillInputId: "w-42",
      images: [{ type: "image", mimeType: "image/png", data: "BB" }],
    };
    await dispatch.prompt(input, (m) => delivered.push(m));
    expect(calls).toHaveLength(1);
    const call = calls[0] as {
      context: { skillCommands: Map<string, SkillDef>; session: unknown };
      text: string;
      behavior: string;
      images: unknown;
      skillContext?: string;
    };
    expect(call.text).toBe("/skill:review A");
    expect(call.behavior).toBe("steer");
    expect(call.skillContext).toBe("ctx");
    expect(call.images).toEqual(input.images);
    expect([...call.context.skillCommands.entries()].map(([k, v]) => [k, v.name])).toEqual([
      ["skill:review", "review"],
    ]);
    expect(call.context.session).toBe(session);
    expect(customCalls).toHaveLength(1);
    // 前台发送只给 queueChipText，不进原生队列，并携带当前回合校验。
    expect(customCalls[0]!.options).toMatchObject({ queueChipText: "/skill:review" });
    expect(
      (customCalls[0]!.options as { isStillCurrent?: unknown }).isStillCurrent,
    ).toEqual(expect.any(Function));
    expect(customCalls[0]!.message.details).toEqual({
      name: "review",
      args: "A",
      webSkillInputId: "w-42",
    });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ customType: "skill-prompt" });
  });

  it("没有 webSkillInputId 时不往 details 里塞该键", async () => {
    let dispatch!: OmpInputDispatch;
    const { session, customCalls } = fakeSession([skill("review")], true, {
      onCustom: (m) =>
        dispatch.observe({
          type: "message_start",
          message: { ...m, role: "custom" } as never,
        }),
    });
    const { sdk } = fakeSdk();
    dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    await dispatch.prompt({ prompt: "x", skillName: "review" });
    expect(customCalls[0]!.message.details).toEqual({ name: "x" });
    expect("webSkillInputId" in customCalls[0]!.message.details).toBe(false);
  });

  it("技能未启用或会话无此技能时以公共错误拒绝且不投递", async () => {
    for (const enabled of [true, false, undefined] as const) {
      const skills =
        enabled === false || enabled === undefined ? [skill("review")] : [skill("other")];
      const { session, customCalls } = fakeSession(skills, enabled);
      const { sdk, calls } = fakeSdk();
      const dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
      await expect(dispatch.prompt({ prompt: "x", skillName: "review" })).rejects.toMatchObject({
        message: "此 OMP 会话未启用该技能。",
        publicMessage: true,
      });
      expect(customCalls).toEqual([]);
      if (skills[0]!.name !== "review") expect(calls).toEqual([]); // 无匹配技能时连构建都不做
    }
  });

  it("SDK 构建返回 undefined 时同样拒绝", async () => {
    const { session, customCalls } = fakeSession([skill("review")], true);
    const { sdk } = fakeSdk(async () => undefined);
    const dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    await expect(dispatch.prompt({ prompt: "x", skillName: "review" })).rejects.toMatchObject({
      message: "此 OMP 会话未启用该技能。",
      publicMessage: true,
    });
    expect(customCalls).toEqual([]);
  });

  it("构建期间信号中止时中止错误优先，不投递", async () => {
    const controller = new AbortController();
    const { session, customCalls } = fakeSession([skill("review")], true);
    const { sdk } = fakeSdk(async () => {
      controller.abort();
      return builtMessage();
    });
    const dispatch = new OmpInputDispatch(sdk, session, controller.signal);
    await expect(dispatch.prompt({ prompt: "x", skillName: "review" })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(customCalls).toEqual([]);
  });

  it("SDK 拒绝接收（accepted=false）时报公共错误", async () => {
    const { session } = fakeSession([skill("review")], true, { customResult: false });
    const { sdk } = fakeSdk();
    const dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    await expect(dispatch.prompt({ prompt: "x", skillName: "review" })).rejects.toMatchObject({
      message: "OMP 未交付技能命令。",
      publicMessage: true,
    });
  });

  it("已接收但从未观察到交付时失败，且事后观察不再回调前台回调", async () => {
    const delivered: unknown[] = [];
    const { session } = fakeSession([skill("review")], true);
    const { sdk } = fakeSdk();
    const dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    await expect(
      dispatch.prompt({ prompt: "x", skillName: "review" }, (m) => delivered.push(m)),
    ).rejects.toThrow("OMP 未交付技能命令。");
    dispatch.observe({ type: "message_start", message: skillMsg });
    expect(delivered).toEqual([]);
  });

  it("非开始事件、普通消息和其他技能不能提前确认前台技能", async () => {
    const delivered = vi.fn();
    const { session } = fakeSession([skill("review")], true, {
      onCustom: (m) => {
        const message = { ...m, role: "custom" };
        dispatch.observe({ type: "message_end", message });
        dispatch.observe({ type: "message_start" });
        dispatch.observe({ type: "message_start", message: { role: "user" } });
        dispatch.observe({ type: "agent_start" });
        dispatch.observe({ type: "message_start", message: skillMsg });
        expect(delivered).not.toHaveBeenCalled();
        dispatch.observe({ type: "message_start", message });
      },
    });
    const dispatch = new OmpInputDispatch(fakeSdk().sdk, session, new AbortController().signal);
    await dispatch.prompt({ prompt: "x", skillName: "review", webSkillInputId: "w" }, delivered);
    expect(delivered).toHaveBeenCalledTimes(1);
  });
});

describe("OmpInputDispatch.steer", () => {
  it("普通引导在附件准备期间被停止时，不允许 SDK 稍后入队", async () => {
    const { session } = fakeSession([], true, { isStreaming: true });
    const controller = new AbortController();
    const attachmentReady = Promise.withResolvers<void>();
    const queuedMessage = { role: "user" };
    const nativeQueue: Array<typeof queuedMessage> = [];
    const steer = vi.fn<OmpInputSession["steer"]>(async (_text, _images, options) => {
      await attachmentReady.promise;
      if (options.isStillCurrent?.() === false) return false;
      nativeQueue.push(queuedMessage);
      options.onPromptQueued(nativeQueue);
      return true;
    });
    session.steer = steer;
    const { sdk } = fakeSdk();
    const dispatch = new OmpInputDispatch(sdk, session, controller.signal);
    const delivered = vi.fn();
    const input: OmpInput = {
      prompt: "停止前准备的引导",
      images: [{ type: "image", mimeType: "image/png", data: "AA" }],
    };

    const sending = dispatch.steer(input, () => true, delivered);
    expect(steer).toHaveBeenCalledTimes(1);

    // 停止信号可先于 SDK 的 streaming 状态更新；即使回合仍显示可引导，也不得入队。
    controller.abort();
    attachmentReady.resolve();

    const decision = await sending.then(
      () => null,
      (error: unknown) => error,
    );
    expect(nativeQueue).toEqual([]);
    expect(decision).toMatchObject({ message: "OMP input was dropped before steering admission." });
    dispatch.observe({ type: "message_start", message: queuedMessage });
    expect(delivered).not.toHaveBeenCalled();
  });

  it("普通 steer：onPromptQueued 把交付回调绑到最后一个用户/技能消息对象上", async () => {
    const { session, steerCalls } = fakeSession([], true);
    const { sdk } = fakeSdk();
    const dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    const onDelivered = vi.fn();
    await dispatch.steer({ prompt: "插话" }, () => true, onDelivered);
    expect(steerCalls[0]!.text).toBe("插话");
    const opts = steerCalls[0]!.options as { onPromptQueued: (m: unknown[]) => void };
    const userMsg = { role: "user" };
    const skillM = { ...skillMsg };
    opts.onPromptQueued([{ role: "assistant" }, userMsg, skillM]);
    dispatch.observe({ type: "message_start", message: userMsg });
    dispatch.observe({ type: "message_start", message: { ...skillM } });
    expect(onDelivered).not.toHaveBeenCalled();
    dispatch.observe({ type: "message_start", message: skillM });
    dispatch.observe({ type: "message_start", message: skillM });
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onDelivered).toHaveBeenCalledWith(skillM);
    // 逆序找：尾部是助手消息时仍能找到更前的用户消息。
    opts.onPromptQueued([userMsg, { role: "assistant" }]);
    dispatch.observe({ type: "message_start", message: { ...userMsg } });
    const other = { role: "assistant" };
    opts.onPromptQueued([other]);
    dispatch.observe({ type: "message_start", message: other });
    expect(onDelivered).toHaveBeenCalledTimes(1);
    dispatch.observe({ type: "message_start", message: userMsg });
    dispatch.observe({ type: "message_start", message: userMsg });
    expect(onDelivered).toHaveBeenCalledTimes(2);
    expect(onDelivered).toHaveBeenLastCalledWith(userMsg);
  });

  it("技能 steer：queueOnly 投递、技能未启用同样拒绝、接收失败报公共错误", async () => {
    const { session, customCalls } = fakeSession([skill("review")], true, { isStreaming: true });
    const { sdk } = fakeSdk();
    const dispatch = new OmpInputDispatch(sdk, session, new AbortController().signal);
    await dispatch.steer(
      { prompt: "x", skillName: "review", webSkillInputId: "w-7" },
      () => true,
      () => {},
    );
    expect(customCalls).toHaveLength(1);
    const opts = customCalls[0]!.options as Record<string, unknown>;
    expect(opts["queueOnly"]).toBe(true);
    expect(opts["queueChipText"]).toBe("/skill:review");
    expect(opts["streamingBehavior"]).toBe("steer");
    expect(typeof opts["onPromptQueued"]).toBe("function");
    expect(typeof opts["isStillCurrent"]).toBe("function");
    expect(customCalls[0]!.message.details).toMatchObject({ webSkillInputId: "w-7" });

    const refused = fakeSession([skill("review")], true, {
      isStreaming: true,
      customResult: false,
    });
    const d2 = new OmpInputDispatch(fakeSdk().sdk, refused.session, new AbortController().signal);
    await expect(
      d2.steer(
        { prompt: "x", skillName: "review" },
        () => true,
        () => {},
      ),
    ).rejects.toMatchObject({
      message: "OMP 未交付技能命令。",
      publicMessage: true,
    });
  });

  it("技能 steer 在已结束引导/已非当前时拒绝：会话结束、isCurrent 为假、信号中止", async () => {
    // isStreaming falsy
    {
      const { session, customCalls } = fakeSession([skill("review")], true, { isStreaming: false });
      const d = new OmpInputDispatch(fakeSdk().sdk, session, new AbortController().signal);
      await expect(
        d.steer(
          { prompt: "x", skillName: "review" },
          () => true,
          () => {},
        ),
      ).rejects.toThrow("OMP 会话已结束可引导状态。");
      expect(customCalls).toEqual([]);
    }
    // isCurrent false
    {
      const { session } = fakeSession([skill("review")], true, { isStreaming: true });
      const d = new OmpInputDispatch(fakeSdk().sdk, session, new AbortController().signal);
      await expect(
        d.steer(
          { prompt: "x", skillName: "review" },
          () => false,
          () => {},
        ),
      ).rejects.toThrow("OMP 会话已结束可引导状态。");
    }
    // signal aborted (checked before isCurrent)
    {
      const controller = new AbortController();
      controller.abort();
      const { session } = fakeSession([skill("review")], true, { isStreaming: true });
      const d = new OmpInputDispatch(fakeSdk().sdk, session, controller.signal);
      await expect(
        d.steer(
          { prompt: "x", skillName: "review" },
          () => true,
          () => {},
        ),
      ).rejects.toMatchObject({
        name: "AbortError",
      });
    }
  });

  it("技能 steer 的 onPromptQueued 同样绑定到交付回调（经 promptCustomMessage 选项触发）", async () => {
    const sink: { role: string }[] = [];
    const { session, customCalls } = fakeSession([skill("review")], true, {
      isStreaming: true,
      onCustom: () => {
        const opts = customCalls[customCalls.length - 1]!.options as {
          onPromptQueued: (m: unknown[]) => void;
        };
        const m = { role: "user" };
        sink.push(m);
        opts.onPromptQueued?.([m]);
      },
    });
    const d = new OmpInputDispatch(fakeSdk().sdk, session, new AbortController().signal);
    const onDelivered = vi.fn();
    await d.steer({ prompt: "x", skillName: "review" }, () => true, onDelivered);
    expect(sink).toHaveLength(1);
    d.observe({ type: "message_start", message: sink[0] });
    expect(onDelivered).toHaveBeenCalledWith(sink[0]);
  });

  it("前台和引导正文相同时，重复引导事件不能拿走前台的日志绑定", async () => {
    const { session } = fakeSession([], true, { isStreaming: true });
    const dispatch = new OmpInputDispatch(fakeSdk().sdk, session, new AbortController().signal);
    const foreground = { role: "user", content: "相同" };
    const queued = { ...foreground };
    const guided = vi.fn();
    const stored = vi.fn();
    session.steer = async (_text, _images, options) => {
      options.onPromptQueued([queued]);
      return true;
    };
    session.prompt = async () => {
      await dispatch.steer({ prompt: "相同" }, () => true, guided);
      for (const message of [queued, queued, foreground])
        dispatch.observe({ type: "message_start", message });
      return true;
    };
    const delivered = vi.fn();
    await dispatch.prompt({ prompt: "相同" }, delivered, stored);
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(delivered.mock.calls[0]?.[0]).toBe(foreground);
    const manager = {
      getSessionFile: () => "file",
      getHeader: () => ({ id: "native" }),
      flush: async () => {},
      getBranchView: () => [
        { id: "steer", type: "message", message: queued },
        { id: "prompt", type: "message", message: foreground },
      ],
    } as unknown as OmpSessionManager;
    await dispatch.bindStored({ scope: "chat" } as OmpTurn, "op", manager, "file", "native");
    expect(guided).toHaveBeenCalledTimes(1);
    expect(stored).toHaveBeenCalledTimes(1);
    expect(stored).toHaveBeenCalledWith("native", "prompt");
  });

  it("停止后重建的同文技能只交付一次，并只绑定同一会话日志里的对应条目", async () => {
    const controller = new AbortController();
    const { session } = fakeSession([skill("review")], true, { isStreaming: true });
    session.promptCustomMessage = async (message, options) => {
      options.onPromptQueued?.([{ ...message, role: "custom" }]);
      return true;
    };
    const dispatch = new OmpInputDispatch(fakeSdk().sdk, session, controller.signal);
    const calls: string[] = [];
    for (const id of ["one", "two"]) {
      await dispatch.steer(
        { prompt: "x", skillName: "review", webSkillInputId: id },
        () => true,
        () => calls.push(id),
        (native, entry) => calls.push(`${id}:${native}:${entry}`),
      );
    }
    controller.abort();
    for (const webSkillInputId of ["two", "two"]) {
      dispatch.observe({
        type: "message_start",
        message: { ...skillMsg, details: { webSkillInputId } },
      });
    }
    expect(calls).toEqual(["two"]);
    const manager = {
      getSessionFile: () => "file",
      getHeader: () => ({ id: "native" }),
      flush: vi.fn(async () => {}),
      getBranchView: () => ["one", "two", "two"].map((webSkillInputId, index) => ({
        ...skillMsg, id: String(index), type: "custom_message", details: { webSkillInputId },
      })),
    };
    const bind = (file: string, id: string) =>
      dispatch.bindStored(
        { scope: "chat" } as OmpTurn,
        "op",
        manager as unknown as OmpSessionManager,
        file,
        id,
      );
    await bind("other", "native");
    await bind("file", "other");
    expect(manager.flush).not.toHaveBeenCalled();
    await bind("file", "native");
    expect(calls).toEqual(["two", "two:native:1"]);
  });
});
