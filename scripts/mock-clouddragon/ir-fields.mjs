import { isDeepStrictEqual } from "node:util";

export class CliError extends Error {
  constructor(type, message) {
    super(message);
    this.name = type;
  }
}

export function invalid(message) {
  throw new CliError("ArgumentError", message);
}

export const stages = ["初始", "分析", "开发", "测试", "完成"];
export const priorities = ["高", "中", "低"];

export function invalidStage(value) {
  invalid(`invalid process '${value}'; choose from ${stages.join(", ")}`);
}

const fields = new Map([
  ["name", { label: "标题", type: "string", required: true }],
  ["description", { label: "详情", type: "string", nullable: false }],
  ["domain", { label: "需求空间", type: "string", required: true }],
  ["pi", { label: "PI", type: "string" }],
  ["iterateId", { label: "迭代", type: "string" }],
  ["process", { label: "进展", type: "string", required: true, options: stages }],
  ["priorityLevel", { label: "优先级", type: "string", options: priorities }],
  ["estimatedWorkloadManday", { label: "预估工作量", type: "number" }],
  ["pmsWorkloadKloc", { label: "预估代码行(KLOC)", type: "number" }],
  ["health_degree", { label: "健康状态", type: "string", options: ["正常", "风险", "阻塞"] }],
  ["serviceName", { label: "微服务", type: "string" }],
  ["businessCode", { label: "业务编码", type: "string" }],
  ["noBreakReason", { label: "无需分解原因", type: "string" }],
  ["industry", { label: "是否涉及网络安全", type: "json" }],
  ["needBreak", { label: "是否需要分解", type: "boolean" }],
  ["targetCustomer", { label: "目标用户", type: "string" }],
  ["noDevelopReason", { label: "无需代码开发原因", type: "string" }],
  ["needDevelop", { label: "是否需要代码开发", type: "boolean" }],
  ["owner", { label: "需求提出人", type: "string" }],
  ["seId", { label: "设计责任人", type: "string" }],
  ["de", { label: "开发责任人", type: "string" }],
  ["relatedOwner", { label: "关联责任人", type: "array", split: true }],
  ["te", { label: "测试责任人", type: "string" }],
  ["delivererOwner", { label: "当前责任人", type: "string" }],
  ["developEndTime", { label: "计划开发结束时间", type: "string", date: true }],
  ["testingEndTime", { label: "计划测试结束时间", type: "string", date: true }],
  ["expectedImplementationDate", { label: "用户期望交付时间", type: "string", date: true }],
  ["demandSource", { label: "需求来源", type: "string" }],
  ["netype", { label: "架构元素", type: "json" }],
  ["subType", { label: "需求类型", type: "string" }],
  ["labels", { label: "标签", type: "array" }],
  ["pmsRRNumber", { label: "下游RR编号", type: "string" }],
  [
    "correspondingCategory",
    { label: "所属领域", type: "json", options: ["硬件", "软件", "软硬件", "其他"] },
  ],
  ["isRelatedMicroService", { label: "是否需要关联微服务", type: "boolean" }],
  ["isRelatedDoc", { label: "是否需要关联文档", type: "boolean" }],
  ["isRelatedArc", { label: "是否需要关联架构元素", type: "boolean" }],
  ["board", { label: "硬件单板信息", type: "json" }],
  ["trustCategory", { label: "需求分类", type: "json" }],
  ["verificationPolicy", { label: "验证策略", type: "json" }],
  ["verificationPolicyDesc", { label: "验证策略描述", type: "string" }],
  [
    "pmsNetworkSecurityIdentity",
    {
      label: "网络安全标识",
      type: "json",
      options: [
        "网络安全受控特性",
        "网络安全必备特性",
        "网络安全价值特性",
        "违反网络安全红线",
        "网络安全其他需求",
        "不涉及",
      ],
    },
  ],
  [
    "implTracingState",
    {
      label: "需求开发跟踪状态",
      type: "json",
      options: ["开发初始", "开发进行中", "开发等待/挂起", "开发完成"],
    },
  ],
]);

const readonlyFields = new Set([
  "id",
  "businessNo",
  "creator",
  "submitter",
  "createDate",
  "modifiedBy",
  "modifiedDate",
  "piName",
  "turnAnalysisTime",
  "completedAnalysisTime",
  "turnTestTime",
  "completedDate",
  "sumWorkloadManday",
  "baseline",
  "rrBusinessNo",
  "isDecompose",
  "comments",
  "pmsPI",
  "realWorkloadKloc",
  "realWorkloadManday",
  "attachment",
  "systemid",
  "pmsStatus",
  "archived",
  "customProps",
]);

const ignoredFields = new Set([
  "businessCode",
  "correspondingCategory",
  "trustCategory",
  "verificationPolicy",
  "implTracingState",
  "pmsRRNumber",
  "industry",
]);

const aliases = new Map([
  ["title", "name"],
  ["deil", "description"],
]);
const isCustomField = (field) => typeof field === "string" && /^mkscustfield\d+$/.test(field);
const customProperties = (ir) => (Array.isArray(ir.customProps) ? ir.customProps : []);
const customProperty = (ir, field) => customProperties(ir).find((prop) => prop?.name === field);

function currentValue(ir, field) {
  if (Object.hasOwn(ir, field)) return ir[field];
  return isCustomField(field) ? (customProperty(ir, field)?.value ?? null) : null;
}

const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const isoMidnight = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0{1,3})?Z$/;

function comparableValue(field, value) {
  if (field === "labels" && (value == null || (Array.isArray(value) && !value.length))) return null;
  if (typeof value !== "string") return value;
  const text = value.trim();
  return fields.get(field)?.date ? (isoMidnight.exec(text)?.[1] ?? text) : text;
}

function sameFieldValue(field, previous, next) {
  return isDeepStrictEqual(comparableValue(field, previous), comparableValue(field, next));
}

export function describeIrFields(ir, domains) {
  const customFields = [
    ...new Set([
      "mkscustfield1",
      ...Object.keys(ir).filter(isCustomField),
      ...customProperties(ir)
        .map((prop) => prop?.name)
        .filter(isCustomField),
    ]),
  ];
  const editable = [...fields]
    .filter(([field]) => field !== "labels" || Object.hasOwn(ir, field))
    .map(([field, spec]) => ({
      field,
      portal_field: { name: "title", description: "deil" }[field] ?? field,
      label: spec.label,
      source: "SYSTEM",
      type: "",
      required: spec.required ?? false,
      options: field === "domain" ? domains.map(({ name }) => name) : (spec.options ?? []),
      current: currentValue(ir, field),
    }));
  editable.push(
    ...customFields.map((field) => {
      const current = currentValue(ir, field);
      return {
        field,
        portal_field: field,
        label: field,
        source: "CUSTOM",
        type: "3",
        required: false,
        options: field === "mkscustfield1" ? ["选项一", "选项二"] : [],
        current: Array.isArray(current) ? current.join(";") : current,
      };
    }),
  );
  const editableKeys = new Set(editable.map(({ field }) => field));
  const readonly = [...new Set([...readonlyFields, ...Object.keys(ir)])]
    .filter((field) => !editableKeys.has(field))
    .map((field) => ({ field, value: currentValue(ir, field) }));
  return {
    count: editable.length,
    read_only_count: readonly.length,
    fields: editable,
    read_only: readonly,
  };
}

export function parseFieldUpdates(options, legacyChanges, ir) {
  const updates = new Map(Object.entries(legacyChanges));
  const rejected = new Set();
  for (const { name: option, value: assignment } of options) {
    const json = option === "field-json";
    const separator = assignment.indexOf("=");
    if (separator <= 0) invalid(`--${option} 需要 KEY=VALUE。`);
    const key = assignment.slice(0, separator);
    const field = aliases.get(key) ?? key;
    const custom = isCustomField(field);
    const spec = fields.get(field);
    if (!spec && !custom) {
      if (readonlyFields.has(field) || Object.hasOwn(ir, field)) {
        rejected.add(key);
        continue;
      }
      invalid(`未知字段 ${key}。`);
    }
    const raw = assignment.slice(separator + 1);
    let value = raw;
    if (json) {
      try {
        value = JSON.parse(raw);
      } catch {
        invalid(`字段 ${key} 的 JSON 无效。`);
      }
    } else if (spec?.split) {
      value = raw
        .split(";")
        .map((item) => item.trim())
        .filter(Boolean);
    } else if (spec?.type === "number") {
      value = raw.trim() ? Number(raw) : null;
    } else if (spec?.type === "boolean") {
      const booleans = new Map([
        ["true", true],
        ["false", false],
        ["1", true],
        ["0", false],
        ["是", true],
        ["否", false],
      ]);
      value = booleans.get(raw.toLowerCase());
    }
    if (custom && Array.isArray(value)) {
      if (!value.every((item) => typeof item === "string"))
        invalid(`字段 ${key} 的多选值需要 JSON 字符串数组。`);
      value = value.join(";");
    }
    if (field === "process" && !stages.includes(value)) invalidStage(value);
    if (spec && !validValue(spec, value)) invalid(`字段 ${key} 的值无效（${spec.type}）。`);
    updates.set(field, value);
  }
  if (rejected.size)
    throw new CliError(
      "CloudDragonError",
      `Cannot edit read-only IR field(s): ${[...rejected].join(", ")}.`,
    );
  if (!updates.size) invalid("至少需要一个更新字段。");
  if (updates.has("process") && updates.size !== 1)
    invalid("--process and IR details must be updated in separate commands");
  return updates;
}

function validValue(spec, value) {
  if (spec.required && (value === null || (typeof value === "string" && !value.trim())))
    return false;
  if (value === null) return spec.nullable !== false;
  if (spec.options && !spec.options.includes(value)) return false;
  if (spec.type === "array") return Array.isArray(value);
  if (spec.type === "number") return Number.isFinite(value);
  return spec.type === "json" || typeof value === spec.type;
}

export function applyFieldUpdates(ir, updates) {
  const changed = {};
  const before = {};
  for (const [field, value] of updates) {
    if (ignoredFields.has(field)) continue;
    const previous = currentValue(ir, field);
    const custom = isCustomField(field);
    const property = custom ? customProperty(ir, field) : undefined;
    if (
      sameFieldValue(field, previous, value) &&
      (!custom ||
        (Object.hasOwn(ir, field) && property && sameFieldValue(field, property.value, value)))
    )
      continue;
    // 已按 ISO 零点存储的日期沿用原格式，回读时可与提交的纯日期核对。
    const saved =
      fields.get(field)?.date &&
      typeof previous === "string" &&
      isoMidnight.test(previous.trim()) &&
      typeof value === "string" &&
      dateOnly.test(value.trim())
        ? `${value.trim()}T00:00:00.000Z`
        : value;
    before[field] = previous;
    ir[field] = saved;
    changed[field] = saved;
    if (custom) {
      if (property) property.value = value;
      else ir.customProps = [...customProperties(ir), { name: field, value }];
    }
  }
  return { changed, before };
}

export function unconfirmedFields(ir, updates) {
  return [...updates]
    .filter(
      ([field, value]) =>
        !sameFieldValue(field, currentValue(ir, field), value) ||
        (isCustomField(field) && !sameFieldValue(field, customProperty(ir, field)?.value, value)),
    )
    .map(([field]) => field);
}
