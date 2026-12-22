import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  countPublicMethods,
  discoverFiles,
  findMissingPolicyPaths,
  inTemp,
  isException,
  layerForFile,
  loadPolicy,
  makeModule,
  makePolicy,
  manifestRequires,
  moduleForFile,
  posix,
  publicEntrypointMatches,
  put,
  type ArchModule,
} from "./harness.js";

const SEP = path.sep;

describe("posix", () => {
  test("converts platform separators and leaves forward slashes alone", () => {
    expect(posix(`a${SEP}b${SEP}c.ts`)).toBe("a/b/c.ts");
    expect(posix("a/b/c.ts")).toBe("a/b/c.ts");
    expect(posix("")).toBe("");
    expect(posix("plain")).toBe("plain");
  });
});

describe("loadPolicy", () => {
  test("applies documented defaults to a minimal policy", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: alpha\n    roots: [src]\n",
      );
      const policy = await loadPolicy(cwd);
      expect(policy.version).toBe(1);
      expect(policy.modules).toHaveLength(1);
      const mod = policy.modules[0]!;
      expect(mod.id).toBe("alpha");
      expect(mod.roots).toEqual([path.join(cwd, "src")]);
      expect(mod.managed).toBe(false);
      expect(mod.requires).toEqual([]);
      expect(mod.publicEntrypoints).toEqual([]);
      expect(mod.layers).toEqual({});
      expect(mod.layerOrder).toEqual([]);
      expect(mod.owner).toBeNull();
      expect(policy.global).toEqual({
        maxFileLines: 800,
        maxContractLines: 300,
        forbidCycles: true,
        forbidDeepImports: true,
        managedOnly: true,
        maxPublicMethods: 12,
        browserScopes: [],
        browserPackages: [],
        nodeEntrypoints: [],
        nodeScopes: [],
        nativePackages: [],
      });
      expect(policy.exceptions).toEqual([]);
    });
  });

  test("preserves explicit fields, dedupes requires, resolves nodeScopes against cwd", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        [
          "version: 1",
          "modules:",
          "  - id: alpha",
          "    roots: [src]",
          "    managed: true",
          "    requires: [beta, beta, gamma]",
          "    publicEntrypoints: [index.ts]",
          "    owner: team-a",
          "    layers: { domain: domain, ui: ui }",
          "  - id: beta",
          "    roots: [beta]",
          "  - id: gamma",
          "    roots: [gamma]",
          "global:",
          "  maxFileLines: 42",
          "  maxContractLines: 7",
          "  forbidCycles: false",
          "  forbidDeepImports: false",
          "  managedOnly: false",
          "  maxPublicMethods: 3",
          "  browserScopes: [web]",
          "  browserPackages: ['@scope/shared']",
          "  nodeEntrypoints: ['@scope/server']",
          "  nodeScopes: [server]",
          "  nativePackages: ['native-lib']",
          "exceptions:",
          "  - id: legacy",
          "    rule: max-file-lines",
          "    paths: ['src/old.ts']",
          "  - id: no-paths",
          "    rule: disable-count",
          "",
        ].join("\n"),
      );
      const policy = await loadPolicy(cwd);
      const alpha = policy.modules.find((m: ArchModule) => m.id === "alpha")!;
      expect(alpha.managed).toBe(true);
      expect(alpha.requires).toEqual(["beta", "gamma"]);
      expect(alpha.owner).toBe("team-a");
      expect(alpha.layers).toEqual({ domain: "domain", ui: "ui" });
      // No explicit layerOrder: falls back to the layer declaration order.
      expect(alpha.layerOrder).toEqual(["domain", "ui"]);
      expect(policy.global.maxFileLines).toBe(42);
      expect(policy.global.maxContractLines).toBe(7);
      expect(policy.global.forbidCycles).toBe(false);
      expect(policy.global.forbidDeepImports).toBe(false);
      expect(policy.global.managedOnly).toBe(false);
      expect(policy.global.maxPublicMethods).toBe(3);
      expect(policy.global.browserScopes).toEqual(["web"]);
      expect(policy.global.browserPackages).toEqual(["@scope/shared"]);
      expect(policy.global.nodeEntrypoints).toEqual(["@scope/server"]);
      expect(policy.global.nodeScopes).toEqual([path.join(cwd, "server")]);
      expect(policy.global.nativePackages).toEqual(["native-lib"]);
      expect(policy.exceptions[0]).toMatchObject({
        id: "legacy",
        rule: "max-file-lines",
        paths: ["src/old.ts"],
      });
      expect(policy.exceptions[1]!.paths).toEqual([]);
    });
  });

  test("explicit layerOrder wins over declaration order and absolute roots stay absolute", async () => {
    await inTemp(async (cwd) => {
      const absRoot = path.join(cwd, "abs-mod");
      await put(
        cwd,
        "architecture-policy.yaml",
        `version: 1\nmodules:\n  - id: alpha\n    roots: [${absRoot.replaceAll("\\", "/")}]\n    layers: { ui: ui, domain: domain }\n    layerOrder: [domain, ui]\n`,
      );
      const policy = await loadPolicy(cwd);
      expect(policy.modules[0]!.roots).toEqual([absRoot]);
      expect(policy.modules[0]!.layerOrder).toEqual(["domain", "ui"]);
    });
  });

  test("managed is true only for the literal boolean true", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: a\n    roots: [a]\n    managed: 'true'\n  - id: b\n    roots: [b]\n    managed: 1\n",
      );
      const policy = await loadPolicy(cwd);
      expect(policy.modules.map((m: ArchModule) => m.managed)).toEqual([false, false]);
    });
  });

  test.each([
    ["version: 2\nmodules: []\n", /version: 1/],
    ["modules: []\n", /version: 1/],
    ["version: 1\nmodules: nope\n", /version: 1/],
    ["version: 1\n", /version: 1/],
    ["\n", /version: 1/],
  ])("rejects a policy with the wrong shape: %s", async (content, pattern) => {
    await inTemp(async (cwd) => {
      await put(cwd, "architecture-policy.yaml", content);
      await expect(loadPolicy(cwd)).rejects.toThrow(pattern);
    });
  });

  test("rejects duplicate and empty module ids", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: alpha\n    roots: [a]\n  - id: alpha\n    roots: [b]\n",
      );
      await expect(loadPolicy(cwd)).rejects.toThrow(/模块 id 重复或为空: alpha/);
      await put(cwd, "architecture-policy.yaml", "version: 1\nmodules:\n  - roots: [a]\n");
      await expect(loadPolicy(cwd)).rejects.toThrow(/模块 id 重复或为空:/);
    });
  });

  test("rejects modules without roots", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "architecture-policy.yaml", "version: 1\nmodules:\n  - id: alpha\n");
      await expect(loadPolicy(cwd)).rejects.toThrow(/模块 alpha 必须声明 roots/);
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: alpha\n    roots: []\n",
      );
      await expect(loadPolicy(cwd)).rejects.toThrow(/模块 alpha 必须声明 roots/);
    });
  });

  test("rejects requires pointing at unknown modules", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: alpha\n    roots: [a]\n    requires: [ghost]\n",
      );
      await expect(loadPolicy(cwd)).rejects.toThrow(/模块 alpha 依赖未知模块 ghost/);
    });
  });

  test("missing policy file surfaces the underlying read error", async () => {
    await inTemp(async (cwd) => {
      await expect(loadPolicy(cwd)).rejects.toThrow(/architecture-policy\.yaml/);
    });
  });
});

describe("layerForFile", () => {
  test("longest matching layer directory wins over a shorter prefix layer", async () => {
    await inTemp(async (cwd) => {
      const mod = makeModule({
        id: "alpha",
        roots: [path.join(cwd, "src")],
        layers: { domain: "domain", inner: "domain/inner" },
      });
      expect(layerForFile(path.join(cwd, "src", "domain", "inner", "x.ts"), mod)).toBe("inner");
      expect(layerForFile(path.join(cwd, "src", "domain", "other.ts"), mod)).toBe("domain");
      expect(layerForFile(path.join(cwd, "src", "elsewhere.ts"), mod)).toBeNull();
    });
  });

  test("a file exactly at the layer directory counts as that layer", async () => {
    await inTemp(async (cwd) => {
      const mod = makeModule({
        id: "alpha",
        roots: [path.join(cwd, "src")],
        layers: { domain: "domain" },
      });
      expect(layerForFile(path.join(cwd, "src", "domain"), mod)).toBe("domain");
    });
  });

  test("sibling directories sharing a textual prefix do not match", async () => {
    await inTemp(async (cwd) => {
      const mod = makeModule({
        id: "alpha",
        roots: [path.join(cwd, "src")],
        layers: { domain: "domain" },
      });
      expect(layerForFile(path.join(cwd, "src", "domain2", "x.ts"), mod)).toBeNull();
      expect(layerForFile(path.join(cwd, "outside", "domain", "x.ts"), mod)).toBeNull();
    });
  });

  test("layers resolve under every root of the module", async () => {
    await inTemp(async (cwd) => {
      const mod = makeModule({
        id: "alpha",
        roots: [path.join(cwd, "one"), path.join(cwd, "two")],
        layers: { ui: "ui" },
      });
      expect(layerForFile(path.join(cwd, "two", "ui", "x.tsx"), mod)).toBe("ui");
      expect(layerForFile(path.join(cwd, "one", "core.ts"), mod)).toBeNull();
    });
  });
});

describe("moduleForFile", () => {
  test("the module with the longest matching root wins", async () => {
    await inTemp(async (cwd) => {
      const outer = makeModule({
        id: "outer",
        roots: [path.join(cwd, "src"), path.join(cwd, "an-unrelated-and-longer-elsewhere")],
      });
      const inner = makeModule({ id: "inner", roots: [path.join(cwd, "src", "inner-mod")] });
      const policy = makePolicy([outer, inner]);
      expect(moduleForFile(path.join(cwd, "src", "inner-mod", "x.ts"), policy)?.id).toBe("inner");
      expect(moduleForFile(path.join(cwd, "src", "other.ts"), policy)?.id).toBe("outer");
    });
  });

  test("a file equal to the root belongs to that module; prefix siblings do not", async () => {
    await inTemp(async (cwd) => {
      const root = path.join(cwd, "src");
      const policy = makePolicy([makeModule({ id: "alpha", roots: [root] })]);
      expect(moduleForFile(root, policy)?.id).toBe("alpha");
      expect(moduleForFile(path.join(cwd, "src2", "x.ts"), policy)).toBeNull();
      expect(moduleForFile(path.join(cwd, "nowhere", "x.ts"), policy)).toBeNull();
    });
  });

  test("any of a module's roots can claim the file", async () => {
    await inTemp(async (cwd) => {
      const policy = makePolicy([
        makeModule({ id: "alpha", roots: [path.join(cwd, "one"), path.join(cwd, "two")] }),
      ]);
      expect(moduleForFile(path.join(cwd, "two", "x.ts"), policy)?.id).toBe("alpha");
    });
  });
});

describe("publicEntrypointMatches", () => {
  test("matches entries resolved from cwd or from any module root", async () => {
    await inTemp(async (cwd) => {
      const mod = makeModule({
        id: "alpha",
        roots: [path.join(cwd, "src"), path.join(cwd, "lib")],
        publicEntrypoints: ["index.ts", "entry/main.ts"],
      });
      expect(publicEntrypointMatches(path.join(cwd, "index.ts"), mod, cwd)).toBe(true);
      expect(publicEntrypointMatches(path.join(cwd, "src", "index.ts"), mod, cwd)).toBe(true);
      expect(publicEntrypointMatches(path.join(cwd, "lib", "entry", "main.ts"), mod, cwd)).toBe(
        true,
      );
      expect(publicEntrypointMatches(path.join(cwd, "src", "internal.ts"), mod, cwd)).toBe(false);
      expect(publicEntrypointMatches(path.join(cwd, "lib", "index.ts"), mod, cwd)).toBe(true);
    });
  });

  test("empty public entrypoints never match", () => {
    const mod = makeModule({ id: "alpha", roots: ["/r"], publicEntrypoints: [] });
    expect(publicEntrypointMatches("/r/index.ts", mod, "/r")).toBe(false);
  });
});

describe("manifestRequires", () => {
  test("reads quoted ids from the first requires array", () => {
    expect(manifestRequires(`export const m = { requires: ["beta", 'gamma'] };`)).toEqual([
      "beta",
      "gamma",
    ]);
    expect(manifestRequires('requires: [\n  "one",\n  \'two\',\n]\nrequires: ["ignored"]')).toEqual(
      ["one", "two"],
    );
  });

  test("empty array yields [], unquoted identifiers are ignored, absent yields null", () => {
    expect(manifestRequires("requires: []")).toEqual([]);
    expect(manifestRequires("requires: [alpha, beta]")).toEqual([]);
    expect(manifestRequires("export const x = 1;")).toBeNull();
    expect(manifestRequires('requiresList: ["nope"]')).toBeNull();
  });
});

describe("countPublicMethods", () => {
  test("counts interface methods, class methods and call signatures", () => {
    const source = `
      interface Api { get(): void; post(x: number): string; readonly name: string; }
      class Impl { a() {} b() {} count = 1; }
      interface Callable { (id: string): boolean; close(): void; }
    `;
    expect(countPublicMethods(source)).toBe(2 + 2 + 2);
  });

  test("constructors, accessors and properties are not counted", () => {
    const source = `
      class Thing {
        constructor() {}
        get value() { return 1; }
        set value(v: number) {}
        static create() {}
        run() {}
      }
    `;
    // Only the two method declarations count.
    expect(countPublicMethods(source)).toBe(2);
  });

  test("methods of nested classes and interfaces are counted recursively", () => {
    const source = `
      function factory() {
        class Inner { go() {} }
        return Inner;
      }
      namespace Ns { export interface Deep { deepMethod(): void; } }
    `;
    expect(countPublicMethods(source)).toBe(2);
  });

  test("type literals and object literals do not contribute", () => {
    expect(countPublicMethods("type T = { m(): void; n(): void };")).toBe(0);
    expect(countPublicMethods("const o = { m() { return 1; } };")).toBe(0);
    expect(countPublicMethods("")).toBe(0);
    expect(countPublicMethods("export const x = 1;")).toBe(0);
  });

  test("overloads and abstract methods each count", () => {
    const source = `
      abstract class Base { abstract save(): void; load(): void; }
      interface Over { find(a: string): void; find(a: number): void; }
    `;
    expect(countPublicMethods(source)).toBe(4);
  });
});

describe("findMissingPolicyPaths", () => {
  test("reports missing roots, entrypoints and exception paths with owners", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "src/index.ts", "export {};");
      await put(cwd, "src/module.ts", "export {};");
      const policy = makePolicy(
        [
          makeModule({
            id: "alpha",
            roots: [path.join(cwd, "src"), path.join(cwd, "gone")],
            publicEntrypoints: ["index.ts", "missing-entry.ts"],
          }),
        ],
        {},
        [
          { id: "ok", rule: "max-file-lines", paths: ["src"] },
          { id: "bad", rule: "disable-count", paths: ["src/nope.ts"] },
        ],
      );
      const missing = await findMissingPolicyPaths(policy, cwd);
      expect(missing).toEqual([
        { kind: "root", path: "gone", owner: "alpha" },
        { kind: "publicEntrypoint", path: "missing-entry.ts", owner: "alpha" },
        { kind: "exception", path: "src/nope.ts", owner: "bad" },
      ]);
    });
  });

  test("entrypoint found through a root and a root that is a file both pass", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "src/index.ts", "export {};");
      const fileRoot = await put(cwd, "single.ts", "export {};");
      const policy = makePolicy([
        makeModule({
          id: "alpha",
          roots: [path.join(cwd, "src"), fileRoot],
          publicEntrypoints: ["index.ts"],
        }),
      ]);
      await expect(findMissingPolicyPaths(policy, cwd)).resolves.toEqual([]);
    });
  });

  test("an entrypoint that exists only as a directory is still missing", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "src/index.ts", "export {};");
      await put(cwd, "src/dir-entry/keep.ts", "export {};");
      const policy = makePolicy([
        makeModule({
          id: "alpha",
          roots: [path.join(cwd, "src")],
          publicEntrypoints: ["dir-entry"],
        }),
      ]);
      await expect(findMissingPolicyPaths(policy, cwd)).resolves.toEqual([
        { kind: "publicEntrypoint", path: "dir-entry", owner: "alpha" },
      ]);
    });
  });

  test("glob exceptions must match a real file outside node_modules/dist", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "src/a.ts", "export {};");
      await put(cwd, "dist/b.ts", "export {};");
      await put(cwd, "node_modules/c.ts", "export {};");
      const policy = makePolicy([], {}, [
        { id: "glob-ok", rule: "r", paths: ["src/*.ts"] },
        { id: "glob-dist", rule: "r", paths: ["dist/*.ts"] },
        { id: "glob-nm", rule: "r", paths: ["node_modules/*.ts"] },
        { id: "glob-none", rule: "r", paths: ["zzz/**/*.ts"] },
      ]);
      const missing = await findMissingPolicyPaths(policy, cwd);
      expect(missing.map((m) => m.owner)).toEqual(["glob-dist", "glob-nm", "glob-none"]);
    });
  });
});

describe("discoverFiles", () => {
  test("collects every source extension plus CONTRACT.md, sorted and deduplicated", async () => {
    await inTemp(async (cwd) => {
      const exts = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".d.ts"];
      for (const ext of exts) await put(cwd, `src/file${ext}`, "export {};");
      await put(cwd, "src/nested/CONTRACT.md", "# contract");
      await put(cwd, "src/notes.md", "# notes");
      await put(cwd, "src/data.json", "{}");
      await put(cwd, "src/style.css", "a{}");
      const policy = makePolicy([
        makeModule({ id: "alpha", roots: [path.join(cwd, "src"), path.join(cwd, "src")] }),
      ]);
      const files = await discoverFiles(policy);
      const rel = files.map((f) => posix(path.relative(cwd, f)));
      expect(rel).toContain("src/nested/CONTRACT.md");
      for (const ext of exts) expect(rel).toContain(`src/file${ext}`);
      expect(rel).not.toContain("src/notes.md");
      expect(rel).not.toContain("src/data.json");
      expect(rel).not.toContain("src/style.css");
      // Duplicated root must not duplicate files, and output is sorted.
      expect(new Set(files).size).toBe(files.length);
      expect([...files]).toEqual([...files].sort());
    });
  });

  test("skips node_modules, dist, out, coverage and .git at any depth", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "src/keep.ts", "export {};");
      for (const dir of ["node_modules", "dist", "out", "coverage", ".git"]) {
        await put(cwd, `src/${dir}/hidden.ts`, "export {};");
      }
      await put(cwd, "src/deep/dist/hidden2.ts", "export {};");
      const policy = makePolicy([makeModule({ id: "alpha", roots: [path.join(cwd, "src")] })]);
      const files = await discoverFiles(policy);
      expect(files.map((f) => posix(path.relative(cwd, f)))).toEqual(["src/keep.ts"]);
    });
  });

  test("a nonexistent root yields no files instead of throwing", async () => {
    await inTemp(async (cwd) => {
      const policy = makePolicy([makeModule({ id: "alpha", roots: [path.join(cwd, "nope")] })]);
      await expect(discoverFiles(policy)).resolves.toEqual([]);
    });
  });
});

describe("isException", () => {
  test("matches exact paths and glob patterns for the named rule only", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "src/big.ts", "export {};");
      const policy = makePolicy([], {}, [
        { id: "e1", rule: "max-file-lines", paths: ["src/big.ts", "src/gen-*.ts"] },
        { id: "e2", rule: "disable-count", paths: ["src/big.ts"] },
      ]);
      const big = path.join(cwd, "src", "big.ts");
      expect(isException(policy, "max-file-lines", big, cwd)).toBe(true);
      expect(isException(policy, "disable-count", big, cwd)).toBe(true);
      expect(isException(policy, "other-rule", big, cwd)).toBe(false);
      expect(isException(policy, "max-file-lines", path.join(cwd, "src", "gen-42.ts"), cwd)).toBe(
        true,
      );
      expect(isException(policy, "max-file-lines", path.join(cwd, "src", "other.ts"), cwd)).toBe(
        false,
      );
      expect(isException(policy, "disable-count", path.join(cwd, "src", "gen-42.ts"), cwd)).toBe(
        false,
      );
    });
  });

  test("recursive glob patterns match nested files", async () => {
    await inTemp(async (cwd) => {
      const policy = makePolicy([], {}, [{ id: "e1", rule: "r", paths: ["src/**"] }]);
      expect(isException(policy, "r", path.join(cwd, "src", "a", "b", "c.ts"), cwd)).toBe(true);
      expect(isException(policy, "r", path.join(cwd, "lib", "c.ts"), cwd)).toBe(false);
    });
  });
});
