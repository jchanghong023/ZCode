import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { cycleViolations, makeModule, makePolicy, violation, type ArchModule } from "./harness.js";

const ROOT = path.join(tmpdir(), "arch-cycle-root");
const f = (...parts: string[]) => path.join(ROOT, ...parts);
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join("/");

function modulesByFile(
  entries: Array<[string, ArchModule | null]>,
): Map<string, ArchModule | null> {
  return new Map(entries);
}

describe("violation", () => {
  test("relativizes absolute files and details against cwd, posix-style", () => {
    const item = violation({
      rule: "deep-import",
      file: f("src", "a.ts"),
      detail: f("src", "b.ts"),
      message: "msg",
      module: makeModule({ id: "alpha" }),
      cwd: ROOT,
    });
    expect(item).toEqual({
      rule: "deep-import",
      file: "src/a.ts",
      module: "alpha",
      detail: "src/b.ts",
      message: "msg",
      global: false,
    });
  });

  test("relative files pass through posix-ified; non-string details are untouched", () => {
    const item = violation({
      rule: "r",
      file: path.join("src", "nested", "a.ts"),
      detail: 42,
      message: "m",
      cwd: ROOT,
    });
    expect(item.file).toBe("src/nested/a.ts");
    expect(item.detail).toBe(42);
    expect(item.module).toBeNull();
    expect(item.global).toBe(false);
  });

  test("absolute detail outside cwd is left alone; inside-cwd prefix detail relativizes", () => {
    const outside = path.join(path.sep, "elsewhere", "x.ts");
    expect(
      violation({ rule: "r", file: "a.ts", detail: outside, message: "m", cwd: ROOT }).detail,
    ).toBe(outside);
    const sibling = `${ROOT}-other${path.sep}x.ts`;
    expect(
      violation({ rule: "r", file: "a.ts", detail: sibling, message: "m", cwd: ROOT }).detail,
    ).toBe(`../${path.basename(ROOT)}-other/x.ts`);
  });

  test("module objects contribute their id; missing module becomes null; global flag preserved", () => {
    expect(
      violation({ rule: "r", file: "a.ts", message: "m", module: null, global: true }).module,
    ).toBeNull();
    expect(violation({ rule: "r", file: "a.ts", message: "m", global: true }).global).toBe(true);
  });
});

describe("cycleViolations", () => {
  const a = f("a.ts");
  const b = f("b.ts");
  const c = f("c.ts");
  const managed = makeModule({ id: "managed", managed: true });
  const unmanaged = makeModule({ id: "legacy", managed: false });

  test("a two-file cycle yields one global violation with sorted detail and stack message", () => {
    const edges = new Map([
      [a, [b]],
      [b, [a]],
    ]);
    const byFile = modulesByFile([
      [a, managed],
      [b, managed],
    ]);
    const result = cycleViolations(edges, makePolicy([]), byFile, ROOT);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ rule: "cycle", global: true, module: "managed" });
    expect(result[0]!.file).toBe("a.ts");
    expect(result[0]!.detail).toBe("a.ts -> b.ts");
    expect(result[0]!.message).toContain("a.ts -> b.ts -> a.ts");
  });

  test("self loops and back-edges to a non-root ancestor are cycles", () => {
    const self = cycleViolations(
      new Map([[a, [a]]]),
      makePolicy([]),
      modulesByFile([[a, managed]]),
      ROOT,
    );
    expect(self).toHaveLength(1);
    expect(self[0]!.detail).toBe("a.ts");
    expect(self[0]!.message).toContain("a.ts -> a.ts");

    const chain = f("chain.ts");
    const result = cycleViolations(
      new Map([
        [chain, [a]],
        [a, [b]],
        [b, [a]],
      ]),
      makePolicy([]),
      modulesByFile([
        [chain, managed],
        [a, managed],
        [b, managed],
      ]),
      ROOT,
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.file).toBe("a.ts");
    expect(result[0]!.detail).toBe("a.ts -> b.ts");
  });

  test("diamonds and plain chains are not cycles", () => {
    const d = f("d.ts");
    const edges = new Map([
      [a, [b, c]],
      [b, [d]],
      [c, [d]],
      [d, []],
    ]);
    const byFile = modulesByFile([
      [a, managed],
      [b, managed],
      [c, managed],
      [d, managed],
    ]);
    expect(cycleViolations(edges, makePolicy([]), byFile, ROOT)).toEqual([]);
  });

  test("the same cycle discovered through duplicate edges is reported once", () => {
    const edges = new Map([
      [a, [b, b]],
      [b, [a]],
    ]);
    const byFile = modulesByFile([
      [a, managed],
      [b, managed],
    ]);
    const result = cycleViolations(edges, makePolicy([]), byFile, ROOT);
    expect(result).toHaveLength(1);
  });

  test("disjoint cycles are each reported", () => {
    const x = f("x.ts");
    const y = f("y.ts");
    const edges = new Map([
      [a, [b]],
      [b, [a]],
      [x, [y]],
      [y, [x]],
    ]);
    const byFile = modulesByFile([
      [a, managed],
      [b, managed],
      [x, managed],
      [y, managed],
    ]);
    const result = cycleViolations(edges, makePolicy([]), byFile, ROOT);
    expect(result.map((v) => v.detail).sort()).toEqual(["a.ts -> b.ts", "x.ts -> y.ts"]);
  });

  test("managedOnly hides cycles passing through unmanaged files", () => {
    const edges = new Map([
      [a, [b]],
      [b, [a]],
    ]);
    const byFile = modulesByFile([
      [a, managed],
      [b, unmanaged],
    ]);
    expect(cycleViolations(edges, makePolicy([], { managedOnly: true }), byFile, ROOT)).toEqual([]);
    const reported = cycleViolations(edges, makePolicy([], { managedOnly: false }), byFile, ROOT);
    expect(reported).toHaveLength(1);
    expect(reported[0]!.module).toBe("managed");
  });

  test("edges to files without module attribution are skipped under managedOnly", () => {
    const edges = new Map([
      [a, [b]],
      [b, [a]],
    ]);
    const noModule = modulesByFile([
      [a, managed],
      [b, null],
    ]);
    expect(cycleViolations(edges, makePolicy([]), noModule, ROOT)).toEqual([]);
    const missing = new Map<string, ArchModule | null>([[a, managed]]);
    expect(cycleViolations(edges, makePolicy([]), missing, ROOT)).toEqual([]);
    // Targets absent from the edges map are visited tolerantly (no outgoing edges).
    const dangling = new Map([[a, [f("ghost.ts")]]]);
    expect(cycleViolations(dangling, makePolicy([]), modulesByFile([[a, managed]]), ROOT)).toEqual(
      [],
    );
  });

  test("an unmanaged start node can still close a cycle under managedOnly=false", () => {
    const byFile = modulesByFile([
      [a, unmanaged],
      [b, managed],
    ]);
    const edges = new Map([
      [a, [b]],
      [b, [a]],
    ]);
    const result = cycleViolations(edges, makePolicy([], { managedOnly: false }), byFile, ROOT);
    expect(result).toHaveLength(1);
    expect(result[0]!.file).toBe(rel(a));
    expect(result[0]!.module).toBe("legacy");
  });
});
