import { beforeEach, describe, expect, it, vi } from "bun:test";
import {
  requirementReleaseScope,
  requirementScopeKey,
  restoreMainView,
  restoreNavigationOverlay,
  type AIReqProposalQuery,
} from "../../../packages/ui/src/aireq/navigationState.js";
describe("displayEmployeeNumber", () => {
  it("strips the account prefix from recognized account forms only", async () => {
    // Dynamic import is required here: resetModules must produce a fresh
    // singleton for the employee-id tests below; static import cannot.
    const { displayEmployeeNumber } = await import("../../../packages/ui/src/aireq/identity.js");
    // s + 8 digits -> drop the leading letter, keep full number
    expect(displayEmployeeNumber("s12345678")).toBe("12345678");
    expect(displayEmployeeNumber("S12345678")).toBe("12345678");
    // letter + wx + 7 digits
    expect(displayEmployeeNumber("awx1234567")).toBe("wx1234567");
    // 9-digit account -> drop first digit
    expect(displayEmployeeNumber("123456789")).toBe("23456789");
    // plain employee number is not an account: unchanged
    expect(displayEmployeeNumber("12345678")).toBe("12345678");
    // names / non-accounts unchanged, including trailing space (no trim)
    expect(displayEmployeeNumber("张三")).toBe("张三");
    expect(displayEmployeeNumber("s123")).toBe("s123");
    expect(displayEmployeeNumber("s12345678 ")).toBe("s12345678 ");
    expect(displayEmployeeNumber("")).toBe("");
    expect(displayEmployeeNumber("wx1234567")).toBe("wx1234567");
  });
});

describe("employee id singleton", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("throws before initialization and after invalid assignment keeps prior value unset", async () => {
    const identity = await import("../../../packages/ui/src/aireq/identity.js");
    expect(() => identity.getEmployeeId()).toThrow("尚未初始化AIReq工号");
    expect(() => identity.setEmployeeId("not-an-account")).toThrow("工号格式不正确");
    expect(() => identity.getEmployeeId()).toThrow("尚未初始化AIReq工号");
    expect(() => identity.setEmployeeId("1234567")).toThrow("工号格式不正确");
    expect(() => identity.setEmployeeId("s123456789")).toThrow("工号格式不正确");
  });

  it("accepts letter and 9-digit accounts, upper-case letter, and allows overwrite", async () => {
    const identity = await import("../../../packages/ui/src/aireq/identity.js");
    identity.setEmployeeId("s12345678");
    expect(identity.getEmployeeId()).toBe("s12345678");
    identity.setEmployeeId("123456789");
    expect(identity.getEmployeeId()).toBe("123456789");
    identity.setEmployeeId("awx1234567");
    expect(identity.getEmployeeId()).toBe("awx1234567");
  });
});

describe("requirementReleaseScope", () => {
  const q = (filters: AIReqProposalQuery["filters"]): AIReqProposalQuery => ({
    query: "x",
    filters,
  });

  it("selected release always wins over list filters", () => {
    expect(requirementReleaseScope({ releaseId: "r1" }, q({ release: [""] }))).toBe("r1");
    expect(requirementReleaseScope({ releaseId: "r1" }, q({ release: ["r2"] }))).toBe("r1");
    expect(requirementReleaseScope({ releaseId: "r1" }, q({}))).toBe("r1");
  });

  it("only the lone unassigned filter counts as the empty release scope", () => {
    expect(requirementReleaseScope({}, q({ release: [""] }))).toBe("");
    expect(requirementReleaseScope({ projectId: "p" }, q({ release: [""] }))).toBe("");
    expect(requirementReleaseScope({}, q({ release: ["r1"] }))).toBeUndefined();
    expect(requirementReleaseScope({}, q({ release: ["", "r1"] }))).toBeUndefined();
    expect(requirementReleaseScope({}, q({ release: [] }))).toBeUndefined();
    expect(requirementReleaseScope({}, q({}))).toBeUndefined();
    expect(requirementReleaseScope({}, q({ process: ["开发"] }))).toBeUndefined();
  });

  it("selection with only projectId does not become a release scope", () => {
    expect(requirementReleaseScope({ projectId: "p", irId: "IR1" }, q({}))).toBeUndefined();
  });
});

describe("requirementScopeKey", () => {
  it("serializes project and release scope distinctly", () => {
    expect(requirementScopeKey("p", "r")).toBe('["p","r"]');
    expect(requirementScopeKey("p", "")).toBe('["p",""]');
    expect(requirementScopeKey("p", undefined)).toBe('["p",null]');
    expect(requirementScopeKey(undefined, undefined)).toBe("[null,null]");
    expect(requirementScopeKey(undefined, "")).toBe('[null,""]');
    expect(requirementScopeKey("p", undefined)).not.toBe(requirementScopeKey("p", ""));
  });
});

describe("restoreMainView / overlay edge cases", () => {
  it.each([
    "chat",
    "freeDiscussion",
    "projectProgress",
    "proposals",
    "roles",
    "allowlist",
  ] as const)("accepts %s", (view) => {
    expect(restoreMainView(view)).toBe(view);
  });

  it("falls back for non-string and near-miss values", () => {
    for (const bad of [undefined, null, 0, "Proposals", " proposals", "chat ", {}, []]) {
      expect(restoreMainView(bad)).toBe("projectProgress");
    }
  });

  it("overlay only accepts the settings kind object and strips extras", () => {
    expect(restoreNavigationOverlay({ kind: "settings", extra: 1 })).toEqual({
      kind: "settings",
    });
    expect(restoreNavigationOverlay(null)).toBeNull();
    expect(restoreNavigationOverlay(undefined)).toBeNull();
    expect(restoreNavigationOverlay("settings")).toBeNull();
    expect(restoreNavigationOverlay({})).toBeNull();
    expect(restoreNavigationOverlay({ kind: 42 })).toBeNull();
    expect(restoreNavigationOverlay([])).toBeNull();
  });
});
