import { describe, expect, it, vi } from "vitest";
import { AIReqPresence, presenceIP } from "../../../packages/server/src/aireq/presence.js";
import type { AIReqPresenceSnapshot } from "@zcode/services/aireq";

describe("presenceIP", () => {
  it.each([
    ["undefined", undefined, null],
    ["empty", "", null],
    ["blank", "   ", null],
    ["non-ip host", "example.internal", null],
    ["ipv4", "192.0.2.7", "192.0.2.7"],
    ["ipv4 with surrounding space", " 10.0.0.9 ", "10.0.0.9"],
    ["bad ipv4 octet", "999.0.0.1", null],
    ["ipv4-mapped dotted", "::ffff:192.0.2.1", "192.0.2.1"],
    ["ipv4-mapped hex upper", "::FFFF:C000:0201", "192.0.2.1"],
    ["ipv4-mapped expanded", "0:0:0:0:0:ffff:c000:0201", "192.0.2.1"],
    ["ipv6 compressed upper", "2001:0DB8:0000:0000:0000:ff00:0042:8329", "2001:db8::ff00:42:8329"],
    ["ipv6 loopback", "::1", "::1"],
    ["ipv6 with space", " FE80::1 ", "fe80::1"],
    ["ipv6 with an interface scope", " FE80::1%eth0 ", "fe80::1%eth0"],
  ] as const)("normalizes %s", (_label, input, expected) => {
    expect(presenceIP(input)).toBe(expected);
  });

  it("treats IPv6 spellings and its IPv4-mapped form as one source", () => {
    const changed = vi.fn<(s: AIReqPresenceSnapshot) => void>();
    const presence = new AIReqPresence(changed, () => undefined);
    const a = presence.connect("a00000001", presenceIP("::ffff:192.0.2.1"));
    const b = presence.connect("a00000001", presenceIP("::FFFF:C000:0201"));
    expect(presence.read().rows).toEqual([{ employeeId: "a00000001", ip: "192.0.2.1" }]);
    expect(changed).toHaveBeenCalledTimes(1);
    a();
    expect(presence.read().rows).toHaveLength(1);
    b();
    expect(presence.read().rows).toEqual([]);
  });
});

describe("AIReqPresence", () => {
  it("counts connections per employee+ip row and publishes only on first/last", () => {
    const changed = vi.fn<(s: AIReqPresenceSnapshot) => void>();
    const presence = new AIReqPresence(changed, () => undefined);
    expect(presence.read()).toEqual({ revision: 0, rows: [] });

    const first = presence.connect("a00000001", "10.0.0.1", "10000001");
    const second = presence.connect("a00000001", "10.0.0.1", "99999999");
    // 第二次连接复用既有行，不发布、也不覆盖首次登记的工号编号。
    expect(changed).toHaveBeenCalledTimes(1);
    expect(presence.read()).toEqual({
      revision: 1,
      rows: [{ employeeId: "a00000001", employeeNumber: "10000001", ip: "10.0.0.1" }],
    });
    expect(changed.mock.lastCall?.[0]).toEqual(presence.read());

    first();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(presence.read().rows).toHaveLength(1);

    // 重复调用回收函数不得误减仍存活的第二个连接。
    first();
    second();
    second();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(presence.read()).toEqual({ revision: 2, rows: [] });
  });

  it("keeps same employee on different ips (and null ip) as separate sorted rows", () => {
    const presence = new AIReqPresence(vi.fn(), () => undefined);
    const dispose = [
      presence.connect("b00000002", "10.0.0.2"),
      presence.connect("a00000001", "10.0.0.9"),
      presence.connect("a00000001", null),
      presence.connect("a00000001", "10.0.0.1"),
    ];
    expect(presence.read().rows.map((r) => [r.employeeId, r.ip])).toEqual([
      ["a00000001", null],
      ["a00000001", "10.0.0.1"],
      ["a00000001", "10.0.0.9"],
      ["b00000002", "10.0.0.2"],
    ]);
    for (const fn of dispose) fn();
    expect(presence.read().rows).toEqual([]);
  });

  it("disposal of one row does not remove another employee or ip", () => {
    const presence = new AIReqPresence(vi.fn(), () => undefined);
    const drop = presence.connect("a00000001", "10.0.0.1");
    presence.connect("a00000002", "10.0.0.1");
    presence.connect("a00000001", "10.0.0.2");
    drop();
    expect(presence.read().rows.map((r) => [r.employeeId, r.ip])).toEqual([
      ["a00000001", "10.0.0.2"],
      ["a00000002", "10.0.0.1"],
    ]);
  });

  it("reads employee names live, omits unknown names, and refresh publishes only when rows exist", () => {
    const changed = vi.fn<(s: AIReqPresenceSnapshot) => void>();
    const names = new Map<string, string>();
    const presence = new AIReqPresence(changed, (id) => {
      const name = names.get(id);
      return name ? { zh: name, en: name } : undefined;
    });
    presence.refreshEmployeeNames();
    expect(changed).not.toHaveBeenCalled();

    names.set("a00000001", "开发甲");
    presence.connect("a00000001", "10.0.0.1");
    presence.connect("a00000002", "10.0.0.1");
    expect(presence.read().rows).toEqual([
      { employeeId: "a00000001", ip: "10.0.0.1", employeeName: { zh: "开发甲", en: "开发甲" } },
      { employeeId: "a00000002", ip: "10.0.0.1" },
    ]);

    names.set("a00000002", "测试乙");
    const before = changed.mock.calls.length;
    presence.refreshEmployeeNames();
    expect(changed).toHaveBeenCalledTimes(before + 1);
    expect(presence.read().revision).toBe(changed.mock.lastCall?.[0].revision);
    expect(changed.mock.lastCall?.[0].rows[1]).toMatchObject({
      employeeName: { zh: "测试乙", en: "测试乙" },
    });

    // 名字被移除后刷新应去掉该字段而不是保留旧值。
    names.delete("a00000001");
    presence.refreshEmployeeNames();
    expect(presence.read().rows[0]).not.toHaveProperty("employeeName");
  });

  it("reconnect after full disposal creates a fresh row and bumps revision once per transition", () => {
    const changed = vi.fn<(s: AIReqPresenceSnapshot) => void>();
    const presence = new AIReqPresence(changed, () => undefined);
    presence.connect("a00000001", null, "10000001")();
    presence.connect("a00000001", null, "10000099");
    expect(presence.read()).toEqual({
      revision: 3,
      rows: [{ employeeId: "a00000001", employeeNumber: "10000099", ip: null }],
    });
    expect(changed.mock.calls.map((c) => c[0].revision)).toEqual([1, 2, 3]);
  });
});
