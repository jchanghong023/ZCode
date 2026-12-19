import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AIREQ_ROLE_ADMINISTRATOR } from "../../../packages/services/src/aireq/index.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import {
  openProduction,
  productionStore,
  type ProductionStore,
} from "../../../packages/server/src/aireq/production-store.js";
import {
  assertAIReqEmployeeAllowed,
  assertDirectoryAccount,
  configureAIReqAdministrators,
  exportSystemAllowlist,
  importSystemAllowlist,
  isAIReqAdministrator,
  isAIReqEmployeeAllowed,
  onSystemAllowlistChanged,
  readAllowlistWorkbook,
  readDirectoryAccount,
  readDirectoryEmployeeNumber,
  readEmployeeName,
  readOperationEmployee,
  readSystemAllowlist,
  searchDirectoryPeople,
} from "../../../packages/server/src/aireq/system-allowlist.js";
import {
  allowlistBytes,
  expectBusinessReject,
  expectBusinessThrow,
  memberRow,
  workbookBytes,
} from "./helpers.js";

const admin = { employeeId: AIREQ_ROLE_ADMINISTRATOR, clientId: "allowlist-ut-admin" };
const asAdmin = <T>(fn: () => T): T => withAIReqIdentity(admin, fn);
const asMember = <T>(employeeId: string, fn: () => T): T =>
  withAIReqIdentity({ employeeId, clientId: "allowlist-ut-member" }, fn);

let root: string;
let store: ProductionStore;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-allowlist-"));
  store = openProduction("yellow", join(root, "yellow"), join(root, "exchange"));
});

afterEach(() => {
  configureAIReqAdministrators([]);
});

afterAll(async () => {
  store.db.close();
  await rm(root, { recursive: true, force: true });
});

/** Replace the whole allowlist with the given rows as the built-in administrator. */
async function replaceWith(rows: readonly (readonly unknown[])[]) {
  const revision = asAdmin(() => readSystemAllowlist().revision);
  const bytes = await allowlistBytes(rows);
  return asAdmin(() => importSystemAllowlist(bytes, true, revision));
}

async function parseAsAdmin(bytes: Uint8Array) {
  return asAdmin(() => readAllowlistWorkbook(bytes));
}

describe("启动追加管理员配置", () => {
  it("内置管理员始终存在，追加账号做裁剪与小写归一化", () => {
    expect(isAIReqAdministrator(AIREQ_ROLE_ADMINISTRATOR)).toBe(true);
    configureAIReqAdministrators(["  G76543210 ", "a12345678", "A12345678"]);
    expect(isAIReqAdministrator("g76543210")).toBe(true);
    expect(isAIReqAdministrator("a12345678")).toBe(true);
    expect(isAIReqAdministrator(AIREQ_ROLE_ADMINISTRATOR)).toBe(true);
    expect(isAIReqEmployeeAllowed("g76543210")).toBe(true);
  });

  it("空追加列表只保留内置管理员", () => {
    configureAIReqAdministrators(["g76543210"]);
    configureAIReqAdministrators([]);
    expect(isAIReqAdministrator("g76543210")).toBe(false);
    expect(isAIReqAdministrator(AIREQ_ROLE_ADMINISTRATOR)).toBe(true);
  });

  it.each([
    [["bad"]],
    [[""]],
    [["   "]],
    [["a1234567"]],
    [["a12345678", "not-an-account"]],
    [["not-an-account", "a12345678"]],
  ])("含无效账号 %j 时保留上一次配置不变", (accounts) => {
    configureAIReqAdministrators(["g76543210"]);
    expect(() => configureAIReqAdministrators(accounts as string[])).toThrow(
      "appendAdmins 需要有效公司账号。",
    );
    expect(isAIReqAdministrator("g76543210")).toBe(true);
    expect(isAIReqAdministrator("a12345678")).toBe(false);
  });

  it("追加管理员不进入持久化白名单快照", async () => {
    configureAIReqAdministrators(["g76543210"]);
    await replaceWith([memberRow()]);
    const snapshot = asAdmin(() => readSystemAllowlist());
    expect(snapshot.members.map((m) => m.account)).toEqual(["a00000001"]);
    expect(productionStore().get("systemAllowlist")).toEqual(snapshot);
  });
});

describe("白名单导入与读取", () => {
  it("替换导入归一化账号与工号、按工号排序并递增修订", async () => {
    const fired = vi.fn();
    const off = onSystemAllowlistChanged(fired);
    try {
      const before = asAdmin(() => readSystemAllowlist());
      const next = await replaceWith([
        memberRow({ account: "B22222222", employeeNumber: "22222222", nameZh: "乙" }),
        memberRow({ account: "AWX7654321", employeeNumber: "WX7654321", nameZh: "丙" }),
        memberRow({ account: "123456789", employeeNumber: 1234, nameZh: "甲" }),
      ]);
      expect(fired).toHaveBeenCalledTimes(1);
      expect(next.revision).toBe(before.revision + 1);
      expect(next).not.toBe(before);
      expect(before.members).not.toEqual(next.members);
      expect(next.members.map((m) => [m.account, m.employeeNumber, m.nameZh])).toEqual([
        ["123456789", "00001234", "甲"],
        ["b22222222", "22222222", "乙"],
        ["awx7654321", "wx7654321", "丙"],
      ]);
      expect(asAdmin(() => readSystemAllowlist())).toBe(next);
      expect(productionStore().get("systemAllowlist")).toEqual(next);
    } finally {
      off.dispose();
    }
  });

  it("合并导入按工号更新已有成员并新增成员，修订只递增一次", async () => {
    const first = await replaceWith([
      memberRow({ employeeNumber: "00000001", nameZh: "旧名" }),
      memberRow({ account: "b00000002", employeeNumber: "00000002", nameZh: "保留" }),
    ]);
    const mergedBytes = await allowlistBytes([
      memberRow({ employeeNumber: "00000001", nameZh: "新名", nickname: "昵称" }),
      memberRow({ account: "c00000003", employeeNumber: "00000003", nameZh: "新增" }),
    ]);
    const merged = await asAdmin(() => importSystemAllowlist(mergedBytes, false, first.revision));
    expect(merged.revision).toBe(first.revision + 1);
    expect(merged.members.map((m) => [m.employeeNumber, m.nameZh, m.nickname])).toEqual([
      ["00000001", "新名", "昵称"],
      ["00000002", "保留", ""],
      ["00000003", "新增", ""],
    ]);
  });

  it("合并导入若同一账号对应多个工号则整次拒绝且快照不变", async () => {
    const base = await replaceWith([memberRow({ employeeNumber: "00000001" })]);
    const fired = vi.fn();
    const off = onSystemAllowlistChanged(fired);
    try {
      const conflictBytes = await allowlistBytes([
        memberRow({ account: "a00000001", employeeNumber: "00000009" }),
      ]);
      await expectBusinessReject(
        asAdmin(() => importSystemAllowlist(conflictBytes, false, base.revision)),
        "同一账号对应多个工号，请修正表格后重试。",
      );
      expect(fired).not.toHaveBeenCalled();
      expect(asAdmin(() => readSystemAllowlist())).toEqual(base);
    } finally {
      off.dispose();
    }
  });

  it("修订过期时在解析文件前拒绝，损坏文件也不能绕过修订检查", async () => {
    const current = asAdmin(() => readSystemAllowlist().revision);
    await expectBusinessReject(
      asAdmin(() => importSystemAllowlist(new Uint8Array([1, 2, 3]), true, current + 5)),
      "名单已更新，请重新读取后再导入。",
    );
    const validBytes = await allowlistBytes([memberRow()]);
    await expectBusinessReject(
      asAdmin(() => importSystemAllowlist(validBytes, true, current - 1)),
      "名单已更新，请重新读取后再导入。",
    );
  });

  it("只有管理员可以读取、导入、解析与导出白名单", async () => {
    await replaceWith([memberRow()]);
    const member = memberRow()[0] as string;
    asMember(member, () => {
      expectBusinessThrow(() => readSystemAllowlist(), "只有管理员可以管理系统白名单。");
    });
    await expectBusinessReject(
      asMember(member, () => readAllowlistWorkbook(new Uint8Array([1]))),
      "只有管理员可以管理系统白名单。",
    );
    const importBytes = await allowlistBytes([memberRow()]);
    await expectBusinessReject(
      asMember(member, () => importSystemAllowlist(importBytes, true, 999)),
      "只有管理员可以管理系统白名单。",
    );
    await expectBusinessReject(
      asMember(member, () => exportSystemAllowlist()),
      "只有管理员可以管理系统白名单。",
    );
    // 无连接身份同样被拒，而不是按空工号放行。
    expectBusinessThrow(() => readSystemAllowlist(), "只有管理员可以管理系统白名单。");
    // 追加管理员同样有权管理，但不出现在名单成员中。
    configureAIReqAdministrators(["g76543210"]);
    asMember("g76543210", () => {
      expect(readSystemAllowlist().members).toHaveLength(1);
    });
  });

  it("解析预览不修改当前快照与修订", async () => {
    const before = await replaceWith([memberRow({ employeeNumber: "00000001" })]);
    const parsed = await parseAsAdmin(
      await allowlistBytes([memberRow({ employeeNumber: "00000002", nameZh: "预览" })]),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.where).toBe("第 1 个工作表第 2 行");
    expect(parsed[0]?.member.employeeNumber).toBe("00000002");
    expect(asAdmin(() => readSystemAllowlist())).toEqual(before);
  });

  it("同一时刻只允许解析一份名单，并发第二份被明确拒绝", async () => {
    const bytes = await allowlistBytes([memberRow()]);
    const first = asAdmin(() => readAllowlistWorkbook(bytes));
    const second = asAdmin(() => readAllowlistWorkbook(bytes));
    await expectBusinessReject(second, "正在处理另一次名单导入，请稍后重试。");
    await expect(first).resolves.toHaveLength(1);
    // 结束后可再次解析。
    await expect(parseAsAdmin(bytes)).resolves.toHaveLength(1);
  });

  it("导出名单可被重新解析并得到相同成员", async () => {
    const saved = await replaceWith([
      memberRow({ employeeNumber: "00000001", nameZh: "甲", department: "研发部" }),
      memberRow({
        account: "awx7654321",
        employeeNumber: "wx7654321",
        nameZh: "乙",
        department: "测试部",
      }),
    ]);
    const exported = await asAdmin(() => exportSystemAllowlist());
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(exported).buffer);
    const sheet = workbook.getWorksheet("系统白名单");
    expect(sheet).toBeDefined();
    expect(sheet!.getRow(1).values).toEqual([
      undefined,
      "账号",
      "工号",
      "中文名",
      "英文名",
      "昵称",
      "部门",
    ]);
    expect(sheet!.getRow(2).values).toEqual([
      undefined,
      "a00000001",
      "00000001",
      "甲",
      "San Zhang",
      "",
      "研发部",
    ]);
    expect(sheet!.views?.[0]?.state).toBe("frozen");

    const reimported = await parseAsAdmin(exported);
    expect(reimported.map(({ member }) => member)).toEqual(saved.members);
  });
});

describe("名单表格格式校验", () => {
  it("非 xlsx 字节与空字节都被拒绝", async () => {
    await expectBusinessReject(
      parseAsAdmin(new Uint8Array([1, 2, 3, 4])),
      "无法读取此 XLSX，请用 Excel 另存为 .xlsx 后重试。",
    );
    await expectBusinessReject(
      parseAsAdmin(new Uint8Array([])),
      "无法读取此 XLSX，请用 Excel 另存为 .xlsx 后重试。",
    );
  });

  it("找不到完整表头时拒绝：无表头工作表被跳过", async () => {
    const bytes = await workbookBytes([
      { name: "杂项", headers: ["名称", "说明"], rows: [["x", "y"]] },
    ]);
    await expectBusinessReject(
      parseAsAdmin(bytes),
      "找不到完整表头：账号、工号、中文名、英文名、昵称、部门。",
    );
  });

  it("缺少必需列时在错误中列明对应列与工作表名", async () => {
    const bytes = await workbookBytes([
      {
        name: "角色名单",
        headers: ["账号", "工号", "中文名", "英文名", "部门"],
        rows: [["a00000001", "00000001", "", "", "测试部"]],
      },
    ]);
    await expectBusinessReject(parseAsAdmin(bytes), "工作表「角色名单」缺少必需列：昵称。");
  });

  it("同一工作表出现重复必需列时拒绝", async () => {
    const bytes = await workbookBytes([
      {
        name: "角色名单",
        headers: ["账号", "账号", "工号", "中文名", "英文名", "昵称", "部门"],
        rows: [],
      },
    ]);
    await expectBusinessReject(parseAsAdmin(bytes), "第 1 个工作表包含重复的必需列。");
  });

  it("只有表头没有成员时拒绝导入空名单", async () => {
    await expectBusinessReject(parseAsAdmin(await allowlistBytes([])), "表格没有可导入的成员。");
    // 全部行都因部门为空被跳过时同样为空。
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes([memberRow({ department: "" })])),
      "表格没有可导入的成员。",
    );
  });

  it("部门为空的行不参与格式与查重校验", async () => {
    const parsed = await parseAsAdmin(
      await allowlistBytes([
        memberRow({ account: "bad", employeeNumber: "also-bad", department: "" }),
        memberRow({ employeeNumber: "00000001" }),
        // 与上一行同工号但部门为空：跳过，不触发重复。
        memberRow({ account: "b00000001", employeeNumber: "00000001", department: " " }),
      ]),
    );
    expect(parsed.map(({ member }) => member.employeeNumber)).toEqual(["00000001"]);
  });

  it.each([
    ["ab1234567", "格式不正确，须为 1 个英文字母加完整工号，或 9 位纯数字。"],
    ["a1234567", "格式不正确，须为 1 个英文字母加完整工号，或 9 位纯数字。"],
    ["12345678", "格式不正确，须为 1 个英文字母加完整工号，或 9 位纯数字。"],
    ["", "格式不正确，须为 1 个英文字母加完整工号，或 9 位纯数字。"],
  ])("账号 %j 不合法时指出账号格式", async (account, tail) => {
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes([memberRow({ account })])),
      `第 1 个工作表第 2 行账号${tail}`,
    );
  });

  it.each(["1234567", "123456789", "wx123456", "wx12345678", "ab1234567", ""])(
    "文本工号 %j 不合法时指出工号格式",
    async (employeeNumber) => {
      await expectBusinessReject(
        parseAsAdmin(await allowlistBytes([memberRow({ employeeNumber })])),
        "第 1 个工作表第 2 行工号格式不正确，须为 8 位数字或 wx 加 7 位数字。",
      );
    },
  );

  it("数值工号补足前导零，九位纯数字工号仍被拒绝", async () => {
    const parsed = await parseAsAdmin(await allowlistBytes([memberRow({ employeeNumber: 42 })]));
    expect(parsed[0]?.member.employeeNumber).toBe("00000042");
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes([memberRow({ employeeNumber: 123456789 })])),
      "第 1 个工作表第 2 行工号格式不正确，须为 8 位数字或 wx 加 7 位数字。",
    );
  });

  it("保留的内置管理员账号与工号不能进入名单", async () => {
    await expectBusinessReject(
      parseAsAdmin(
        await allowlistBytes([
          memberRow({ account: AIREQ_ROLE_ADMINISTRATOR, employeeNumber: "10000000" }),
        ]),
      ),
      "第 1 个工作表第 2 行使用了内置管理员保留的账号或工号。",
    );
    await expectBusinessReject(
      parseAsAdmin(
        await allowlistBytes([memberRow({ account: "a00000000", employeeNumber: "00000000" })]),
      ),
      "第 1 个工作表第 2 行使用了内置管理员保留的账号或工号。",
    );
  });

  it("重复工号与重复账号分别给出明确行号", async () => {
    await expectBusinessReject(
      parseAsAdmin(
        await allowlistBytes([
          memberRow({ employeeNumber: "00000001" }),
          memberRow({ account: "b00000001", employeeNumber: "00000001" }),
        ]),
      ),
      "第 1 个工作表第 3 行的工号在导入文件中重复。",
    );
    await expectBusinessReject(
      parseAsAdmin(
        await allowlistBytes([
          memberRow({ employeeNumber: "00000001" }),
          memberRow({ account: "a00000001", employeeNumber: "00000002" }),
        ]),
      ),
      "第 1 个工作表第 3 行的账号在导入文件中重复。",
    );
  });

  it("跨工作表重复同样被检出并标明工作表序号", async () => {
    const bytes = await workbookBytes([
      { name: "一表", rows: [memberRow({ employeeNumber: "00000001" })] },
      { name: "二表", rows: [memberRow({ account: "b00000001", employeeNumber: "00000001" })] },
    ]);
    await expectBusinessReject(parseAsAdmin(bytes), "第 2 个工作表第 2 行的工号在导入文件中重复。");
  });

  it("无表头工作表被忽略，第二个工作表照常导入", async () => {
    const bytes = await workbookBytes([
      { name: "说明", headers: ["说明"], rows: [["导入须知"]] },
      { name: "名单", rows: [memberRow({ employeeNumber: "00000007", nameZh: "第二表" })] },
    ]);
    const parsed = await parseAsAdmin(bytes);
    expect(parsed.map(({ member, where }) => [member.nameZh, where])).toEqual([
      ["第二表", "第 2 个工作表第 2 行"],
    ]);
  });

  it("字段超过 512 字符被拒绝，恰好 512 字符可接受", async () => {
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes([memberRow({ nameZh: "x".repeat(513) })])),
      "第 1 个工作表第 2 行有超过 512 字符的字段。",
    );
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes([memberRow({ nickname: "y".repeat(513) })])),
      "第 1 个工作表第 2 行有超过 512 字符的字段。",
    );
    const parsed = await parseAsAdmin(
      await allowlistBytes([memberRow({ nameZh: "x".repeat(512) })]),
    );
    expect(parsed[0]?.member.nameZh).toHaveLength(512);
  });

  it("公式等不支持的单元格类型被拒绝，包括部门列", async () => {
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes([memberRow({ nameEn: { formula: "1+1" } })])),
      "第 1 个工作表第 2 行有不支持的单元格，请使用文本或数字。",
    );
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes([memberRow({ department: { formula: "1+1" } })])),
      "第 1 个工作表第 2 行有不支持的单元格，请使用文本或数字。",
    );
  });

  it("富文本与纯数字账号单元格按文本归一化", async () => {
    const parsed = await parseAsAdmin(
      await allowlistBytes([
        memberRow({
          account: { richText: [{ text: " B" }, { text: "22222222 " }] },
          employeeNumber: { richText: [{ text: "2222" }, { text: "2222" }] },
          nameZh: { richText: [{ text: "富" }, { text: "文本" }] },
        }),
        memberRow({ account: 123456789, employeeNumber: "87654321" }),
      ]),
    );
    expect(
      parsed.map(({ member }) => [member.account, member.employeeNumber, member.nameZh]),
    ).toEqual([
      ["b22222222", "22222222", "富文本"],
      ["123456789", "87654321", "张三"],
    ]);
  });

  it("成员数量上限为 5000，超出时整批拒绝", async () => {
    const rows = Array.from({ length: 5001 }, (_, i) => {
      const num = String(i).padStart(8, "0");
      // 第一条 00000000 为保留工号，改用从 1 起的编号并保持唯一。
      const n = String(i + 1).padStart(8, "0");
      void num;
      return memberRow({ account: `a${n}`, employeeNumber: n });
    });
    await expectBusinessReject(
      parseAsAdmin(await allowlistBytes(rows)),
      "系统白名单最多支持 5000 人。",
    );
  }, 60_000);

  it("合并导入后总数超过 5000 时整次拒绝并保留原快照", async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => {
      const n = String(i + 1).padStart(8, "0");
      return memberRow({ account: `a${n}`, employeeNumber: n });
    });
    const base = await replaceWith(rows);
    const extra = await allowlistBytes([
      memberRow({ account: "a00005001", employeeNumber: "00005001" }),
    ]);
    await expectBusinessReject(
      asAdmin(() => importSystemAllowlist(extra, false, base.revision)),
      "系统白名单最多支持 5000 人。",
    );
    expect(asAdmin(() => readSystemAllowlist())).toEqual(base);
  }, 60_000);

  it("压缩包文件项超过 128 个时按解压上限拒绝", async () => {
    const zip = new JSZip();
    for (let i = 0; i < 129; i++) zip.file(`f${i}.txt`, "x");
    const bytes = new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
    await expectBusinessReject(parseAsAdmin(bytes), "XLSX 的解压大小或文件项数量超过限制。");
  });

  it("单个文件项解压超过 48MiB 时按解压上限拒绝", async () => {
    const zip = new JSZip();
    zip.file("big.bin", new Uint8Array(48 * 1024 * 1024 + 1));
    const bytes = new Uint8Array(
      await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
    );
    await expectBusinessReject(parseAsAdmin(bytes), "XLSX 的解压大小或文件项数量超过限制。");
  }, 60_000);
});

describe("目录查询与人员投影", () => {
  async function seedDirectory() {
    await replaceWith([
      memberRow({
        account: "a00000001",
        employeeNumber: "00000001",
        nameZh: "张三",
        nameEn: "San Zhang",
        nickname: "三哥",
        department: "研发部",
      }),
      memberRow({
        account: "b00000002",
        employeeNumber: "00000002",
        nameZh: "",
        nameEn: "Alice",
        nickname: "",
        department: "测试部",
      }),
      memberRow({
        account: "c00000003",
        employeeNumber: "00000003",
        nameZh: "",
        nameEn: "",
        nickname: "Bob",
        department: "运营部",
      }),
      memberRow({
        account: "d00000004",
        employeeNumber: "00000004",
        nameZh: "",
        nameEn: "",
        nickname: "",
        department: "行政部",
      }),
    ]);
  }

  it("准入只认名单内账号、追加管理员与内置管理员，大小写敏感", async () => {
    await seedDirectory();
    configureAIReqAdministrators(["g76543210"]);
    for (const allowed of ["a00000001", "g76543210", AIREQ_ROLE_ADMINISTRATOR]) {
      expect(isAIReqEmployeeAllowed(allowed)).toBe(true);
      expect(() => assertAIReqEmployeeAllowed(allowed)).not.toThrow();
    }
    for (const denied of ["a00000009", "A00000001", ""]) {
      expect(isAIReqEmployeeAllowed(denied)).toBe(false);
      expectBusinessThrow(() => assertAIReqEmployeeAllowed(denied), "当前账号未加入系统白名单。");
    }
  });

  it("按账号与工号互查，仅内置管理员有保留工号 00000000", async () => {
    await seedDirectory();
    expect(readDirectoryEmployeeNumber("a00000001")).toBe("00000001");
    expect(readDirectoryEmployeeNumber(AIREQ_ROLE_ADMINISTRATOR)).toBe("00000000");
    expect(readDirectoryEmployeeNumber("a00000009")).toBeUndefined();
    expect(readDirectoryAccount("00000002")).toBe("b00000002");
    expect(readDirectoryAccount("00000000")).toBeUndefined();
    expect(readDirectoryAccount("99999999")).toBeUndefined();
  });

  it("assertDirectoryAccount 返回工号，名单外人员与非字符串被拒绝", async () => {
    await seedDirectory();
    expect(assertDirectoryAccount("c00000003")).toBe("00000003");
    for (const value of ["a00000009", "", 42, null, undefined, {}]) {
      expectBusinessThrow(
        () => assertDirectoryAccount(value),
        "该人员已不在系统白名单内，请重新选择。",
      );
    }
  });

  it("中文名投影依次回退到英文名与昵称，内置管理员使用固定名称", async () => {
    await seedDirectory();
    expect(readEmployeeName("a00000001")).toEqual({ zh: "张三", en: "San Zhang" });
    expect(readEmployeeName("b00000002")).toEqual({ zh: "Alice", en: "Alice" });
    expect(readEmployeeName("c00000003")).toEqual({ zh: "Bob", en: "Bob" });
    expect(readEmployeeName("d00000004")).toBeUndefined();
    expect(readEmployeeName("a00000009")).toBeUndefined();
    expect(readEmployeeName(AIREQ_ROLE_ADMINISTRATOR)).toEqual({
      zh: "管理员",
      en: "Administrator",
    });
    // 追加管理员若不在名单中没有姓名投影；进入名单后使用名单姓名。
    configureAIReqAdministrators(["g76543210"]);
    expect(readEmployeeName("g76543210")).toBeUndefined();
    await replaceWith([
      memberRow({ account: "g76543210", employeeNumber: "76543210", nameZh: "值班管理员" }),
    ]);
    expect(readEmployeeName("g76543210")).toEqual({ zh: "值班管理员", en: "San Zhang" });
  });

  it("readOperationEmployee 只补缺失的姓名与工号，不覆盖已提供值", async () => {
    await seedDirectory();
    expect(
      readOperationEmployee({
        employeeId: "a00000001",
        employeeName: undefined,
        employeeNumber: undefined,
      }),
    ).toEqual({
      employeeId: "a00000001",
      employeeName: { zh: "张三", en: "San Zhang" },
      employeeNumber: "00000001",
    });
    expect(
      readOperationEmployee({
        employeeId: "a00000001",
        employeeName: { zh: "手填", en: "Manual" },
        employeeNumber: "99999999",
      }),
    ).toEqual({
      employeeId: "a00000001",
      employeeName: { zh: "手填", en: "Manual" },
      employeeNumber: "99999999",
    });
    expect(
      readOperationEmployee({
        employeeId: AIREQ_ROLE_ADMINISTRATOR,
        employeeName: undefined,
        employeeNumber: undefined,
      }),
    ).toEqual({
      employeeId: AIREQ_ROLE_ADMINISTRATOR,
      employeeName: { zh: "管理员", en: "Administrator" },
      employeeNumber: "00000000",
    });
    const outsider = readOperationEmployee({
      employeeId: "a00000009",
      employeeName: undefined,
      employeeNumber: undefined,
    });
    expect(outsider.employeeName).toBeUndefined();
    expect(outsider.employeeNumber).toBeUndefined();
  });

  it("搜索按账号、工号与三类姓名匹配（不含部门），忽略大小写并裁剪查询", async () => {
    await seedDirectory();
    const accounts = (query: string) => searchDirectoryPeople(query).map((p) => p.account);
    expect(accounts("  A00000001 ")).toEqual(["a00000001"]);
    expect(accounts("00000002")).toEqual(["b00000002"]);
    expect(accounts("alice")).toEqual(["b00000002"]);
    expect(accounts("三哥")).toEqual(["a00000001"]);
    expect(accounts("张")).toEqual(["a00000001"]);
    expect(accounts("研发部")).toEqual([]);
    expect(accounts("不存在")).toEqual([]);
    expect(searchDirectoryPeople("alice")).toEqual([
      {
        account: "b00000002",
        employeeNumber: "00000002",
        nameZh: "",
        nameEn: "Alice",
        nickname: "",
      },
    ]);
  });

  it("搜索结果最多 30 条且保持名单排序", async () => {
    const rows = Array.from({ length: 35 }, (_, i) => {
      const n = String(10000000 + i);
      return memberRow({ account: `a${n}`, employeeNumber: n, nameZh: `成员${i}` });
    });
    await replaceWith(rows);
    const result = searchDirectoryPeople("成员");
    expect(result).toHaveLength(30);
    expect(result[0]?.employeeNumber).toBe("10000000");
    expect(result.at(-1)?.employeeNumber).toBe("10000029");
    expect(searchDirectoryPeople("")).toHaveLength(30);
  });
});
