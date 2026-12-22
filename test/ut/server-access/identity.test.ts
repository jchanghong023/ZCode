import { describe, expect, it } from "bun:test";
import {
  currentIdentity,
  getEmployeeId,
  isEmployeeId,
  validateAIReqIdentity,
  withAIReqIdentity,
} from "../../../packages/server/src/aireq/identity.js";
import { expectBusinessThrow } from "./helpers.js";

const valid = { employeeId: "a12345678", clientId: "client-1" };

describe("工号与连接身份校验", () => {
  it.each(["a12345678", "g00000000", "awx1234567", "123456789", "000000001"])(
    "接受合法账号 %s",
    (value) => {
      expect(isEmployeeId(value)).toBe(true);
    },
  );

  it.each([
    "",
    "A12345678",
    "a1234567",
    "a123456789",
    "12345678",
    "1234567890",
    "wx1234567",
    "awx123456",
    "awx12345678",
    " a12345678",
    "a12345678 ",
    "a1234 678",
    "aa12345678",
  ])("拒绝不合法账号 %j", (value) => {
    expect(isEmployeeId(value)).toBe(false);
  });

  it.each([[undefined], [null], [123456789], [true], [{}], [[]]] as const)("拒绝非字符串账号 %j", (value) => {
    expect(isEmployeeId(value)).toBe(false);
  });

  it("合法身份被复制为仅含工号与连接编号的新对象", () => {
    const result = validateAIReqIdentity(valid);
    expect(result).toEqual(valid);
    expect(result).not.toBe(valid);
    expect(Object.keys(result).sort()).toEqual(["clientId", "employeeId"]);
  });

  it.each([
    [{ employeeId: "bad", clientId: "c" }, "请输入有效工号。"],
    [{ employeeId: "A12345678", clientId: "c" }, "请输入有效工号。"],
    [{ employeeId: "", clientId: "c" }, "请输入有效工号。"],
    [{ employeeId: "a12345678", clientId: "" }, "连接身份无效，请重新进入工作区。"],
    [{ employeeId: "a12345678", clientId: "   " }, "连接身份无效，请重新进入工作区。"],
    [{ employeeId: "a12345678", clientId: "x".repeat(201) }, "连接身份无效，请重新进入工作区。"],
    [{ employeeId: "a12345678", clientId: 42 }, "连接身份无效，请重新进入工作区。"],
    [
      { employeeId: "a12345678", clientId: "c", roleAdministrator: true },
      "连接参数无效，请刷新页面后重试。",
    ],
    [
      { employeeId: "a12345678", clientId: "c", client_id: "c" },
      "连接参数无效，请刷新页面后重试。",
    ],
  ] as const)("拒绝非法身份并给出业务错误", (value, message) => {
    expectBusinessThrow(() => validateAIReqIdentity(value as typeof valid), message);
  });

  it("拒绝缺失身份与缺失字段", () => {
    expectBusinessThrow(
      () => validateAIReqIdentity(undefined as unknown as typeof valid),
      "请输入有效工号。",
    );
    expectBusinessThrow(
      () => validateAIReqIdentity(null as unknown as typeof valid),
      "请输入有效工号。",
    );
    expectBusinessThrow(
      () =>
        validateAIReqIdentity({
          employeeId: "a12345678",
        } as unknown as typeof valid),
      "连接身份无效，请重新进入工作区。",
    );
  });

  it("连接编号恰好 200 字符可接受，工号不做裁剪", () => {
    expect(
      validateAIReqIdentity({ employeeId: "a12345678", clientId: "x".repeat(200) }).clientId,
    ).toHaveLength(200);
    expectBusinessThrow(
      () => validateAIReqIdentity({ employeeId: " a12345678", clientId: "c" }),
      "请输入有效工号。",
    );
  });

  it("无上下文时当前工号为空、当前身份未定义", () => {
    expect(getEmployeeId()).toBe("");
    expect(currentIdentity()).toBeUndefined();
  });

  it("上下文内读取当前身份，嵌套覆盖后恢复外层", () => {
    withAIReqIdentity(valid, () => {
      expect(getEmployeeId()).toBe("a12345678");
      expect(currentIdentity()).toEqual(valid);
      withAIReqIdentity({ employeeId: "b87654321", clientId: "inner" }, () => {
        expect(getEmployeeId()).toBe("b87654321");
        expect(currentIdentity()?.clientId).toBe("inner");
      });
      expect(getEmployeeId()).toBe("a12345678");
    });
    expect(getEmployeeId()).toBe("");
  });

  it("内层异常被捕获后外层上下文仍在向外层传播", () => {
    withAIReqIdentity(valid, () => {
      expect(() =>
        withAIReqIdentity({ employeeId: "b87654321", clientId: "inner" }, () => {
          throw new Error("inner boom");
        }),
      ).toThrow("inner boom");
      expect(getEmployeeId()).toBe("a12345678");
    });
    expect(() =>
      withAIReqIdentity(valid, () => {
        throw new Error("outer boom");
      }),
    ).toThrow("outer boom");
    expect(getEmployeeId()).toBe("");
    expect(currentIdentity()).toBeUndefined();
  });

  it("withAIReqIdentity 先校验再执行，非法身份不运行回调", () => {
    let ran = false;
    expectBusinessThrow(
      () =>
        withAIReqIdentity({ employeeId: "bad", clientId: "c" }, () => {
          ran = true;
        }),
      "请输入有效工号。",
    );
    expect(ran).toBe(false);
  });

  it("并发异步操作各自保留身份且互不串扰", async () => {
    const seen: string[] = [];
    const run = async (employeeId: string, gate: Promise<void>) => {
      return withAIReqIdentity({ employeeId, clientId: employeeId }, async () => {
        seen.push(`start:${getEmployeeId()}`);
        await gate;
        seen.push(`after:${getEmployeeId()}:${currentIdentity()?.clientId}`);
        return getEmployeeId();
      });
    };
    const { promise: firstGate, resolve: releaseFirst } = Promise.withResolvers<void>();
    const first = run("a11111111", firstGate);
    const second = run("b22222222", Promise.resolve());
    await expect(second).resolves.toBe("b22222222");
    expect(getEmployeeId()).toBe("");
    releaseFirst();
    await expect(first).resolves.toBe("a11111111");
    expect(seen).toEqual([
      "start:a11111111",
      "start:b22222222",
      "after:b22222222:b22222222",
      "after:a11111111:a11111111",
    ]);
  });
});
