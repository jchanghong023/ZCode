import { describe, expect, it } from "vitest";
import {
  offerOmpComposerPrediction,
  type OmpComposerPredictionController,
} from "../../../packages/server/src/production/omp-composer-predictions.js";

function deferred<T = void>() {
  return Promise.withResolvers<T>();
}

// 全部被等待的量都是已 resolve 的微任务链；逐拍让出即可到达结算点，不猜测墙钟时间。
async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

interface Leaf {
  type?: string;
  purpose?: string;
  parentId?: string | null;
}

function makeSession(over: Record<string, unknown> = {}) {
  const turn = deferred<unknown>();
  const session: Record<string, unknown> = {
    settings: { id: "settings" },
    model: { id: "m1" },
    thinkingLevel: "high",
    isStreaming: false,
    isCompacting: undefined,
    messages: [{ role: "user" }],
    hasPendingWake: undefined,
    hasUnsettledAsyncJobTree: undefined,
    sessionManager: {
      getLeafEntry: () => null as Leaf | null,
      getLeafId: () => "leaf-new",
    },
    ephemeralMaxTokensPreservesRequest(this: unknown) {
      return this === session;
    },
    runEphemeralTurn(this: unknown, _options: Record<string, unknown>) {
      expect(this).toBe(session);
      return turn.promise;
    },
    ...over,
  };
  return { session, turn };
}

interface ControllerHarness {
  Controller: OmpComposerPredictionController;
  instances: FakeController[];
  constructed: number;
}

class FakeController {
  static harness: ControllerHarness & { behavior: (c: FakeController) => void } =
    undefined as never;
  choices: readonly string[] | undefined;
  cancelled = 0;
  context: unknown;
  constructor(context: unknown) {
    this.context = context;
    const h = FakeController.harness;
    h.constructed++;
    h.instances.push(this);
  }
  request(): void {
    FakeController.harness.behavior(this);
  }
  cancel(): void {
    this.cancelled++;
  }
}

function harness(behavior: (c: FakeController) => void): ControllerHarness {
  const h: ControllerHarness = {
    Controller: FakeController as unknown as OmpComposerPredictionController,
    instances: [],
    constructed: 0,
  };
  FakeController.harness = { ...h, behavior } as never;
  // instances/constructed 通过共享引用同步：harness 闭包直接转发
  Object.defineProperty(h, "constructed", {
    get: () => (FakeController.harness as unknown as ControllerHarness).constructed,
  });
  return h;
}

type Owner = {
  session: Record<string, unknown>;
  active: boolean;
  closing?: Promise<void>;
  prediction?: { cancel(): void };
};

function callRun(c: FakeController): void {
  const ctx = c.context as {
    viewSession: { runEphemeralTurn: (o: Record<string, unknown>) => Promise<unknown> };
  };
  void ctx.viewSession.runEphemeralTurn({ prompt: "hi" });
}

describe("offerOmpComposerPrediction 门禁", () => {
  it("无 Controller、无 publish 或会话有待处理工作时不构造控制器、不发布、不释放", async () => {
    const published: unknown[] = [];
    let releases = 0;
    const release = async () => {
      releases++;
    };
    const publish = (c: readonly string[]) => {
      published.push(c);
    };

    const h1 = harness(() => {});
    const s1 = makeSession().session;
    const owner1: Owner = { session: s1, active: false };
    offerOmpComposerPrediction(undefined, owner1 as never, publish, undefined, release);
    offerOmpComposerPrediction(h1.Controller, owner1 as never, undefined, undefined, release);
    expect(h1.constructed).toBe(0);
    expect(owner1.prediction).toBeUndefined();

    const h2 = harness(() => {});
    const busy = makeSession({ hasPendingWake: true }).session;
    const owner2: Owner = { session: busy, active: false };
    offerOmpComposerPrediction(h2.Controller, owner2 as never, publish, undefined, release);
    expect(h2.constructed).toBe(0);

    const h3 = harness(() => {});
    const busy2 = makeSession({ hasUnsettledAsyncJobTree: () => true }).session;
    const owner3: Owner = { session: busy2, active: false };
    offerOmpComposerPrediction(h3.Controller, owner3 as never, publish, undefined, release);
    expect(h3.constructed).toBe(0);
    expect(published).toEqual([]);
    expect(releases).toBe(0);
    await flush();
  });

  it("会话缺少任一 ephemeral 能力时不构造控制器", async () => {
    for (const missing of ["ephemeralMaxTokensPreservesRequest", "runEphemeralTurn"]) {
      const h = harness(() => {});
      const { session } = makeSession({ [missing]: undefined });
      const owner: Owner = { session, active: true };
      offerOmpComposerPrediction(
        h.Controller,
        owner as never,
        () => {},
        undefined,
        async () => {},
      );
      expect(h.constructed).toBe(0);
      expect(owner.prediction).toBeUndefined();
    }
    await flush();
  });
});

describe("offerOmpComposerPrediction happy path", () => {
  it("预测完成后发布 choices、清除 prediction；活跃会话不 release", async () => {
    const { session, turn } = makeSession();
    const h = harness((c) => callRun(c));
    const published: Array<readonly string[]> = [];
    let releases = 0;
    const owner: Owner = { session, active: true };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      async () => {
        releases++;
      },
    );
    expect(owner.prediction).toBeDefined();
    const inst = h.instances[0]!;
    inst.choices = ["继续写", "换个角度"];
    turn.resolve(undefined);
    await flush();
    expect(published).toEqual([["继续写", "换个角度"]]);
    expect(owner.prediction).toBeUndefined();
    expect(releases).toBe(0);
  });

  it("非活跃会话在预测结算后 release；空 choices 不发布但仍清理与 release", async () => {
    const { session, turn } = makeSession();
    const h = harness((c) => callRun(c));
    const published: unknown[] = [];
    let releases = 0;
    const owner: Owner = { session, active: false };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      async () => {
        releases++;
      },
    );
    h.instances[0]!.choices = [];
    turn.resolve(undefined);
    await flush();
    expect(published).toEqual([]);
    expect(releases).toBe(1);
    expect(owner.prediction).toBeUndefined();
  });

  it("choices 为 undefined 时不发布", async () => {
    const { session, turn } = makeSession();
    const h = harness((c) => callRun(c));
    const published: unknown[] = [];
    const owner: Owner = { session, active: true };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      async () => {},
    );
    turn.resolve(undefined);
    await flush();
    expect(published).toEqual([]);
  });

  it("ephemeral 回合失败时不发布、仍清理，控制器的 choices 不被采用", async () => {
    const { session, turn } = makeSession();
    const h = harness((c) => callRun(c));
    const published: unknown[] = [];
    let releases = 0;
    const owner: Owner = { session, active: false };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      async () => {
        releases++;
      },
    );
    h.instances[0]!.choices = ["不应出现"];
    turn.reject(new Error("side turn failed"));
    await flush();
    expect(published).toEqual([]);
    expect(owner.prediction).toBeUndefined();
    expect(releases).toBe(1);
  });

  it("owner.prediction.cancel 转发给控制器", async () => {
    const { session, turn } = makeSession();
    const h = harness((c) => callRun(c));
    const owner: Owner = { session, active: true };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      () => {},
      undefined,
      async () => {},
    );
    owner.prediction!.cancel();
    expect(h.instances[0]!.cancelled).toBe(1);
    turn.resolve(undefined);
    await flush();
  });

  it("结算时会话正在关闭（closing 已置）则抑制发布与 release，但仍清除 prediction", async () => {
    const { session, turn } = makeSession();
    const h = harness((c) => callRun(c));
    const published: unknown[] = [];
    let releases = 0;
    const owner: Owner = { session, active: false };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      async () => {
        releases++;
      },
    );
    h.instances[0]!.choices = ["晚到预测"];
    owner.closing = Promise.resolve();
    turn.resolve(undefined);
    await flush();
    expect(published).toEqual([]);
    expect(releases).toBe(0);
    expect(owner.prediction).toBeUndefined();
  });
});

describe("viewSession 代理与控制器上下文", () => {
  it("model/thinking/isStreaming/messages 实时读会话，isCompacting 严格布尔化，composer 恒空串", async () => {
    const { session, turn } = makeSession({ isCompacting: 1 });
    let captured: Record<string, unknown> | undefined;
    const h = harness((c) => {
      captured = c.context as never;
      callRun(c);
    });
    const owner: Owner = { session, active: true };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      () => {},
      undefined,
      async () => {},
    );
    const ctx = captured! as {
      settings: unknown;
      composer: { text(): string };
      viewSession: Record<string, unknown> & {
        model: unknown;
        thinkingLevel: unknown;
        isStreaming: unknown;
        isCompacting: unknown;
        messages: unknown;
      };
    };
    expect(ctx.settings).toBe(session["settings"]);
    expect(ctx.composer.text()).toBe("");
    expect(ctx.viewSession.sessionManager).toBe(session["sessionManager"]);
    expect(ctx.viewSession.model).toBe(session["model"]);
    expect(ctx.viewSession.thinkingLevel).toBe("high");
    expect(ctx.viewSession.isStreaming).toBe(false);
    // isCompacting: 1 不是 === true
    expect(ctx.viewSession.isCompacting).toBe(false);
    // 实时性：会话变更后读到新值
    session["model"] = { id: "m2" };
    session["isCompacting"] = true;
    session["isStreaming"] = true;
    session["messages"] = [];
    expect(ctx.viewSession.model).toEqual({ id: "m2" });
    expect(ctx.viewSession.isCompacting).toBe(true);
    expect(ctx.viewSession.isStreaming).toBe(true);
    expect(ctx.viewSession.messages).toEqual([]);
    // ephemeralMaxTokensPreservesRequest 以原会话为 this
    expect((ctx.viewSession["ephemeralMaxTokensPreservesRequest"] as () => boolean)()).toBe(true);
    turn.resolve(undefined);
    await flush();
  });
});

describe("启动失败与被取代", () => {
  it("控制器 request 抛错时无 prediction、不发布（错误被吞为警告）", async () => {
    const { session } = makeSession();
    const h = harness(() => {
      throw new Error("controller boom");
    });
    const published: unknown[] = [];
    const owner: Owner = { session, active: false };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      async () => {},
    );
    await flush();
    expect(h.constructed).toBe(1);
    expect(owner.prediction).toBeUndefined();
    expect(published).toEqual([]);
  });

  it("request 未启动任何 ephemeral 回合时不登记 prediction", async () => {
    const { session } = makeSession();
    const h = harness((c) => {
      c.choices = ["幽灵"];
    });
    const published: unknown[] = [];
    const owner: Owner = { session, active: true };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      async () => {},
    );
    await flush();
    expect(owner.prediction).toBeUndefined();
    expect(published).toEqual([]);
  });

  it("被新一轮预测取代的旧回合结算时不发布、不清掉新 prediction、不 release", async () => {
    const turns = [deferred<unknown>(), deferred<unknown>()];
    let turnIndex = 0;
    const { session } = makeSession({
      runEphemeralTurn: () => turns[turnIndex++]!.promise,
    });
    const h = harness((c) => callRun(c));
    const published: Array<readonly string[]> = [];
    let releases = 0;
    const owner: Owner = { session, active: false };
    const release = async () => {
      releases++;
    };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      release,
    );
    const first = h.instances[0]!;
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      (c) => published.push(c),
      undefined,
      release,
    );
    const second = h.instances[1]!;
    expect(h.instances).toHaveLength(2);

    first.choices = ["旧"];
    turns[0]!.resolve(undefined);
    await flush();
    expect(published).toEqual([]);
    expect(owner.prediction).toBeDefined(); // 仍是第二个
    expect(releases).toBe(0);

    second.choices = ["新"];
    turns[1]!.resolve(undefined);
    await flush();
    expect(published).toEqual([["新"]]);
    expect(owner.prediction).toBeUndefined();
    expect(releases).toBe(1);
  });
});

describe("共享投影的用量叶推进", () => {
  function setup(
    leaf: Leaf | null,
    shared: { leaf: string | null; publish: () => Promise<void> } | undefined,
    events: string[],
  ) {
    const { session, turn } = makeSession({
      sessionManager: {
        getLeafEntry: () => leaf,
        getLeafId: () => "leaf-advanced",
      },
    });
    const h = harness((c) => callRun(c));
    const owner: Owner = { session, active: true };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      () => {
        events.push("publish-prediction");
      },
      shared as never,
      async () => {
        events.push("release");
      },
    );
    return { h, turn, owner };
  }

  it("叶是本预测的 model_usage 且父叶等于共享叶时，先推进并发布共享投影再发布预测", async () => {
    const events: string[] = [];
    const shared = {
      leaf: "leaf-1" as string | null,
      publish: async () => {
        events.push(`shared-publish:${shared.leaf}`);
      },
    };
    const { h, turn } = setup(
      { type: "model_usage", purpose: "composer-prediction", parentId: "leaf-1" },
      shared,
      events,
    );
    h.instances[0]!.choices = ["x"];
    turn.resolve(undefined);
    await flush();
    expect(events).toEqual(["shared-publish:leaf-advanced", "publish-prediction"]);
    expect(shared.leaf).toBe("leaf-advanced");
  });

  it.each([
    ["无共享投影", undefined],
    ["叶类型不符", { type: "message", purpose: "composer-prediction", parentId: "leaf-1" }],
    ["purpose 不符", { type: "model_usage", purpose: "other", parentId: "leaf-1" }],
    ["父叶不一致", { type: "model_usage", purpose: "composer-prediction", parentId: "leaf-other" }],
    ["无叶", null],
  ])("%s 时不推进共享叶，但预测仍可发布", async (_label, leaf) => {
    const events: string[] = [];
    const shared =
      leaf === undefined
        ? undefined
        : {
            leaf: "leaf-1" as string | null,
            publish: async () => {
              events.push("shared-publish");
            },
          };
    const { h, turn } = setup(leaf as Leaf | null, shared, events);
    h.instances[0]!.choices = ["x"];
    turn.resolve(undefined);
    await flush();
    expect(shared?.leaf).toBe(leaf === undefined ? undefined : "leaf-1");
    expect(events).toEqual(["publish-prediction"]);
  });

  it("共享投影发布抛错时预测不发布，但 prediction 仍被清除且会话仍 release", async () => {
    const events: string[] = [];
    const shared = {
      leaf: "leaf-1" as string | null,
      publish: async () => {
        throw new Error("shared boom");
      },
    };
    const { session, turn } = makeSession({
      sessionManager: {
        getLeafEntry: () => ({
          type: "model_usage",
          purpose: "composer-prediction",
          parentId: "leaf-1",
        }),
        getLeafId: () => "leaf-advanced",
      },
    });
    const h = harness((c) => callRun(c));
    const owner: Owner = { session, active: false };
    offerOmpComposerPrediction(
      h.Controller,
      owner as never,
      () => {
        events.push("publish-prediction");
      },
      shared as never,
      async () => {
        events.push("release");
      },
    );
    h.instances[0]!.choices = ["x"];
    turn.resolve(undefined);
    await flush();
    expect(events).toEqual(["release"]);
    expect(owner.prediction).toBeUndefined();
  });
});
