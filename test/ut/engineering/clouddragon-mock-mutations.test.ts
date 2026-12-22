import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "bun:test";

const cli = fileURLToPath(new URL("../../../scripts/mock-clouddragon/cli.mjs", import.meta.url));
const project = "gmockdev01";
const domain = "900001";
const seeded = "IR20990101000001";
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "zcode-clouddragon-mutations-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function invoke(environment: NodeJS.ProcessEnv, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, "--compact", ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      ZCODE_CLOUDDRAGON_MODE: "mock",
      ZCODE_CLOUDDRAGON_MOCK_DB: join(directory, "clouddragon.sqlite"),
      ...environment,
    },
  });
  if (result.error) throw result.error;
  return result;
}

function command(...args: string[]) {
  return invoke({}, ...args);
}

function read(...args: string[]) {
  const result = command(...args);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout).data;
}

function readJson<T>(...args: string[]): T {
  const result = command(...args);
  expect(result.status, result.stderr).toBe(0);
  const envelope: { ok: boolean; data: T } = JSON.parse(result.stdout);
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

function listed(businessNo: string, projectId = project) {
  const data = read("ir", "list", "--all", "--project", projectId);
  return data.domains
    .flatMap((group: { items: { businessNo: string }[] }) => group.items)
    .some((item: { businessNo: string }) => item.businessNo === businessNo);
}

function create(title: string, environment: NodeJS.ProcessEnv = {}) {
  const result = invoke(
    environment,
    "ir",
    "create",
    "--project",
    project,
    "--domain",
    domain,
    "--name",
    title,
  );
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout).data;
}

function expectFailure(status: number, type: string, ...args: string[]) {
  const result = command(...args);
  expect(result.status, result.stderr).toBe(status);
  expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, error: { type } });
}

test("创建回读、按项目需求域删除后目录复核", () => {
  const created = create("跨进程创建的需求");
  expect(created.business_no).toMatch(/^IR\d+$/);
  expect(created.domain).toBe(domain);
  // 另一进程按内部 ID 和目录回查都能定位到新需求。
  const groups = read("ir", "list", "--all", "--project", project).domains as {
    items: { id: string; businessNo: string }[];
  }[];
  const found = groups.flatMap((group) => group.items).find((item) => item.id === created.id);
  expect(found?.businessNo).toBe(created.business_no);
  expect(
    read("ir", "show", created.business_no, "--project", project, "--domain", domain).ir,
  ).toMatchObject({ businessNo: created.business_no, name: "跨进程创建的需求" });

  const deleted = read(
    "ir",
    "delete",
    created.business_no,
    "--project",
    project,
    "--domain",
    domain,
  );
  expect(deleted).toMatchObject({
    project,
    domain,
    business_no: created.business_no,
    id: created.id,
  });
  expect(listed(created.business_no)).toBe(false);
  expectFailure(
    1,
    "NotFoundError",
    "ir",
    "show",
    created.business_no,
    "--project",
    project,
    "--domain",
    domain,
  );
});

test("删除必须带需求域，错误项目、错误域和错误编号都不改动目录", () => {
  expectFailure(2, "ArgumentError", "ir", "delete", seeded, "--project", project);
  expectFailure(
    1,
    "NotFoundError",
    "ir",
    "delete",
    seeded,
    "--project",
    "gmockdev02",
    "--domain",
    "900002",
  );
  expectFailure(
    1,
    "NotFoundError",
    "ir",
    "delete",
    seeded,
    "--project",
    project,
    "--domain",
    "900003",
  );
  expectFailure(
    1,
    "NotFoundError",
    "ir",
    "delete",
    "IR99999999999999",
    "--project",
    project,
    "--domain",
    domain,
  );
  expect(listed(seeded)).toBe(true);
});

test("业务号延迟与删除回执不明时仍按真实目录核对", () => {
  const deferred = create("延迟业务号", {
    ZCODE_CLOUDDRAGON_MOCK_DEFER_BUSINESS_NO: "1",
  });
  expect(deferred.business_no).toBeNull();
  expect(deferred.ir.warning).toContain("回查");
  const groups = read("ir", "list", "--all", "--project", project).domains as {
    items: { id: string; businessNo: string }[];
  }[];
  const found = groups.flatMap((group) => group.items).find((item) => item.id === deferred.id);
  expect(found?.businessNo).toMatch(/^IR\d+$/);

  // 模拟已受理但写入结果不明：回执成功，目录里 IR 仍在，不能当作已删除。
  const unconfirmed = invoke(
    { ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED: "1" },
    "ir",
    "delete",
    found!.businessNo,
    "--project",
    project,
    "--domain",
    domain,
  );
  expect(unconfirmed.status, unconfirmed.stderr).toBe(0);
  expect(listed(found!.businessNo)).toBe(true);
});

test("不同离线数据库互不读写", () => {
  const other = join(directory, "isolated", "clouddragon.sqlite");
  const created = create("只写入隔离库");
  const otherResult = spawnSync(
    process.execPath,
    [cli, "--compact", "ir", "list", "--all", "--project", project],
    {
      encoding: "utf8",
      env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: other },
    },
  );
  expect(otherResult.status, otherResult.stderr).toBe(0);
  const otherGroups = JSON.parse(otherResult.stdout).data.domains as {
    items: { businessNo: string }[];
  }[];
  const otherItems = otherGroups.flatMap((group) => group.items);
  expect(otherItems.some((item) => item.businessNo === created.business_no)).toBe(false);
  expect(otherItems.some((item) => item.businessNo === seeded)).toBe(true);
});

test("跨进程增删离线项目与版本，版本删除不删除需求和评论", () => {
  const target = ["--project", "ghome"];
  const scope = [...target, "--domain", "990001"];
  const projects = () => read("project", "list").items;

  read("project", "create", ...scope, "--name", "家庭试用", "--domain-name", "试用需求");
  expect(projects()).toContainEqual({ id: "ghome", name: "家庭试用", current: false });
  expect(read("domain", "list", ...target).items).toEqual([{ id: "990001", name: "试用需求" }]);
  expectFailure(1, "ConflictError", "project", "create", ...scope, "--name", "重复项目");

  read("release", "create", "990", ...target, "--name", "试用版");
  expect(read("release", "list", ...target).items).toEqual([{ id: "990", name: "试用版" }]);
  expectFailure(1, "ConflictError", "release", "create", "990", ...target, "--name", "重复版本");
  expectFailure(1, "NotFoundError", "release", "delete", "990", "--project", project);

  const issue = read("ir", "create", ...scope, "--name", "试用需求").business_no;
  expect(read("ir", "update", issue, ...scope, "--field", "pi=990").ir)
    .toMatchObject({ pi: "990", piName: "试用版" });
  const comment = read("comment", "add", issue, "试用评论", ...scope).comment;
  read("release", "delete", "990", ...target);
  expect(read("release", "list", ...target).items).toEqual([]);
  expect(read("ir", "show", issue, ...scope).ir).toMatchObject({ pi: null, piName: null });
  expect(read("comment", "list", issue, ...scope).items).toEqual([comment]);

  read("comment", "delete", issue, comment.id, ...scope);
  expect(read("comment", "list", issue, ...scope).items).toEqual([]);
  expectFailure(1, "NotFoundError", "comment", "delete", issue, comment.id, ...scope);

  read("project", "delete", ...target);
  expect(projects()).not.toContainEqual(expect.objectContaining({ id: "ghome" }));
  expectFailure(1, "NotFoundError", "ir", "show", issue, ...scope);
  read("project", "create", ...scope, "--name", "重新建立试用");
  expect(listed(issue, "ghome")).toBe(false);
});

test("仅确认后重置指定离线库，删除的示例在独立进程中不会自行恢复", () => {
  const database = join(directory, "clouddragon.sqlite");
  const target = ["--project", project, "--domain", domain];
  const projects = () => read("project", "list").items;
  const releases = () => read("release", "list", "--project", project).items;
  const comments = () => read("comment", "list", seeded, ...target).items;
  const known = () => listed("IR20990101000002");
  const initialProjects = projects();
  const initialReleases = releases();
  const initialComments = comments();
  expect(initialProjects).toContainEqual(expect.objectContaining({ id: "gmocklander" }));
  expect(initialReleases).toContainEqual({ id: "101", name: "体验优化" });
  expect(initialComments[0]).toMatchObject({ detail: expect.stringContaining("需求澄清记录") });

  const other = join(directory, "other.sqlite");
  const isolated = invoke({ ZCODE_CLOUDDRAGON_MOCK_DB: other }, "project", "delete", "--project", "gmocksailor");
  expect(isolated.status, isolated.stderr).toBe(0);

  const custom = create("只应保留到主动重置");
  read("project", "delete", "--project", "gmocklander");
  read("release", "delete", "101", "--project", project);
  read("ir", "delete", "IR20990101000002", ...target);
  read("comment", "delete", seeded, initialComments[0].id, ...target);

  expectFailure(2, "ArgumentError", "demo", "reset");
  expectFailure(2, "ArgumentError", "demo", "reset", "--confirm", "--project", project);
  const noTarget = invoke({ ZCODE_CLOUDDRAGON_MOCK_DB: "" }, "demo", "reset", "--confirm");
  expect(noTarget.status).toBe(2);
  const real = invoke({ ZCODE_CLOUDDRAGON_MODE: "real" }, "demo", "reset", "--confirm");
  expect(real.status).toBe(2);
  expect(projects()).not.toContainEqual(expect.objectContaining({ id: "gmocklander" }));
  expect(releases()).not.toContainEqual({ id: "101", name: "体验优化" });
  expect(known()).toBe(false);
  expect(comments()).toEqual(initialComments.slice(1));
  expect(listed(custom.business_no)).toBe(true);

  expect(read("demo", "reset", "--confirm")).toEqual({ database, reset: true });
  expect(projects()).toEqual(initialProjects);
  expect(releases()).toEqual(initialReleases);
  expect(known()).toBe(true);
  expect(comments()).toEqual(initialComments);
  expect(listed(custom.business_no)).toBe(false);
  expect(create("重置后创建").business_no).not.toBe(custom.business_no);
  const otherProjects = invoke({ ZCODE_CLOUDDRAGON_MOCK_DB: other }, "project", "list");
  expect(otherProjects.status, otherProjects.stderr).toBe(0);
  expect(JSON.parse(otherProjects.stdout).data.items).not.toContainEqual(
    expect.objectContaining({ id: "gmocksailor" }),
  );
});

test("正常重启沿用已修改样例和评论，不补回已删除项目，显式重置才恢复首次示例", () => {
  const target = ["--project", project];
  const scope = [...target, "--domain", domain];
  const domains = () =>
    readJson<{ items: { id: string; name: string }[] }>("domain", "list", ...target).items;
  const issue = () =>
    readJson<{ ir: { name: string; process: string; priorityLevel: string } }>(
      "ir",
      "show",
      seeded,
      ...scope,
    ).ir;
  const items = () =>
    readJson<{ items: { id: string; detail: string }[] }>(
      "comment",
      "list",
      seeded,
      ...target,
    ).items;
  expect(domains()).toHaveLength(2);
  const initial = items();
  expect(initial).toHaveLength(2);
  const [first, second] = initial;
  if (!first || !second) throw new Error("示例需求缺少两条初始评论。");

  read("ir", "update", seeded, "--name", "用户改过的样例", "--priority", "低", ...target);
  read("ir", "update", seeded, "--process", "完成", ...target);
  read("comment", "delete", seeded, first.id, ...target);
  const added = readJson<{ comment: { id: string } }>(
    "comment",
    "add",
    seeded,
    "用户补充评论",
    ...target,
  ).comment;
  read("ir", "delete", "IR20990101000002", ...scope);
  read("project", "delete", "--project", "gmocksailor");

  const projects = () => readJson<{ items: { id: string }[] }>("project", "list").items;
  expect(projects()).not.toContainEqual(expect.objectContaining({ id: "gmocksailor" }));
  expect(listed("IR20990101000002")).toBe(false);
  expect(issue()).toMatchObject({ name: "用户改过的样例", process: "完成", priorityLevel: "低" });
  const edited = items();
  expect(edited).toEqual([
    { ...second, detail: second.detail },
    { ...added, detail: "用户补充评论" },
  ]);

  expect(projects()).not.toContainEqual(expect.objectContaining({ id: "gmocksailor" }));
  expect(listed("IR20990101000002")).toBe(false);
  expect(items()).toEqual(edited);
  expect(issue()).toMatchObject({ name: "用户改过的样例", process: "完成", priorityLevel: "低" });

  expect(read("demo", "reset", "--confirm")).toEqual({
    database: join(directory, "clouddragon.sqlite"),
    reset: true,
  });
  expect(projects()).toContainEqual(expect.objectContaining({ id: "gmocksailor" }));
  expect(listed("IR20990101000002")).toBe(true);
  expect(issue()).toMatchObject({ name: "按需求域筛选需求列表", process: "开发", priorityLevel: "高" });
  expect(items()).toEqual(initial);
  expect(readJson<{ id: string }>("comment", "delete", seeded, first.id, ...target).id).toBe(
    first.id,
  );
  expect(items()).toEqual([second]);
});

test("重置不创建不存在的库，也不修改非离线 SQLite", () => {
  const absent = command("demo", "reset", "--confirm");
  expect(absent.status).toBe(1);
  expect(existsSync(join(directory, "clouddragon.sqlite"))).toBe(false);

  const database = join(directory, "unrelated.sqlite");
  using db = new Database(database);
  db.exec("CREATE TABLE catalogue (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
  db.query("INSERT INTO catalogue VALUES (1, ?)").run(JSON.stringify({ data: "保留原数据" }));
  const result = invoke({ ZCODE_CLOUDDRAGON_MOCK_DB: database }, "demo", "reset", "--confirm");
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr).error.type).toBe("NotFoundError");
  expect(db.query("SELECT data FROM catalogue WHERE id = 1").get()).toEqual({
    data: JSON.stringify({ data: "保留原数据" }),
  });
});
