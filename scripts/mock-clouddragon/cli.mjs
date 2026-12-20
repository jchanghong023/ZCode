import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  domainWithoutPaginationTotal,
  initialCatalogue,
  loadReleases,
  nextIssueIdentity,
} from "./catalogue.mjs";
import {
  applyFieldUpdates,
  CliError,
  describeIrFields,
  invalid,
  invalidStage,
  parseFieldUpdates,
  priorities,
  stages,
  unconfirmedFields,
} from "./ir-fields.mjs";

const personnelFields = {
  owner: "owner",
  "current-owner": "delivererOwner",
  developer: "de",
  designer: "seId",
  tester: "te",
};
const globalFlags = ["project", "timeout", "compact", "debug", "help", "version"];
const commands = {
  "project list": { args: [], flags: ["name"] },
  "project create": { args: [], flags: ["name", "domain", "domain-name"] },
  "project delete": { args: [], flags: [] },
  "domain list": { args: [], flags: [] },
  "release list": { args: [], flags: [] },
  "release create": { args: ["PI"], flags: ["name"] },
  "release delete": { args: ["PI"], flags: [] },
  "demo reset": { args: [], flags: ["confirm"] },
  "ir list": { args: [], flags: ["domain", "process", "page", "page-size", "all"] },
  "ir show": { args: ["IR"], flags: ["domain"] },
  "ir fields": { args: ["IR"], flags: ["domain"] },
  "ir create": {
    args: [],
    flags: [
      "domain",
      "name",
      "description",
      "priority",
      ...Object.keys(personnelFields),
      "expected-date",
    ],
  },
  "ir update": {
    args: ["IR"],
    flags: [
      "domain",
      "name",
      "description",
      "priority",
      ...Object.keys(personnelFields),
      "expected-date",
      "process",
      "field",
      "field-json",
    ],
  },
  "ir delete": { args: ["IR"], flags: ["domain"] },
  "comment list": { args: ["IR"], flags: ["domain"] },
  "comment add": { args: ["IR", "正文"], flags: ["domain"] },
  "comment delete": { args: ["IR", "评论ID"], flags: ["domain", "type"] },
};
const booleanFlags = new Set(["compact", "debug", "help", "version", "all", "confirm"]);
const writes = new Set([
  "project create",
  "project delete",
  "release create",
  "release delete",
  "ir create",
  "ir delete",
  "comment add",
  "comment delete",
]);
const options = Object.fromEntries(
  [...new Set([...globalFlags, ...Object.values(commands).flatMap((c) => c.flags)])].map((flag) => [
    flag,
    {
      type: booleanFlags.has(flag) ? "boolean" : "string",
      multiple: ["domain", "field", "field-json"].includes(flag),
    },
  ]),
);
options.help.short = "h";
const defaultProject = "gmockdev01";
const version = "clouddragon (offline mock) 1.0";

function missing(message) {
  throw new CliError("NotFoundError", message);
}
function positiveInt(raw, option) {
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1)
    invalid(`--${option} 需要正整数。`);
  return value;
}
function projectKey(raw = defaultProject) {
  if (/^https?:\/\//i.test(raw)) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      invalid("项目 URL 无效。");
    }
    const id = /(?:^|\/)project\/([A-Za-z0-9]+)(?:\/|$)/.exec(url.pathname)?.[1];
    if (!id) invalid("URL 缺少有效项目组 ID。");
    return id;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(raw)) invalid("项目组 ID 无效。");
  return raw;
}
function usage(resource, action) {
  const rows = Object.entries(commands).filter(
    ([key]) =>
      !resource || (action ? key === `${resource} ${action}` : key.startsWith(resource + " ")),
  );
  if (!rows.length) invalid("未知命令。");
  return [
    "clouddragon <资源> <动作> [选项]",
    ...rows.map(([key, spec]) =>
      [
        key,
        ...spec.args.map((name) => `<${name}>`),
        ...spec.flags.map((flag) => `[--${flag}${booleanFlags.has(flag) ? "" : " VALUE"}]`),
      ].join(" "),
    ),
    "全局选项  --project ID或URL  --timeout SECONDS  --compact  --debug  --help  --version",
    ...(!resource || resource === "demo"
      ? ["重置指定的离线库：设置 ZCODE_CLOUDDRAGON_MOCK_DB 后运行 demo reset --confirm。"]
      : []),
  ].join("\n");
}
function checkedCommand(values, positionals, tokens) {
  const [resource, action, ...args] = positionals;
  const key = `${resource} ${action}`;
  if (!Object.hasOwn(commands, key)) invalid("未知或缺少命令。使用 --help 查看用法。");
  const spec = commands[key];
  if (args.length !== spec.args.length) invalid(`${key} 需要 ${spec.args.length} 个位置参数。`);
  for (const flag of Object.keys(values)) {
    if (!globalFlags.includes(flag) && !spec.flags.includes(flag))
      invalid(`${key} 不接受 --${flag}。`);
  }
  if (key !== "ir list" && values.domain?.length > 1) invalid("此命令只能指定一个需求域。");
  if (values.process !== undefined && !stages.includes(values.process))
    invalidStage(values.process);
  if (values.priority !== undefined && !priorities.includes(values.priority))
    invalid("未知优先级。");
  if (values.name !== undefined && key !== "project list" && !values.name.trim())
    invalid(key.startsWith("ir ") ? "IR 名称不能为空。" : "名称不能为空。");
  if ((key === "project create" || key === "project delete") && values.project === undefined)
    invalid(`${key} 需要显式指定 --project。`);
  if (key === "project create" && (!values.name || !/^\d+$/.test(values.domain?.[0] ?? "")))
    invalid("创建项目需要 --name 和数字需求域 ID --domain。");
  if (values["domain-name"] !== undefined && !values["domain-name"].trim())
    invalid("需求域名称不能为空。");
  if (key === "release create" && !values.name) invalid("创建版本需要 --name。");
  if (key.startsWith("release ") && args.length && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(args[0]))
    invalid("PI ID 无效。");
  if (key === "demo reset" && (values.project !== undefined || !values.confirm))
    invalid("重置整个离线库需要 --confirm，不接受 --project。");
  const expected = values["expected-date"];
  if (
    expected &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(expected) ||
      !Number.isFinite(Date.parse(expected)) ||
      new Date(expected).toISOString().slice(0, 10) !== expected)
  )
    invalid("日期格式应为 YYYY-MM-DD。");
  if (key === "ir create" && (!values.name || !values.domain?.length))
    invalid("创建 IR 需要 --name 和 --domain。");
  if (key === "ir delete" && !values.domain?.length)
    invalid("删除 IR 需要 --domain 以核对归属。");
  if (key === "ir list" && values.all && values.page !== undefined)
    invalid("--all 与 --page 互斥。");
  if (values.page !== undefined) positiveInt(values.page, "page");
  if (values["page-size"] !== undefined) positiveInt(values["page-size"], "page-size");
  if (spec.args[0] === "IR" && !/^IR\d+$/.test(args[0]))
    invalid("IR 业务号无效。");
  if (key === "comment add" && !args[1].trim()) invalid("评论正文不能为空。");
  const fieldOptions = tokens.filter(
    (token) => token.kind === "option" && ["field", "field-json"].includes(token.name),
  );
  return { key, args, projectId: projectKey(values.project), values, fieldOptions };
}
function domainsFor(project, selections) {
  if (!selections) return project.domains;
  const ids = new Set(
    selections.map((value) => {
      const domain = project.domains.find((d) => d.id === value || d.name === value);
      if (!domain) missing(`找不到需求域 ${value}。`);
      return domain.id;
    }),
  );
  return project.domains.filter((domain) => ids.has(domain.id));
}
function listDomain(domain, issues, values) {
  const reportsTotal = domain.id !== domainWithoutPaginationTotal;
  const rows = issues
    .map((issue) => issue.record)
    .filter(
      (row) =>
        row.domain === domain.id &&
        (values.process === undefined || row.process === values.process),
    );
  const page = Number(values.page ?? 1);
  const size = Number(values["page-size"] ?? 200);
  const offset = (page - 1) * size;
  const items = values.all
    ? [...new Map(rows.map((row) => [row.id, row])).values()]
    : rows.slice(offset, offset + size);
  const hasNextPage = reportsTotal ? offset + size < rows.length : items.length > 0;
  return {
    ...domain,
    items,
    count: items.length,
    page: values.all ? null : page,
    page_size: size,
    total: values.all || !reportsTotal ? null : rows.length,
    next_page: !values.all && hasNextPage ? page + 1 : null,
  };
}
function changesFor(values) {
  const fields = {
    name: "name",
    description: "description",
    priority: "priorityLevel",
    ...personnelFields,
    "expected-date": "expectedImplementationDate",
    process: "process",
  };
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([flag]) => values[flag] !== undefined)
      .map(([flag, field]) => [field, values[flag]]),
  );
}
function execute(catalogue, { key, args, projectId, values, fieldOptions }) {
  const project = catalogue.projects.find((p) => p.id === projectId);
  if (key === "project create") {
    if (project) throw new CliError("ConflictError", `项目 ${projectId} 已存在。`);
    const item = {
      id: projectId,
      name: values.name,
      domains: [{ id: values.domain[0], name: values["domain-name"] ?? values.name }],
    };
    catalogue.projects.push({ ...item, releases: [] });
    return { project: projectId, item };
  }
  if (key === "project list") {
    if (!project && values.project !== undefined) missing(`找不到项目 ${projectId}。`);
    const current = project?.id ?? catalogue.projects[0]?.id ?? projectId;
    const query = (values.name ?? "").toLowerCase();
    return {
      project: current,
      items: catalogue.projects
        .filter((p) => p.name.toLowerCase().includes(query))
        .map((p) => ({ id: p.id, name: p.name, current: p.id === current })),
    };
  }
  if (!project) missing(`找不到项目 ${projectId}。`);
  if (key === "project delete") {
    catalogue.projects.splice(catalogue.projects.indexOf(project), 1);
    catalogue.issues = catalogue.issues.filter((issue) => issue.projectId !== projectId);
    return { project: projectId };
  }
  if (key === "domain list") return { project: projectId, items: project.domains };
  if (key === "release list") return { project: projectId, items: project.releases };
  const issues = catalogue.issues.filter((issue) => issue.projectId === projectId);
  if (key === "release create" || key === "release delete") {
    const [id] = args;
    const index = project.releases.findIndex((release) => release.id === id);
    if (key === "release create") {
      if (index !== -1) throw new CliError("ConflictError", `版本 ${id} 已存在。`);
      const item = { id, name: values.name };
      project.releases.push(item);
      for (const { record } of issues) {
        if (record.pi === id) record.piName = item.name;
      }
      return { project: projectId, item };
    }
    if (index === -1) missing(`当前项目中找不到版本 ${id}。`);
    project.releases.splice(index, 1);
    for (const { record } of issues) {
      if (record.pi === id) {
        record.pi = null;
        record.piName = null;
      }
    }
    return { project: projectId, id };
  }
  const selected = domainsFor(project, values.domain);
  if (key === "ir list")
    return { project: projectId, domains: selected.map((d) => listDomain(d, issues, values)) };
  const actor = process.env.ZCODE_CLOUDDRAGON_MOCK_ACTOR || "a00000001";
  if (key === "ir create") {
    const ir = {
      ...nextIssueIdentity(catalogue),
      domain: selected[0].id,
      description: "## 需求描述\n\n## 验收标准",
      priorityLevel: "中",
      owner: actor,
      process: "初始",
      creator: actor,
      submitter: actor,
      createDate: new Date().toISOString(),
      pi: null,
      piName: null,
      ...changesFor(values),
    };
    catalogue.issues.push({ projectId, record: ir, comments: [] });
    // 模拟门户只回内部 ID、业务号稍后出现的情形；IR 仍入库，可由 ir list 回查定位。
    if (process.env.ZCODE_CLOUDDRAGON_MOCK_DEFER_BUSINESS_NO === "1") {
      return {
        project: projectId,
        domain: ir.domain,
        id: ir.id,
        business_no: null,
        ir: {
          ...ir,
          warning: "业务号尚未返回，请按内部 ID 回查需求列表。",
        },
      };
    }
    return { project: projectId, domain: ir.domain, id: ir.id, business_no: ir.businessNo, ir };
  }
  const issue = issues.find(
    (i) => i.record.businessNo === args[0] && selected.some((d) => d.id === i.record.domain),
  );
  if (!issue) missing(`当前项目和需求域中找不到 ${args[0]}。`);
  const ir = issue.record;
  const location = { project: projectId, domain: ir.domain, business_no: ir.businessNo };
  switch (key) {
    case "ir show":
      return { ...location, ir };
    case "ir fields":
      return {
        business_no: ir.businessNo,
        item_id: ir.id,
        domain: selected.find(({ id }) => id === ir.domain),
        ...describeIrFields(ir, project.domains),
      };
    case "ir delete": {
      // 模拟已受理但回执不明：不改动目录，由服务端回查发现 IR 仍在，保持待核对。
      if (process.env.ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED !== "1") {
        catalogue.issues.splice(catalogue.issues.indexOf(issue), 1);
      }
      return { project: projectId, domain: ir.domain, business_no: ir.businessNo, id: ir.id };
    }
    case "ir update": {
      const updates = parseFieldUpdates(fieldOptions, changesFor(values), ir);
      if (updates.has("domain")) {
        updates.set("domain", domainsFor(project, [updates.get("domain")])[0].id);
      }
      const { changed, before } = applyFieldUpdates(ir, updates);
      // 联动只反映在回读的 IR 中，真实回执是否含联动字段尚待验证。
      if (changed.de && !updates.has("delivererOwner")) ir.delivererOwner = changed.de;
      if (Object.hasOwn(changed, "pi")) {
        ir.piName = project.releases.find((release) => release.id === ir.pi)?.name ?? null;
      }
      if (Object.keys(changed).length) ir.modifiedDate = new Date().toISOString();
      if (changed.process) {
        const field = {
          分析: "turnAnalysisTime",
          开发: "completedAnalysisTime",
          测试: "turnTestTime",
          完成: "completedDate",
        }[ir.process];
        if (field) ir[field] = ir.modifiedDate;
      }
      return { data: { business_no: ir.businessNo, item_id: ir.id, changed, before }, updates };
    }
    case "comment list":
      return { ...location, items: issue.comments };
    case "comment add": {
      const comment = {
        id: randomUUID(),
        type: "comment",
        detail: args[1],
        display_author: actor,
        createDate: new Date().toISOString(),
      };
      issue.comments.push(comment);
      return { ...location, comment };
    }
    case "comment delete": {
      const index = issue.comments.findIndex(
        (c) =>
          c.id === args[1] && (values.type === undefined || (c.type ?? "comment") === values.type),
      );
      if (index < 0) missing("该 IR 下找不到目标评论。");
      issue.comments.splice(index, 1);
      return { ...location, id: args[1] };
    }
    default:
      invalid("未知命令。");
  }
}

function run(command, timeout) {
  const database = process.env.ZCODE_CLOUDDRAGON_MOCK_DB;
  const reset = command.key === "demo reset";
  const mode = process.env.ZCODE_CLOUDDRAGON_MODE;
  if (reset && (!database?.trim() || (mode && mode !== "mock")))
    invalid("重置需要显式指定 ZCODE_CLOUDDRAGON_MOCK_DB，且仅适用于离线云龙。");
  const path = database
    ? resolve(database)
    : fileURLToPath(new URL("../../.zcode-runtime/clouddragon.sqlite", import.meta.url));
  if (!reset) mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: !reset });
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.min(2147483647, Math.ceil(timeout * 1000))}`);
    if (!reset)
      db.exec("CREATE TABLE IF NOT EXISTS catalogue (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
    // 每次 CLI 调用都是独立进程，读写同一事务可避免并发评论或 IR 更新互相覆盖。
    const result = db
      .transaction(() => {
        const stored = db.query("SELECT data FROM catalogue WHERE id = 1").get();
        const previous = stored && JSON.parse(stored.data);
        if (
          reset &&
          (!Array.isArray(previous?.projects) ||
            !Array.isArray(previous?.issues) ||
            !Number.isSafeInteger(previous?.nextSequence))
        )
          missing("目标不是已初始化的离线云龙库。");
        const catalogue = reset || !stored ? initialCatalogue() : previous;
        if (reset) catalogue.nextSequence = Math.max(catalogue.nextSequence, previous.nextSequence);
        loadReleases(catalogue);
        const data = reset ? { database: path, reset: true } : execute(catalogue, command);
        const changed = command.key === "ir update" && Object.keys(data.data.changed).length > 0;
        if (reset || !stored || changed || writes.has(command.key)) {
          try {
            db.query("INSERT OR REPLACE INTO catalogue(id, data) VALUES (1, ?)").run(
              JSON.stringify(catalogue),
            );
          } catch (error) {
            // 此异常发生在提交前，事务因抛错回滚；不把提交或输出阶段的失败当成未写入。
            if (command.key === "comment add")
              throw new CliError("CommentNotWritten", error.message);
            throw error;
          }
        }
        if (command.key !== "ir update") return { data };

        // 门户忽略字段时，已接受的字段仍会写入。事务内回读快照，提交后再报告差异。
        const saved = JSON.parse(db.query("SELECT data FROM catalogue WHERE id = 1").get().data);
        const ir = saved.issues.find(
          (issue) => issue.projectId === command.projectId && issue.record.id === data.data.item_id,
        )?.record;
        return {
          data: { ...data.data, ir },
          unconfirmed: ir ? unconfirmedFields(ir, data.updates) : [...data.updates.keys()],
        };
      })
      .immediate();
    if (result.unconfirmed?.length) {
      throw new CliError(
        "UpdateUnconfirmedError",
        `CloudDragon accepted the update for '${command.args[0]}', but the read-back did not confirm: ${result.unconfirmed.join(", ")}.`,
      );
    }
    return result.data;
  } finally {
    db.close();
  }
}

let debug = false;
try {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options,
      allowPositionals: true,
      tokens: true,
    });
  } catch (error) {
    invalid(error.message);
  }
  const { values, positionals, tokens } = parsed;
  debug = values.debug === true;
  if (values.help || values.version) {
    process.stdout.write((values.version ? version : usage(...positionals)) + "\n");
  } else {
    const command = checkedCommand(values, positionals, tokens);
    const timeout = Number(values.timeout ?? 20);
    if (!Number.isFinite(timeout) || timeout <= 0) invalid("--timeout 需要正数。");
    const data = run(command, timeout);
    process.stdout.write(
      JSON.stringify({ ok: true, data }, null, values.compact ? undefined : 2) + "\n",
    );
  }
} catch (error) {
  const type = error instanceof CliError ? error.name : "ExecutionError";
  process.stderr.write(
    JSON.stringify({ ok: false, error: { type, message: error.message } }) + "\n",
  );
  if (debug) process.stderr.write(error.stack + "\n");
  process.exitCode = type === "ArgumentError" ? 2 : 1;
}
