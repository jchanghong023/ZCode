import { execFile, type ExecFileException } from "node:child_process";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  AIREQ_CLOUD_PROPOSAL_COLUMNS,
  type AIReqCloudProposalFields,
  type AIReqRequirementComment,
  type AIReqObjectRef,
  type AIReqRequirementDetails,
  type AIReqEditableRequirementField,
  type AIReqRequirementFieldEdit,
  type AIReqRequirementFieldChange,
  type AIReqRequirementEditReceipt,
  type AIReqRequirementMutationResult,
} from "@zcode/services/aireq";
import { createServiceLogger } from "@zcode/services/logger";
import { z } from "zod";
import { businessRule } from "./errors.js";
import { getEmployeeId } from "./identity.js";
import { assertDirectoryAccount } from "./system-allowlist.js";

const logger = createServiceLogger("clouddragon");
const projectId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const project = z.object({ id: projectId, name: z.string() });
const projectResponse = z.object({
  project: projectId,
  items: z.array(project.extend({ id: projectId.nullable() })),
});
const domainId = z.string().regex(/^[0-9]+$/);
const businessNo = z.string().regex(/^IR[0-9]+$/);
const person = z.string().trim().nullish();
const requirement = z
  .object({
    businessNo,
    name: z.string().nullish(),
    description: z.string(),
    creator: z.string(),
    submitter: z.string(),
    delivererOwner: person,
    owner: person,
    seId: person,
    de: person,
    te: person,
    createDate: z.string(),
    domain: domainId,
    process: z.string().trim().nullish(),
    pi: z.string().nullish(),
    piName: z.string().nullish(),
  })
  .catchall(z.json());
export { project as cloudProjectSchema, requirement as cloudRequirementSchema };
const requirementResponse = z.object({
  project: projectId,
  domains: z.array(
    z.object({
      id: domainId,
      name: z.string().nullish(),
      count: z.number().int().nonnegative(),
      items: z.array(requirement),
    }),
  ),
});
const irResponse = z.object({ project: projectId.optional(), ir: requirement });
const editResponse = irResponse.extend({
  before: z.record(z.string(), z.json()).optional(),
  changed: z.record(z.string(), z.json()).optional(),
});
const fieldRow = z.object({
  field: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/),
  source: z.string().optional(),
  portal_field: z.string().optional(),
  label: z.string(),
  type: z.string(),
  required: z.boolean(),
  options: z.array(z.json()),
  current: z.json(),
});
const irFieldsResponse = z.object({
  project: projectId.optional(),
  business_no: businessNo,
  domain: z.object({ id: domainId, name: z.string().nullish() }),
  fields: z.array(fieldRow),
});
const cloudComment = z.record(z.string(), z.json());
const commentListResponse = z.object({
  project: projectId.optional(),
  items: z.array(cloudComment),
});
const commentAddResponse = z.object({ project: projectId.optional(), comment: cloudComment });
const commentDeleteResponse = z.object({ project: projectId.optional() });
// ir create/delete 回执只认可定位的内部 ID；业务号允许暂时缺失，由目录回查补齐。
const mutationResponse = z.object({
  project: projectId.optional(),
  domain: domainId.optional(),
  id: z.string().min(1),
  business_no: businessNo.nullable(),
});
export type CloudDragonProject = z.infer<typeof project>;
export type CloudDragonRequirement = z.infer<typeof requirement>;

const failure = z.object({
  ok: z.literal(false),
  error: z.object({ type: z.string(), message: z.string() }),
});

function decodeOutput(output: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(output);
  } catch {
    if (process.platform !== "win32") return;
    try {
      // Windows 子进程的管道可能使用中文代码页，宽松的 UTF-8 解码会破坏项目名称。
      return new TextDecoder("gb18030", { fatal: true }).decode(output);
    } catch {
      return undefined;
    }
  }
}

function parseJson(output: string | undefined): unknown {
  if (output === undefined) return;
  try {
    return JSON.parse(output.trim());
  } catch {
    return undefined;
  }
}

function runCloudDragon<T extends { project?: string | undefined }>(
  args: string[],
  data: z.ZodType<T>,
  selectedProjectId?: string,
): Promise<T> {
  if (process.env["ZCODE_CLOUDDRAGON_MODE"] === "disabled") {
    return Promise.reject(
      Object.assign(businessRule("红区通过交接文件读取需求，不连接云龙。"), {
        cloudDragonFailureType: "ZoneDisabled",
      }),
    );
  }
  const response = z.object({ ok: z.literal(true), data });
  const writingComment = args[0] === "comment" && args[1] !== "list";
  const editingIr = args[0] === "ir" && args[1] === "update";
  const projectArgs = selectedProjectId ? ["--project", selectedProjectId] : [];
  const mock = process.env["ZCODE_CLOUDDRAGON_MODE"] === "mock";
  const mockCommand =
    process.env["ZCODE_EMBEDDED_CLOUDDRAGON"] === "1"
      ? "clouddragon"
      : resolve("scripts/mock-clouddragon/cli.mjs");
  const { promise, resolve: succeed, reject } = Promise.withResolvers<T>();
  const executable = mock ? process.execPath : "clouddragon";
  function failed(error: ExecFileException, stderr?: Uint8Array) {
    const result = failure.safeParse(parseJson(stderr && decodeOutput(stderr)));
    const failureType = result.success ? result.data.error.type : undefined;
    const timedOut = error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
    const spawnFailed = error.syscall === "spawn" || error.syscall === `spawn ${executable}`;
    // EACCES/EPERM 也可能来自终止进程；只有启动系统调用失败才证明 CLI 未执行。
    // 退出码 2 是 CLI 的参数拒绝，离线事务回滚有独立回执；鉴权错误名本身不证明未写入。
    const commentNotWritten =
      args[0] === "comment" &&
      args[1] === "add" &&
      !timedOut &&
      !error.signal &&
      ((spawnFailed &&
        (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM")) ||
        (error.code === 2 && failureType === "ArgumentError") ||
        (mock && error.code === 1 && failureType === "CommentNotWritten"));
    const message = timedOut
      ? `云龙操作超过 60 秒，已超时。${writingComment ? "评论操作未确认，请先重新读取评论。" : editingIr ? "字段更新未确认，请先重新读取需求。" : ""}`
      : error.code === "ENOENT"
        ? "服务端找不到 clouddragon，请检查安装和 PATH。"
        : error.code === "EACCES" || error.code === "EPERM"
          ? "服务端无法执行 clouddragon，请检查 CLI 执行权限。"
          : failureType === "AuthenticationError"
            ? "云龙鉴权失败，请检查服务端的云龙登录状态。"
            : writingComment
              ? "云龙评论操作未确认，请先重新读取评论。"
              : editingIr
                ? "云龙字段更新未确认。"
                : "云龙读取失败，请检查 clouddragon 后重试。";
    logger.warn(undefined, message, {
      command: args[0],
      exitCode: typeof error.code === "number" ? error.code : undefined,
      timedOut,
    });
    const rejection = Object.assign(businessRule(message), {
      cloudDragonFailureType: failureType,
      cloudDragonTimedOut: timedOut,
    });
    reject(commentNotWritten ? Object.assign(rejection, { retryable: true }) : rejection);
  }
  try {
    execFile(
      executable,
      [...(mock ? [mockCommand] : []), ...projectArgs, ...args],
      {
        encoding: "buffer",
        env: {
          ...process.env,
          PYTHONIOENCODING: "utf-8",
          ...(mock && writingComment && { ZCODE_CLOUDDRAGON_MOCK_ACTOR: getEmployeeId() }),
        },
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60_000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          failed(error, stderr);
          return;
        }
        const output = decodeOutput(stdout);
        if (output === undefined) {
          logger.warn(undefined, "云龙输出编码无法识别。", { command: args[0] });
          reject(businessRule("无法解码 clouddragon 输出，请检查 CLI 的输出编码。"));
          return;
        }
        const result = response.safeParse(parseJson(output));
        if (!result.success) {
          logger.warn(undefined, "云龙返回格式无法解析。", { command: args[0] });
          reject(businessRule("云龙返回了无法读取的数据。"));
          return;
        }
        if (
          selectedProjectId &&
          result.data.data.project !== undefined &&
          result.data.data.project !== selectedProjectId
        ) {
          logger.warn(undefined, "云龙返回的项目与请求项目不匹配。", { command: args[0] });
          reject(businessRule("云龙返回的项目与请求项目不匹配。"));
          return;
        }
        succeed(result.data.data);
      },
    );
  } catch (error) {
    // Bun 会同步抛出部分 spawn 错误；不把其他同步异常归为未写入。
    if (
      args[0] === "comment" &&
      args[1] === "add" &&
      error instanceof Error &&
      "syscall" in error &&
      (error.syscall === "spawn" || error.syscall === `spawn ${executable}`)
    ) {
      failed(error as ExecFileException);
    } else reject(error);
  }
  return promise;
}

export async function readCloudDragonProjects(): Promise<CloudDragonProject[]> {
  const nameFilter = "开发";
  const { items } = await runCloudDragon(
    ["project", "list", "--name", nameFilter, "--compact"],
    projectResponse,
  );
  const visible = items.filter(
    (item): item is CloudDragonProject => item.id !== null && item.name.includes(nameFilter),
  );
  logger.info(undefined, "云龙项目读取完成", {
    returned: items.length,
    matched: visible.length,
    namesWithReplacementCharacters: items.filter(({ name }) => name.includes("\ufffd")).length,
  });
  return visible;
}

export async function readCloudDragonRequirements(project: string): Promise<{
  items: CloudDragonRequirement[];
  domainNames: ReadonlyMap<string, string | undefined>;
}> {
  const { domains } = await runCloudDragon(
    ["ir", "list", "--all", "--compact"],
    requirementResponse,
    project,
  );
  const items: CloudDragonRequirement[] = [];
  const domainNames = new Map<string, string | undefined>();
  const businessNumbers = new Set<string>();
  // --all 会返回同一项目的多个需求域；不能按首组取名或通过覆盖记录来消解有歧义的归属。
  for (const group of domains) {
    if (domainNames.has(group.id)) throw businessRule("云龙返回了重复的需求域，请重试。");
    if (group.count !== group.items.length)
      throw businessRule("云龙返回的需求域条数不一致，请重试。");
    domainNames.set(group.id, group.name?.trim() || undefined);
    for (const item of group.items) {
      if (item.domain !== group.id)
        throw businessRule("云龙返回的需求与项目需求域不匹配，请重试。");
      if (businessNumbers.has(item.businessNo))
        throw businessRule("云龙在同一项目返回了重复的 IR 业务号，请重试。");
      businessNumbers.add(item.businessNo);
      items.push(item);
    }
  }
  return { items, domainNames };
}

function displayField(value: z.infer<ReturnType<typeof z.json>>): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

export interface AIReqCloudDomain {
  id: string;
  name?: string;
}

export type CloudDragonProposalFields = AIReqCloudProposalFields & { domain?: string };

export function cloudDragonProposalFields(
  item: CloudDragonRequirement,
  domainName?: string,
): CloudDragonProposalFields {
  const fields: CloudDragonProposalFields = {};
  for (const key of [...AIREQ_CLOUD_PROPOSAL_COLUMNS, "sumWorkloadManday"] as const) {
    if (key === "domain") {
      const domain = domainName ?? item.domain;
      if (domain.trim()) fields.domain = domain;
      continue;
    }
    const value = item[key];
    if (value == null || (typeof value === "string" && !value.trim())) continue;
    if (Array.isArray(value)) {
      const names = value.flatMap((entry) => {
        if (entry == null) return [];
        if (typeof entry === "object" && !Array.isArray(entry)) {
          const name = entry["name"];
          if (typeof name === "string" && name.trim()) return [name];
          // 云龙标签也可能用 title，不能把整个对象当作标签名称和筛选值。
          const title = entry["title"];
          if (key === "labels" && typeof title === "string" && title.trim()) return [title];
        }
        return [displayField(entry)];
      });
      if (names.length) fields[key] = names;
    } else {
      fields[key] = typeof value === "object" ? displayField(value) : value;
    }
  }
  return fields;
}

export function cloudDragonRequirementDetails(
  ir: CloudDragonRequirement,
): Omit<AIReqRequirementDetails, "operationHistory"> {
  const { description, comments: _comments, ...fields } = ir;
  return {
    description: description == null ? "" : displayField(description),
    fields: Object.entries(fields).flatMap(([name, value]) =>
      value === undefined ? [] : [{ name, value: displayField(value) }],
    ),
  };
}

type CloudIrTarget = AIReqObjectRef & { domain: string };
type CommentTarget = CloudIrTarget;

function canonicalEditField(field: string) {
  if (field === "title") return "name";
  if (field === "deil") return "description";
  return field;
}

async function readCloudDragonFieldMetadata({ projectId, irId, domain }: CloudIrTarget) {
  const response = await runCloudDragon(
    ["ir", "fields", irId, "--domain", domain],
    irFieldsResponse,
    projectId,
  );
  if (response.business_no !== irId || response.domain.id !== domain) {
    throw businessRule("云龙返回的字段与当前需求不匹配。");
  }
  const fields = new Map<string, AIReqEditableRequirementField>();
  for (const row of response.fields) {
    if (row.source === "CUSTOM" || /^mkscustfield\d+$/.test(row.field)) continue;
    const field = canonicalEditField(row.field);
    const options = new Map<string, string>();
    for (const option of row.options) {
      if (typeof option === "string" && option) options.set(option, option);
      else if (option && typeof option === "object" && !Array.isArray(option)) {
        const value = option["value"] ?? option["id"] ?? option["key"];
        const label = option["label"] ?? option["name"] ?? option["title"] ?? value;
        if (
          (typeof value === "string" || typeof value === "number") &&
          value !== "" &&
          typeof label === "string"
        ) {
          options.set(String(value), label);
        }
      }
    }
    const currentLabel =
      field === "domain" && row.current === response.domain.id
        ? (response.domain.name ?? undefined)
        : undefined;
    if (currentLabel && options.delete(currentLabel)) options.set(response.domain.id, currentLabel);
    fields.set(field, {
      field,
      label: row.label.trim() || field,
      type: row.type.trim() || null,
      required: row.required,
      options: [...options].map(([value, label]) => ({ value, label })),
      value: row.current,
      currentLabel,
    });
  }
  return { fields: [...fields.values()], rows: response.fields };
}

type PlanningOptions = {
  releases: Map<string, string>;
  iterations: Map<string, Map<string, string>>;
};
const planningOptions = new WeakMap<
  ReadonlyMap<string, CloudDragonRequirement>,
  Map<string, PlanningOptions>
>();

function cataloguePlanningOptions(items: ReadonlyMap<string, CloudDragonRequirement>) {
  const existing = planningOptions.get(items);
  if (existing) return existing;
  const byDomain = new Map<string, PlanningOptions>();
  for (const item of items.values()) {
    let domain = byDomain.get(item.domain);
    if (!domain) {
      domain = { releases: new Map(), iterations: new Map() };
      byDomain.set(item.domain, domain);
    }
    const pi = item.pi ?? "";
    if (pi) domain.releases.set(pi, item.piName?.trim() || domain.releases.get(pi) || pi);
    const id = item["iterateId"];
    const name = item["iterateName"];
    if ((typeof id === "string" && id.trim()) || typeof id === "number") {
      const choices = domain.iterations.get(pi) ?? new Map<string, string>();
      choices.set(
        String(id),
        typeof name === "string" && name.trim() ? name : (choices.get(String(id)) ?? String(id)),
      );
      domain.iterations.set(pi, choices);
    }
  }
  planningOptions.set(items, byDomain);
  return byDomain;
}

export async function readCloudDragonEditableFields(
  target: CloudIrTarget,
  catalogueItems?: ReadonlyMap<string, CloudDragonRequirement>,
) {
  const { fields } = await readCloudDragonFieldMetadata(target);
  const pi = fields.find(({ field }) => field === "pi")?.value;
  const planning = catalogueItems && cataloguePlanningOptions(catalogueItems).get(target.domain);
  return fields.map((field) => {
    if (field.field === "pi" || field.field === "iterateId") {
      const candidates = new Map(
        field.field === "pi" ? planning?.releases : planning?.iterations.get(String(pi ?? "")),
      );
      // 字段元数据可补充尚无 IR 使用的已配置选项，同时保留同步目录观察到的值。
      for (const { value, label } of field.options) candidates.set(value, label);
      return { ...field, options: [...candidates].map(([value, label]) => ({ value, label })) };
    }
    if (field.field === "health_degree" && !field.options.length)
      return {
        ...field,
        options: ["正常", "风险", "阻塞"].map((value) => ({ value, label: value })),
      };
    return field;
  });
}

function matchesRequestedField(
  field: string,
  observed: unknown,
  requested: unknown,
  employeeNumber?: string,
  domains?: readonly AIReqCloudDomain[],
): boolean {
  if (isDeepStrictEqual(observed, requested)) return true;
  if (field === "labels") {
    return (
      (observed === null && Array.isArray(requested) && !requested.length) ||
      (requested === null && Array.isArray(observed) && !observed.length)
    );
  }
  if (typeof requested !== "string") return false;
  const text = requested.trim();
  // 日期、人员和需求空间回读可使用门户的显示形式，不要求与提交的字面值一致。
  if (["developEndTime", "testingEndTime", "expectedImplementationDate"].includes(field)) {
    if (observed === null) return !text;
    if (
      typeof observed === "string" &&
      /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0{1,3})?Z$/.exec(observed.trim())?.[1] === text
    )
      return true;
  }
  if (typeof observed !== "string") return false;
  const actual = observed.trim();
  return (
    actual === text ||
    (employeeNumber !== undefined && actual.split(/\s+/).at(-1) === employeeNumber) ||
    (field === "domain" && domains?.find(({ id }) => id === actual)?.name === text)
  );
}

export async function editCloudDragonRequirement(
  target: CloudIrTarget,
  edit: AIReqRequirementFieldEdit,
  domains?: readonly AIReqCloudDomain[],
): Promise<{
  ir: CloudDragonRequirement;
  status: AIReqRequirementEditReceipt["status"];
  changes?: AIReqRequirementFieldChange[];
}> {
  const { projectId, irId, domain } = target;
  const { field, value, format, expected } = edit;
  const { fields, rows } = await readCloudDragonFieldMetadata(target);
  const description = fields.find((row) => row.field === field);
  if (!description) throw businessRule("云龙未将该字段标为可编辑。");
  const read = async () => {
    const { ir } = await runCloudDragon(
      ["ir", "show", irId, "--domain", domain],
      irResponse,
      projectId,
    );
    if (ir.businessNo !== irId || ir.domain !== domain)
      throw businessRule("云龙返回的 IR 与当前需求不匹配。");
    return ir;
  };
  const current = description.value;
  if (!isDeepStrictEqual(current, expected)) return { ir: await read(), status: "conflict" };
  const requested = format === "json" ? parseJson(value) : value;
  if (requested === undefined) throw businessRule("请输入有效的 JSON 值。");
  if (
    description.required &&
    (requested === null || (typeof requested === "string" && !requested.trim()))
  )
    throw businessRule("该字段为必填项。");
  if (isDeepStrictEqual(current, requested)) {
    const ir = await read();
    return {
      ir,
      status: matchesRequestedField(field, ir[field] ?? null, requested) ? "confirmed" : "conflict",
    };
  }
  const requestedEmployeeNumber =
    ["owner", "seId", "de", "te", "delivererOwner"].includes(field) &&
    requested !== null &&
    requested !== ""
      ? assertDirectoryAccount(requested)
      : undefined;
  if (field === "relatedOwner" && requested !== null) {
    const next = Array.isArray(requested)
      ? requested
      : typeof requested === "string"
        ? requested.split(";").filter(Boolean)
        : [requested];
    const prior = Array.isArray(current)
      ? current
      : typeof current === "string"
        ? current.split(";")
        : [];
    // 允许原样保留门户返回的结构化人员。匹配后消耗旧项，防止通过重复旧值新增条目。
    const remaining = [...prior];
    for (const account of next) {
      const index = remaining.findIndex((entry) => isDeepStrictEqual(entry, account));
      if (index < 0) assertDirectoryAccount(account);
      else remaining.splice(index, 1);
    }
  }
  let args = [format === "json" ? "--field-json" : "--field", `${field}=${value}`];
  if (field === "process") {
    if (
      typeof requested !== "string" ||
      !["初始", "分析", "开发", "测试", "完成"].includes(requested)
    )
      throw businessRule("请选择有效的需求进展。");
    args = ["--process", requested];
  }
  const readBack = () =>
    read().catch(() => {
      throw businessRule("云龙更新结果未确认，请刷新项目核对。");
    });
  const receipt = await runCloudDragon(
    ["ir", "update", irId, "--domain", domain, ...args],
    editResponse,
    projectId,
  ).catch(() => undefined);
  const usable =
    receipt && (field === "domain" || (receipt.ir.businessNo === irId && receipt.ir.domain === domain))
      ? receipt
      : undefined;
  const ir = usable?.ir ?? await readBack();
  const confirmed = matchesRequestedField(
    field,
    ir[field] ?? null,
    requested,
    requestedEmployeeNumber,
    domains,
  );

  // CLI 无条件更新可能已覆盖预检后的外部写入。即使回读命中草稿，也要优先提示冲突；
  // 保留写入回执中的旧值供核对，不盲目回滚并覆盖之后的变更。
  const { before, changed } = usable ?? {};
  let previous = before?.[field];
  if (before && previous === undefined) {
    const metadata = rows.find((row) => canonicalEditField(row.field) === field);
    if (metadata?.portal_field) previous = before[metadata.portal_field];
    if (previous === undefined && metadata) previous = before[metadata.field];
  }
  const conflict = previous !== undefined && !isDeepStrictEqual(previous, current);
  const changes = confirmed && before && changed
    ? Object.entries(changed).flatMap(([key, after]) => {
        if (!Object.hasOwn(before, key) || isDeepStrictEqual(before[key], after)) return [];
        const previous = before[key];
        const label = rows.find((row) => row.field === key || row.portal_field === key)?.label;
        return [
          {
            field: key,
            label: label?.trim() || key,
            before: previous == null || previous === "" ? null : displayField(previous),
            after: after === null || after === "" ? null : displayField(after),
          },
        ];
      })
    : undefined;
  if (conflict) {
    // 换域后原定位已失效；此时 CLI 已按新定位回读，服务端会接着刷新目录。
    const moved = ir.businessNo !== irId || ir.domain !== domain;
    return { ir: moved ? ir : await readBack(), status: "conflict", changes };
  }
  return { ir, status: confirmed ? "confirmed" : "unconfirmed", changes };
}

const commentIdentifier = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;
const pendingCommentLists = new Map<string, Promise<AIReqRequirementComment[]>>();

function commentKey({ projectId, domain, irId }: CommentTarget) {
  // 同一 IR 在新旧页面快照中可能分属不同的域，不能复用另一域的评论请求。
  return JSON.stringify([projectId, domain, irId]);
}

function projectComment(
  item: z.infer<typeof cloudComment>,
  fallbackBody = "",
): AIReqRequirementComment {
  const id = item.id;
  const body = item.detail ?? item.content ?? item.body ?? item.text;
  const author = item.display_author || item.displayAuthor || item.author;
  const createdAt = item.createDate ?? item.createTime ?? item.created_at ?? item.createdAt;
  return {
    id: typeof id === "string" && commentIdentifier.test(id) ? id : null,
    body: body == null ? fallbackBody : displayField(body),
    ...(typeof author === "string" && { author }),
    ...(typeof createdAt === "string" && { createdAt }),
  };
}

export function readCloudDragonComments(target: CommentTarget): Promise<AIReqRequirementComment[]> {
  const key = commentKey(target);
  const pending = pendingCommentLists.get(key);
  if (pending) return pending;
  const request = runCloudDragon(
    ["comment", "list", target.irId, "--domain", target.domain],
    commentListResponse,
    target.projectId,
  )
    .then(({ items }) => items.map((item) => projectComment(item)))
    .finally(() => {
      if (pendingCommentLists.get(key) === request) pendingCommentLists.delete(key);
    });
  pendingCommentLists.set(key, request);
  return request;
}

export async function addCloudDragonComment(
  target: CommentTarget,
  body: string,
): Promise<AIReqRequirementComment> {
  const key = commentKey(target);
  // 用户正文作为单个位置参数传入，允许多行以及以短横线开头的文本。
  const { comment } = await runCloudDragon(
    ["comment", "add", "--domain", target.domain, "--", target.irId, body],
    commentAddResponse,
    target.projectId,
  );
  pendingCommentLists.delete(key);
  return projectComment(comment, body);
}

export async function deleteCloudDragonComment(
  target: CommentTarget,
  commentId: string,
): Promise<null> {
  if (!commentIdentifier.test(commentId)) throw businessRule("评论 ID 无效，请重新加载评论。");
  const key = commentKey(target);
  await runCloudDragon(
    ["comment", "delete", target.irId, commentId, "--domain", target.domain],
    commentDeleteResponse,
    target.projectId,
  );
  pendingCommentLists.delete(key);
  return null;
}

/** 真实云龙删除接口尚未确认，只有独立离线 Mock 支持删除流程。 */
export function cloudDragonDeleteSupported(): boolean {
  return process.env["ZCODE_CLOUDDRAGON_MODE"] === "mock";
}

/** 仅在能确认这次调用没有进入写入时才允许释放操作编号。 */
function cloudDragonWriteDefinitelyFailed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const failure = error as Error & {
    cloudDragonFailureType?: string;
    cloudDragonTimedOut?: boolean;
  };
  if (failure.cloudDragonTimedOut === true) return false;
  if (
    failure.cloudDragonFailureType === "ArgumentError" ||
    failure.cloudDragonFailureType === "AuthenticationError" ||
    failure.cloudDragonFailureType === "ZoneDisabled"
  )
    return true;
  return /找不到 clouddragon|无法执行 clouddragon/.test(failure.message);
}

async function issuedBusinessNo(projectId: string, internalId: string): Promise<string | undefined> {
  try {
    const { items } = await readCloudDragonRequirements(projectId);
    return items.find((item) => item["id"] === internalId)?.businessNo;
  } catch {
    return undefined;
  }
}

async function irStillListed(target: { projectId: string; irId: string }): Promise<boolean | undefined> {
  try {
    const { items } = await readCloudDragonRequirements(target.projectId);
    return items.some((item) => item.businessNo === target.irId);
  } catch {
    return undefined;
  }
}

export async function createCloudDragonRequirement(input: {
  projectId: string;
  domainId: string;
  title: string;
}): Promise<AIReqRequirementMutationResult> {
  const { projectId, domainId, title } = input;
  try {
    const result = await runCloudDragon(
      ["ir", "create", "--domain", domainId, "--name", title, "--compact"],
      mutationResponse,
      projectId,
    );
    if (!result.business_no) {
      // 回查只认内部 ID；找不到业务号则保留待核对，不重复创建。
      const businessNo = await issuedBusinessNo(projectId, result.id);
      return businessNo
        ? { status: "confirmed", irId: businessNo, id: result.id }
        : { status: "pending", id: result.id };
    }
    return { status: "confirmed", irId: result.business_no, id: result.id };
  } catch (error) {
    if (cloudDragonWriteDefinitelyFailed(error)) throw error;
    // 调用已发出但结果不明时返回待核对，交给目录回查，不自动重发。
    return { status: "pending" };
  }
}

export async function deleteCloudDragonRequirement(target: {
  projectId: string;
  irId: string;
  domain: string;
}): Promise<AIReqRequirementMutationResult> {
  if (process.env["ZCODE_CLOUDDRAGON_MODE"] === "disabled")
    throw businessRule("红区通过交接文件读取需求，不连接云龙。");
  if (!cloudDragonDeleteSupported())
    throw businessRule("正式删除接口待正式确认，暂不可用。");
  try {
    await runCloudDragon(
      ["ir", "delete", target.irId, "--domain", target.domain, "--compact"],
      mutationResponse,
      target.projectId,
    );
  } catch (error) {
    if (cloudDragonWriteDefinitelyFailed(error)) throw error;
    // 退出、超时或回执不明都不能当成未写入，继续按目录回查。
  }
  const listed = await irStillListed(target);
  // 回读不可用时不能确认删除；IR 仍在也只保留待核对，不谎报成功。
  return listed === false
    ? { status: "confirmed", irId: target.irId }
    : { status: "pending", irId: target.irId };
}
