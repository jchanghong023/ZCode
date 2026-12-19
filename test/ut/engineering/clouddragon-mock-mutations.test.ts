import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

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
