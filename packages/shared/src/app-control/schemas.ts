import { z } from "zod";

// 命令与会话身份不能静默 trim，否则两个不同请求会被合并到同一个幂等键。
const identifierSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) => value.trim() === value && !value.includes("\0"),
    "Identifier must be canonical",
  );
const requestIdSchema = identifierSchema;
const workspacePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) => /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(value) && !value.includes("\0"),
    "Expected an absolute workspace path",
  );
const cliScopeSchema = z.strictObject({
  kind: z.literal("cli"),
  workspacePath: workspacePathSchema,
  workspaceIdentity: identifierSchema.optional(),
});
const appProjectRefSchema = z.strictObject({
  kind: z.literal("app"),
  projectId: identifierSchema,
  sourceServerId: identifierSchema.optional(),
});
const appWorkspaceRefSchema = z.strictObject({
  kind: z.literal("app"),
  workspacePath: workspacePathSchema,
  workspaceIdentity: identifierSchema.optional(),
  sourceServerId: identifierSchema.optional(),
});
const appScopeSchema = z.discriminatedUnion("scope", [
  z.strictObject({
    kind: z.literal("app"),
    scope: z.literal("host"),
    sourceServerId: identifierSchema.optional(),
  }),
  appProjectRefSchema.extend({ scope: z.literal("project") }),
  appWorkspaceRefSchema.extend({ scope: z.literal("workspace") }),
]);
const cliSessionRefSchema = cliScopeSchema.extend({ sessionId: identifierSchema });
const appSessionRefSchema = appWorkspaceRefSchema.extend({
  sessionId: identifierSchema,
  project: appProjectRefSchema.optional(),
});
const sessionRefSchema = z.discriminatedUnion("kind", [
  cliSessionRefSchema,
  appSessionRefSchema,
]);

// 模型可只传会话 ID；可信一侧解析为完整引用后，才进入原有授权与 owner 校验。
// 会话 ID 有两种历史格式，都必须接受：当前的 `sess_<UUID v4>`，以及 3.16 Host 持久化的
// `session_<32hex>` / `session_<UUID>`。读取必须按原身份精确查找，不能改写前缀后查另一个会话
// 。
// 校验格式的目的不只是挡住错值：模型曾传入 "dummy" 这类占位值，无格式约束时一路走到授权才被拒，
// 错误信息只说越权，看不出是 ID 本身不对。
const SESSION_ID_PATTERN = /^(?:sess|session)_[A-Za-z0-9._-]+$/;
const sessionIdSchema = identifierSchema.regex(
  SESSION_ID_PATTERN,
  "Session id must look like sess_… or the legacy session_… form",
);
const targetMessage = "Provide exactly one of session or sessionId";

/**
 * 重试同一请求时回放的请求身份（规格 0.14）。
 *
 * 幂等保护的价值只在重试时体现，代价却压在每一次调用上：原先 `requestId` 必填，正常路径模型必须
 * 凭空造一个 id——重复用会撞 conflict，重试时换新的会重复建会话、重复发消息。现在请求身份由工具层
 * 从执行上下文注入并在回执里返回，模型只在对账时把那个值原样放进 `retryOf`。
 */
const retryOfSchema = identifierSchema.describe(
  "Only when retrying a request whose result was inconclusive: pass the requestId from that call's result. Leave it out otherwise, and never invent one.",
);

/**
 * 把端口字段集翻译成工具面字段集：去掉 `requestId`，换成可选的 `retryOf`。
 *
 * 端口与用例层的 `requestId` 不变（它仍是幂等键），变的只是「谁提供它」。
 */
function toolShape<T extends z.ZodRawShape>(shape: T) {
  if (!("requestId" in shape)) return shape;
  const { requestId: _requestId, ...rest } = shape as T & { requestId: unknown };
  return { ...rest, retryOf: retryOfSchema.optional() };
}

/**
 * 不指向已有会话、但需要幂等身份的写操作（当前只有 `CreateSession`）的两份 schema。
 * 与 withSessionTarget 同一套规则：端口收 `requestId`，工具面只给 `retryOf`。
 * `portOnly` 只进端口、不进工具面（同 withSessionTarget）：扩展新建会话时的权限模式
 * ，模型看到的工具 schema 不变。
 */
function withRequestIdentity<
  T extends z.ZodRawShape,
  P extends z.ZodRawShape = Record<never, never>,
>(shape: T, portOnly?: P) {
  const port = z.strictObject({ ...shape, ...(portOnly as P) });
  const tool = z.strictObject(toolShape(shape));
  return Object.assign(port, { tool });
}
/**
 * 目标会话字段的两份 schema，共用同一组业务字段定义：
 * - `port`：端口与用例层用，`session` 与 `sessionId` 二选一（完整引用仍是内部路由与展示的载体）。
 * - `tool`：工具层暴露给模型的，只有必填 `sessionId`。
 *
 * 规格 0.11：模型把两个字段都当必填，用 "dummy" 之类占位值补齐 `session`，一整轮调用全部失败。
 * 它无法可靠构造这个嵌套引用，所以不再让它看见；strictObject 会直接拒绝多传的 `session`，不静默忽略。
 *
 * `portOnly` 只进端口、不进工具面：给可信的非会话客户端用的字段（例如 sendToSession 的 model），模型看到的工具 schema 不变。
 */
function withSessionTarget<
  R extends z.ZodType,
  T extends z.ZodRawShape,
  P extends z.ZodRawShape = Record<never, never>,
>(ref: R, shape: T, portOnly?: P) {
  const port = z
    .strictObject({
      session: ref.optional(),
      sessionId: sessionIdSchema.optional(),
      ...shape,
      ...(portOnly as P),
    })
    .refine(
      (value) => {
        const target = value as { session?: unknown; sessionId?: unknown };
        return (target.session === undefined) !== (target.sessionId === undefined);
      },
      { message: targetMessage },
    );
  const tool = z.strictObject({
    sessionId: sessionIdSchema.describe(
      "The target session id, for example sess_1a2b3c4d-… . Older sessions use session_… . Take it from a tool result or the user, never invent one.",
    ),
    ...toolShape(shape),
  });
  return Object.assign(port, { tool });
}

const actionSchema = z.enum([
  "listSessions",
  "readSession",
  "createSession",
  "forkSession",
  "sendToSession",
  "waitSessions",
  "interruptSession",
  "renameSession",
  "listProjects",
  "openSession",
  "setSessionArchived",
  "setSessionPinned",
]);

export const sessionControlErrorCodeSchema = z.enum([
  "invalid_input",
  "invalid_output",
  "forbidden",
  "self_wait",
  "unavailable",
  "conflict",
  "cancelled",
  "observation_invalid",
]);

const paginationShape = {
  cursor: identifierSchema
    .optional()
    .describe(
      "The nextCursor from the previous page of this same call. Omit it for the first page.",
    ),
  limit: z.number().int().min(1).max(200).optional(),
};
const queryShape = { query: z.string().max(4096).optional(), ...paginationShape };
const promptSchema = z
  .string()
  .min(1)
  .max(1_000_000)
  .refine((value) => value.trim().length > 0, "Prompt must not be blank");
const titleSchema = z.string().trim().min(1).max(1024);
const modelSchema = identifierSchema.describe(
  "A model id from ListModels, either `modelId` or `providerId/modelId`. It must match exactly one configured model. Omit it to use the configured default.",
);
/** fork 的稳定边界（规格 0.14）：来源是 ReadSession(view=messages) 的 messages[].id，名字不同。 */
const atMessageSchema = identifierSchema.describe(
  "A message id from ReadSession with view=messages — the `id` of the entry to fork at. Never invent one.",
);

/**
 * 中断的目标执行（规格 0.14）：来源是 ListSessions / WaitSessions 回执里的 executionId，名字不同。
 * 源字段是可选的——会话 idle 时不返回，那说明没有可中断的执行，不该去猜一个值。
 */
const executionIdSchema = identifierSchema.describe(
  "The executionId reported by ListSessions or WaitSessions for this session. If neither reports one the session is not executing, so there is nothing to interrupt.",
);

const messageSchema = z.strictObject({
  id: identifierSchema,
  role: z.enum(["user", "assistant", "system", "tool"]),
  text: z.string(),
});
export const mutationResultSchema = z.strictObject({
  status: z.enum(["applied", "rejected", "unknown"]),
  // 规格 0.14：重试要用的身份必须由回执给出，不能让模型编。
  requestId: identifierSchema.describe(
    "This request's identity. Pass it as `retryOf` only if you must retry this exact request.",
  ),
  reason: z.string().optional(),
});
export const openSessionResultSchema = z.strictObject({
  status: z.enum(["opened", "unavailable"]),
  uiTarget: identifierSchema.optional(),
  reason: z.string().optional(),
});

/**
 * 规格 0.14：回执里的 operation 必须能被原样放进 WaitSessions 的 operations[]。
 * 为此它同时携带 `sessionId`（模型用）与完整 `session`（跨层路由与展示用）。
 */
const operationRefSchema = z.strictObject({
  session: sessionRefSchema,
  sessionId: sessionIdSchema.describe("The session this operation belongs to."),
  commandId: identifierSchema.describe(
    "Pass this operation straight back as one WaitSessions operation; do not rebuild it.",
  ),
});
const operationStatusSchema = z.enum([
  "unknown",
  "idle",
  "accepted",
  "queued",
  "running",
  "completed",
  "interrupted",
  "failed",
  "needs_attention",
]);
const operationSnapshotSchema = z.strictObject({
  operation: operationRefSchema,
  epoch: identifierSchema,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  status: operationStatusSchema,
  executionId: identifierSchema.optional(),
  reason: z.string().optional(),
  attention: z
    .strictObject({
      kind: z.enum(["approval", "question"]),
      message: z.string().optional(),
      url: z.string().url().optional(),
    })
    .optional(),
});
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const MAX_WAIT_TIMEOUT_MS = 300_000;
const waitOptionsShape = {
  mode: z.enum(["any", "all"]),
  timeoutMs: z.number().int().min(0).max(MAX_WAIT_TIMEOUT_MS).default(DEFAULT_WAIT_TIMEOUT_MS),
};
/**
 * wait 的每个 operation：工具层只收 sessionId（规格 0.11）。
 *
 * 端口这边不能再用「二选一」：规格 0.14 之后回执里的 operation 同时带完整 `session`（跨层路由用）
 * 与裸 `sessionId`（模型用），而原样回放这个对象正是我们要支持的用法。改为「至少给一个，两个都
 * 给则必须指向同一会话」——既接受回放，也挡住自相矛盾的输入。
 */
function waitTarget<R extends z.ZodType>(ref: R) {
  return z
    .strictObject({
      session: ref.optional(),
      sessionId: sessionIdSchema.optional(),
      commandId: identifierSchema,
    })
    .refine((value) => value.session !== undefined || value.sessionId !== undefined, {
      message: "Provide session or sessionId",
    })
    .refine(
      (value) => {
        const session = value.session as { sessionId?: string } | undefined;
        return !session || !value.sessionId || session.sessionId === value.sessionId;
      },
      { message: "session and sessionId must point at the same session" },
    );
}
/**
 * 规格 0.14：刻意不用 strictObject——回执里的 operation 还带着一个完整 `session`（跨层路由用），
 * 这里把它剥掉即可，好让模型能把整个 operation 原样放回来。能被忽略的只有我们自己回执里的字段。
 */
const waitToolTarget = z.object({
  sessionId: sessionIdSchema.describe(
    "The id of the session that returned this operation, as given in its result.",
  ),
  commandId: identifierSchema.describe(
    "Replay the whole `operation` object from the create or send result; do not rebuild it.",
  ),
});
const waitToolInputSchema = z.strictObject({
  operations: z.array(waitToolTarget).min(1).max(100),
  ...waitOptionsShape,
});
export const appWaitSessionsInputSchema = Object.assign(
  z.strictObject({
    operations: z.array(waitTarget(appSessionRefSchema)).min(1).max(100),
    ...waitOptionsShape,
  }),
  { tool: waitToolInputSchema },
);
export const waitSessionsResultSchema = z.strictObject({
  status: z.enum(["completed", "timed_out", "cancelled", "unknown"]),
  operations: z.array(operationSnapshotSchema),
});

const sessionSummarySchema = z.strictObject({
  session: sessionRefSchema,
  title: z.string(),
  status: z.enum(["unknown", "idle", "running", "needs_attention"]),
  availableActions: z.array(actionSchema),
  updatedAt: z.string().optional(),
  executionId: identifierSchema.optional(),
  archived: z.boolean().optional(),
  pinned: z.boolean().optional(),
});
const listSessionsResultSchema = z.strictObject({
  sessions: z.array(sessionSummarySchema),
  nextCursor: identifierSchema.optional(),
});
export const readSessionResultSchema = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("summary"), summary: sessionSummarySchema }),
  z.strictObject({
    view: z.literal("messages"),
    session: sessionRefSchema,
    messages: z.array(messageSchema),
    nextCursor: identifierSchema.optional(),
  }),
]);
const admissionSchema = z.enum(["accepted", "rejected", "unknown"]);
const deliverySchema = z.enum(["start_now", "queued", "none", "unknown"]);
export const sendToSessionResultSchema = z
  .strictObject({
    // 规格 0.14：重试身份由回执给出，模型不发明 id。
    requestId: identifierSchema.describe(
      "This request's identity. Pass it as `retryOf` only if you must retry this exact request.",
    ),
    session: sessionRefSchema,
    operation: operationRefSchema,
    admission: admissionSchema,
    delivery: deliverySchema,
    reason: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    if (!validDelivery(value.admission, value.delivery))
      ctx.addIssue({ code: "custom", message: "Admission and delivery disagree" });
  });
function validDelivery(
  admission: z.infer<typeof admissionSchema>,
  delivery: z.infer<typeof deliverySchema>,
): boolean {
  if (admission === "accepted")
    return delivery === "start_now" || delivery === "queued" || delivery === "unknown";
  if (admission === "rejected") return delivery === "none";
  return delivery === "unknown";
}
export const createSessionResultSchema = z
  .strictObject({
    // 规格 0.14：重试身份由回执给出，模型不发明 id。
    requestId: identifierSchema.describe(
      "This request's identity. Pass it as `retryOf` only if you must retry this exact request.",
    ),
    creation: z.enum(["created", "rejected", "unknown"]),
    firstInput: admissionSchema,
    delivery: deliverySchema,
    session: sessionRefSchema.optional(),
    operation: operationRefSchema.optional(),
    reason: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    if (!validDelivery(value.firstInput, value.delivery))
      ctx.addIssue({ code: "custom", message: "First-input admission and delivery disagree" });
    if (value.creation === "created" && !value.session)
      ctx.addIssue({ code: "custom", message: "Created session requires a session reference" });
    if (value.firstInput === "accepted" && (value.creation !== "created" || !value.operation))
      ctx.addIssue({
        code: "custom",
        message: "Accepted input requires created session and operation",
      });
    if (value.operation && !value.session)
      ctx.addIssue({ code: "custom", message: "Operation requires session" });
  });
export const forkSessionResultSchema = z
  .strictObject({
    status: z.enum(["created", "rejected", "unknown"]),
    session: sessionRefSchema.optional(),
    // 规格 0.14：重试身份由回执给出；fork 没有 operation，所以直接挂在结果上。
    requestId: identifierSchema.describe(
      "This request's identity. Pass it as `retryOf` only if you must retry this exact request.",
    ),
    reason: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.status === "created" && !value.session)
      ctx.addIssue({ code: "custom", message: "Created fork requires session" });
  });

// 规格 0.14：删除 host——它是已连接 Source Server 的 id，没有任何工具返回候选集；
// 不传即搜索全部已连接来源，本来就是正确行为。将来若需定向，应让回执按来源分组。
export const appListProjectsInputSchema = z.strictObject({
  query: z.string().max(4096).optional(),
});
// 规格 0.14：删除 workspace 过滤器——模型要先 ListSessions 才能拿到 workspace 引用，
// 而它正是用来过滤 ListSessions 的，发现链循环。project 有 ListProjects 这条现成的发现链。
export const appListSessionsInputSchema = z.strictObject({
  project: appProjectRefSchema
    .optional()
    .describe("A project from ListProjects, replayed exactly as that result returned it."),
  archived: z.enum(["exclude", "include", "only"]).default("exclude"),
  ...queryShape,
});
export const appReadSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  view: z.enum(["summary", "messages"]),
  ...paginationShape,
});
/** 客户端类调用方新建会话时可选的权限模式（宿主权限菜单的三档，§17.12）。 */
const appClientSessionModeSchema = z.enum(["build", "guarded", "yolo"]);
export const appCreateSessionInputSchema = withRequestIdentity(
  {
    project: appProjectRefSchema.describe(
      "A project from ListProjects, replayed exactly as that result returned it.",
    ),
    prompt: promptSchema,
    model: modelSchema.optional(),
    requestId: requestIdSchema,
  },
  // mode 只给客户端：只进端口，不进工具面；会话类带它由 App owner 拒绝。
  { mode: appClientSessionModeSchema.optional() },
);
export const appForkSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  atMessage: atMessageSchema,
  requestId: requestIdSchema,
});
// model 只给客户端类调用方（扩展，§18.1 H10）：只进端口，不进工具面；会话类带它由 App owner 拒绝。
export const appSendToSessionInputSchema = withSessionTarget(
  appSessionRefSchema,
  { prompt: promptSchema, requestId: requestIdSchema },
  { model: modelSchema.optional() },
);
export const appInterruptSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  expectedExecutionId: executionIdSchema,
  requestId: requestIdSchema,
});
export const appRenameSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  title: titleSchema,
  requestId: requestIdSchema,
});
// 规格 0.14：删除 uiTarget——它是 Electron 窗口 id（window:<id>），模型无从得知合法值；
// 不传即打开在发起方绑定的窗口，本来就是正确行为。按绑定窗口路由属于可信上下文的职责。
export const appOpenSessionInputSchema = withSessionTarget(appSessionRefSchema, {});
export const appSetSessionArchivedInputSchema = withSessionTarget(appSessionRefSchema, {
  archived: z.boolean(),
  requestId: requestIdSchema,
});
export const appSetSessionPinnedInputSchema = withSessionTarget(appSessionRefSchema, {
  pinned: z.boolean(),
  requestId: requestIdSchema,
});
const appSearchScopeSchema = z.strictObject({
  scopes: z.array(appScopeSchema),
  unavailableSources: z.array(
    z.strictObject({ sourceServerId: identifierSchema, reason: z.string() }),
  ),
});
export const listProjectsResultSchema = z.strictObject({
  projects: z.array(z.strictObject({ project: appProjectRefSchema, title: z.string() })),
  searchScope: appSearchScopeSchema,
});
// App 列表必须解释真实搜索范围。
export const appListSessionsResultSchema = listSessionsResultSchema.extend({
  sessions: z.array(sessionSummarySchema.extend({ session: appSessionRefSchema })),
  searchScope: appSearchScopeSchema,
});
