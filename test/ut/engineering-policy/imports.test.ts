import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  importDeclarationsOf,
  importsOf,
  inTemp,
  loadWorkspace,
  makePackage,
  makeWorkspace,
  mappedImportTargets,
  put,
  resolveImport,
  resolveSpecifier,
  targetsOf,
  type Workspace,
  type WorkspacePackage,
} from "./harness.js";

const F = "src/index.ts";

function decls(source: string, file = F) {
  return importDeclarationsOf(file, source);
}

describe("importDeclarationsOf", () => {
  test("plain, default, namespace and side-effect imports are runtime deps", () => {
    expect(decls(`import "./side.js";`)).toEqual([{ specifier: "./side.js", typeOnly: false }]);
    expect(decls(`import def from "./a.js";`)).toEqual([{ specifier: "./a.js", typeOnly: false }]);
    expect(decls(`import * as ns from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: false },
    ]);
    expect(decls(`import def, { named } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: false },
    ]);
    expect(decls(`import { type A, b } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: false },
    ]);
  });

  test("type-only clause and all-type named imports are flagged typeOnly", () => {
    expect(decls(`import type { A } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: true },
    ]);
    expect(decls(`import type Def from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: true },
    ]);
    expect(decls(`import { type A, type B } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: true },
    ]);
    // A default binding defeats the all-type-members shortcut.
    expect(decls(`import def, { type A } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: false },
    ]);
  });

  test("re-exports follow the same typeOnly rules; local exports are ignored", () => {
    expect(decls(`export { a } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: false },
    ]);
    expect(decls(`export type { A } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: true },
    ]);
    expect(decls(`export { type A, type B } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: true },
    ]);
    expect(decls(`export { type A, b } from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: false },
    ]);
    expect(decls(`export * from "./a.js";`)).toEqual([{ specifier: "./a.js", typeOnly: false }]);
    expect(decls(`export type * from "./a.js";`)).toEqual([
      { specifier: "./a.js", typeOnly: true },
    ]);
    expect(decls(`const a = 1; export { a };`)).toEqual([]);
  });

  test("import-equals require and import-type nodes are declarations", () => {
    expect(decls(`import x = require("./x.js");`)).toEqual([
      { specifier: "./x.js", typeOnly: false },
    ]);
    expect(decls(`type T = import("./t.js").Thing;`)).toEqual([
      { specifier: "./t.js", typeOnly: true },
    ]);
    expect(decls(`interface I { field: import("./deep.js").Deep }`)).toEqual([
      { specifier: "./deep.js", typeOnly: true },
    ]);
  });

  test("literal dynamic import() and require() count; computed specifiers do not", () => {
    expect(decls(`async function f() { await import("./lazy.js"); }`)).toEqual([
      { specifier: "./lazy.js", typeOnly: false },
    ]);
    expect(decls(`const m = require("./cjs.js");`)).toEqual([
      { specifier: "./cjs.js", typeOnly: false },
    ]);
    expect(decls("async function f(name: string) { await import(name); }")).toEqual([]);
    expect(decls("function g(name: string) { return require(name); }")).toEqual([]);
    expect(decls("function h() { return myRequire('./nope.js'); }")).toEqual([]);
    expect(
      decls("const o = { require(s: string) { return s; } }; o.require('./member.js');"),
    ).toEqual([]);
  });

  test("document order is preserved across import forms", () => {
    const source = `
      import "./first.js";
      export { x } from "./second.js";
      const y = require("./third.js");
      type T = import("./fourth.js").T;
    `;
    expect(importsOf(F, source)).toEqual([
      "./first.js",
      "./second.js",
      "./third.js",
      "./fourth.js",
    ]);
    expect(decls(source).map((d) => d.typeOnly)).toEqual([false, false, false, true]);
  });

  test("import-looking text in strings and comments is not a declaration", () => {
    const source = `
      const s = "import fake from './fake.js'";
      // import commented from "./commented.js";
      /* require("./block.js") */
      export const real = 1;
    `;
    expect(decls(source)).toEqual([]);
  });

  test("tsx sources parse member expressions without choking", () => {
    const source = `import { Card } from "./card.js"; export const el = <Card/>;`;
    expect(decls(source, "src/view.tsx")).toEqual([{ specifier: "./card.js", typeOnly: false }]);
  });
});

describe("targetsOf", () => {
  test("strings, arrays and non-values", () => {
    expect(targetsOf("./a.ts")).toEqual(["./a.ts"]);
    expect(targetsOf(["./a.ts", "./b.ts"])).toEqual(["./a.ts", "./b.ts"]);
    expect(targetsOf(null)).toEqual([]);
    expect(targetsOf(undefined)).toEqual([]);
    expect(targetsOf(42)).toEqual([]);
    expect(targetsOf(true)).toEqual([]);
  });

  test("without conditions, known conditions win in fixed order, the rest follow", () => {
    expect(
      targetsOf({ types: "./t.d.ts", node: "./n.ts", browser: "./b.ts", import: "./i.ts" }),
    ).toEqual(["./i.ts", "./n.ts", "./t.d.ts", "./b.ts"]);
    expect(targetsOf({ require: "./r.ts", default: "./d.ts", import: "./i.ts" })).toEqual([
      "./i.ts",
      "./d.ts",
      "./r.ts",
    ]);
  });

  test("nested conditional objects and arrays flatten recursively", () => {
    expect(targetsOf({ import: ["./a.ts", { types: "./b.d.ts" }] })).toEqual([
      "./a.ts",
      "./b.d.ts",
    ]);
    expect(targetsOf([{ node: "./n.ts" }, "./plain.ts"])).toEqual(["./n.ts", "./plain.ts"]);
  });

  test("with conditions, the first matching entry in declaration order wins", () => {
    const value = { node: "./n.ts", browser: "./b.ts", default: "./d.ts" };
    expect(targetsOf(value, ["browser", "import", "default"])).toEqual(["./b.ts"]);
    // Declaration order, not condition order, decides between matches.
    expect(targetsOf({ default: "./d.ts", browser: "./b.ts" }, ["browser", "default"])).toEqual([
      "./d.ts",
    ]);
    expect(targetsOf({ node: "./n.ts" }, ["browser", "import", "default"])).toEqual([]);
    expect(
      targetsOf({ browser: { import: "./bi.ts", node: "./bn.ts" } }, ["browser", "import"]),
    ).toEqual(["./bi.ts"]);
  });
});

// A purely in-memory workspace: probe() only consults the known-files set,
// so resolution behaviour can be exercised branch by branch without disk I/O.
const ROOT = path.join(tmpdir(), "arch-fixture-root");
const file = (...parts: string[]) => path.join(ROOT, ...parts);

function pkg(overrides: Partial<WorkspacePackage> & { dir: string }): WorkspacePackage {
  return makePackage(overrides);
}

describe("resolveSpecifier relative paths", () => {
  const from = file("src", "index.ts");

  test("probes extensions in SOURCE_EXTENSIONS order and strips the given one", () => {
    const known = new Set([file("src", "foo.ts"), file("src", "foo.js"), file("src", "only.tsx")]);
    expect(resolveSpecifier(from, "./foo", known)).toBe(file("src", "foo.ts"));
    expect(resolveSpecifier(from, "./foo.js", known)).toBe(file("src", "foo.ts"));
    expect(resolveSpecifier(from, "./only", known)).toBe(file("src", "only.tsx"));
    expect(resolveSpecifier(from, "../src/foo.mjs", known)).toBe(file("src", "foo.ts"));
  });

  test("directory imports probe index files", () => {
    const known = new Set([file("src", "feature", "index.mts")]);
    expect(resolveSpecifier(from, "./feature", known)).toBe(file("src", "feature", "index.mts"));
  });

  test("dist segments remap to src so built entrypoints still form edges", () => {
    const known = new Set([file("pkg", "src", "entry.ts"), file("pkg", "src", "lib", "tool.ts")]);
    const entry = file("pkg", "src", "entry.ts");
    expect(resolveSpecifier(entry, "../dist/entry.js", known)).toBe(file("pkg", "src", "entry.ts"));
    const tool = file("pkg", "src", "lib", "tool.ts");
    expect(resolveSpecifier(tool, "../../dist/lib/tool", known)).toBe(
      file("pkg", "src", "lib", "tool.ts"),
    );
  });

  test("a lone .d.ts is not a probe candidate", () => {
    const known = new Set([file("src", "types.d.ts")]);
    expect(resolveSpecifier(from, "./types", known)).toBeNull();
    expect(resolveSpecifier(from, "./types.d.ts", known)).toBeNull();
  });

  test("missing relatives and .d.ts stripping to the base module", () => {
    expect(resolveSpecifier(from, "./missing", new Set([file("src", "foo.ts")]))).toBeNull();
    const known = new Set([file("src", "mod.ts")]);
    expect(resolveSpecifier(from, "./mod.d.ts", known)).toBe(file("src", "mod.ts"));
  });
});

describe("resolveSpecifier package imports (#) and paths", () => {
  test("# imports resolve through the nearest package imports map", () => {
    const dir = file("app");
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "app",
        dir,
        imports: { "#src/*": "./src/*", "#exact": "./src/exact.ts" },
      }),
    ]);
    const known = new Set([file("app", "src", "deep", "thing.ts"), file("app", "src", "exact.ts")]);
    const from = file("app", "main.ts");
    expect(resolveSpecifier(from, "#src/deep/thing", known, ws)).toBe(
      file("app", "src", "deep", "thing.ts"),
    );
    expect(resolveSpecifier(from, "#exact", known, ws)).toBe(file("app", "src", "exact.ts"));
    expect(resolveSpecifier(from, "#missing/x", known, ws)).toBeNull();
    expect(mappedImportTargets(from, "#src/deep/thing", ws)).toEqual(["./src/deep/thing"]);
    expect(mappedImportTargets(from, "bare", ws)).toEqual([]);
    expect(mappedImportTargets(from, "#nope", ws)).toEqual([]);
  });

  test("# import targets may chain into a workspace package specifier", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({ name: "app", dir: file("app"), imports: { "#shared": "@scope/shared" } }),
      pkg({ name: "@scope/shared", dir: file("shared"), exports: { ".": "./src/index.ts" } }),
    ]);
    const known = new Set([file("shared", "src", "index.ts")]);
    expect(resolveSpecifier(file("app", "main.ts"), "#shared", known, ws)).toBe(
      file("shared", "src", "index.ts"),
    );
  });

  test("# targets that point back into # space are not followed", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "app",
        dir: file("app"),
        imports: { "#loop": "#src/x", "#src/*": "./src/*" },
      }),
    ]);
    const known = new Set([file("app", "src", "x.ts")]);
    expect(resolveSpecifier(file("app", "main.ts"), "#loop", known, ws)).toBeNull();
  });

  test("conditional # targets honour the requested conditions", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "app",
        dir: file("app"),
        imports: { "#cond": { browser: "./src/web.ts", node: "./src/node.ts" } },
      }),
    ]);
    const known = new Set([file("app", "src", "web.ts"), file("app", "src", "node.ts")]);
    const from = file("app", "main.ts");
    expect(resolveSpecifier(from, "#cond", known, ws, ["browser", "import", "default"])).toBe(
      file("app", "src", "web.ts"),
    );
    expect(resolveSpecifier(from, "#cond", known, ws)).toBe(file("app", "src", "node.ts"));
    expect(mappedImportTargets(from, "#cond", ws, ["browser"])).toEqual(["./src/web.ts"]);
    expect(mappedImportTargets(from, "#cond", ws, ["deno"])).toEqual([]);
  });

  test("tsconfig paths aliases resolve relative to pathsBase with fallback targets", () => {
    const dir = file("app");
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "app",
        dir,
        paths: { "@/*": ["./missing/*", "./src/*"], "@cfg": "./config.ts" },
        pathsBase: dir,
      }),
    ]);
    const known = new Set([file("app", "src", "util.ts"), file("app", "config.ts")]);
    const from = file("app", "main.ts");
    expect(resolveSpecifier(from, "@/util", known, ws)).toBe(file("app", "src", "util.ts"));
    expect(resolveSpecifier(from, "@cfg", known, ws)).toBe(file("app", "config.ts"));
    expect(resolveSpecifier(from, "@/absent", known, ws)).toBeNull();
  });

  test("bare specifiers without a workspace never resolve", () => {
    const known = new Set([file("src", "foo.ts")]);
    const from = file("src", "index.ts");
    expect(resolveSpecifier(from, "@scope/shared", known)).toBeNull();
    expect(resolveSpecifier(from, "#src/foo", known)).toBeNull();
    expect(resolveImport(from, "node:fs", known)).toBeNull();
    expect(resolveImport(from, "./foo", known)).toBe(file("src", "foo.ts"));
  });
});

describe("resolveSpecifier workspace packages and exports", () => {
  const from = file("consumer", "main.ts");

  test("exact package and subpath exports resolve through the exports map", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "@scope/shared",
        dir: file("shared"),
        exports: { ".": "./src/index.ts", "./feature": "./src/feature.ts" },
      }),
    ]);
    const known = new Set([file("shared", "src", "index.ts"), file("shared", "src", "feature.ts")]);
    expect(resolveSpecifier(from, "@scope/shared", known, ws)).toBe(
      file("shared", "src", "index.ts"),
    );
    expect(resolveSpecifier(from, "@scope/shared/feature", known, ws)).toBe(
      file("shared", "src", "feature.ts"),
    );
  });

  test("wildcard exports substitute the captured subpath", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "@scope/shared",
        dir: file("shared"),
        exports: { "./features/*": "./src/features/*.ts" },
      }),
    ]);
    const known = new Set([file("shared", "src", "features", "alpha.ts")]);
    expect(resolveSpecifier(from, "@scope/shared/features/alpha", known, ws)).toBe(
      file("shared", "src", "features", "alpha.ts"),
    );
  });

  test("exact export keys beat wildcard patterns", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "@scope/shared",
        dir: file("shared"),
        exports: {
          "./features/special": "./src/special.ts",
          "./features/*": "./src/features/*.ts",
        },
      }),
    ]);
    const known = new Set([
      file("shared", "src", "special.ts"),
      file("shared", "src", "features", "special.ts"),
    ]);
    expect(resolveSpecifier(from, "@scope/shared/features/special", known, ws)).toBe(
      file("shared", "src", "special.ts"),
    );
  });

  test("conditional exports: import branch normally, browser branch under browser conditions", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "@scope/shared",
        dir: file("shared"),
        exports: {
          ".": { node: "./src/node.ts", browser: "./src/browser.ts", import: "./src/esm.ts" },
        },
      }),
    ]);
    const known = new Set([
      file("shared", "src", "node.ts"),
      file("shared", "src", "browser.ts"),
      file("shared", "src", "esm.ts"),
    ]);
    expect(resolveSpecifier(from, "@scope/shared", known, ws)).toBe(
      file("shared", "src", "esm.ts"),
    );
    expect(
      resolveSpecifier(from, "@scope/shared", known, ws, ["browser", "import", "default"]),
    ).toBe(file("shared", "src", "browser.ts"));
  });

  test("a conditional miss under explicit conditions returns null instead of falling back", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "@scope/shared",
        dir: file("shared"),
        exports: { ".": { node: "./src/node.ts" } },
      }),
    ]);
    const known = new Set([file("shared", "src", "node.ts"), file("shared", "src", "index.ts")]);
    expect(
      resolveSpecifier(from, "@scope/shared", known, ws, ["browser", "import", "default"]),
    ).toBeNull();
    expect(resolveSpecifier(from, "@scope/shared", known, ws)).toBe(
      file("shared", "src", "node.ts"),
    );
  });

  test("no exports entry: deep paths probe the package dir and its src/ mirror", () => {
    const ws = makeWorkspace(ROOT, [pkg({ name: "@scope/shared", dir: file("shared") })]);
    const known = new Set([file("shared", "direct.ts"), file("shared", "src", "nested.ts")]);
    expect(resolveSpecifier(from, "@scope/shared/direct", known, ws)).toBe(
      file("shared", "direct.ts"),
    );
    expect(resolveSpecifier(from, "@scope/shared/nested", known, ws)).toBe(
      file("shared", "src", "nested.ts"),
    );
  });

  test("main field and src/index are fallbacks for the root entrypoint", () => {
    const withMain = makeWorkspace(ROOT, [
      pkg({ name: "@scope/a", dir: file("a"), main: "./lib/main.ts" }),
    ]);
    const knownMain = new Set([file("a", "lib", "main.ts"), file("a", "src", "index.ts")]);
    expect(resolveSpecifier(from, "@scope/a", knownMain, withMain)).toBe(
      file("a", "lib", "main.ts"),
    );

    const noMain = makeWorkspace(ROOT, [pkg({ name: "@scope/b", dir: file("b") })]);
    const knownIndex = new Set([file("b", "src", "index.ts")]);
    expect(resolveSpecifier(from, "@scope/b", knownIndex, noMain)).toBe(
      file("b", "src", "index.ts"),
    );
  });

  test("the longest matching package name owns the specifier", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({ name: "@scope/pkg", dir: file("pkg"), exports: { ".": "./src/index.ts" } }),
      pkg({ name: "@scope/pkg/sub", dir: file("subpkg"), exports: { ".": "./src/index.ts" } }),
    ]);
    const known = new Set([file("pkg", "src", "index.ts"), file("subpkg", "src", "index.ts")]);
    expect(resolveSpecifier(from, "@scope/pkg/sub", known, ws)).toBe(
      file("subpkg", "src", "index.ts"),
    );
    expect(resolveSpecifier(from, "@scope/pkg", known, ws)).toBe(file("pkg", "src", "index.ts"));
  });

  test("package-name prefixes must end on a slash boundary", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({ name: "@scope/pkg", dir: file("pkg"), exports: { ".": "./src/index.ts" } }),
    ]);
    const known = new Set([file("pkg", "src", "index.ts"), file("pkg", "src", "x", "y.ts")]);
    expect(resolveSpecifier(from, "@scope/pkgx", known, ws)).toBeNull();
    expect(resolveSpecifier(from, "@scope/pkgx/y", known, ws)).toBeNull();
    expect(resolveSpecifier(from, "@other/pkg", known, ws)).toBeNull();
  });

  test("exports targets pointing at dist remap back to src files", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({
        name: "@scope/cli",
        dir: file("cli"),
        exports: { ".": "./dist/index.js", "./run": "./dist/run.js" },
      }),
    ]);
    const known = new Set([file("cli", "src", "index.ts"), file("cli", "src", "run.ts")]);
    expect(resolveSpecifier(from, "@scope/cli", known, ws)).toBe(file("cli", "src", "index.ts"));
    expect(resolveSpecifier(from, "@scope/cli/run", known, ws)).toBe(file("cli", "src", "run.ts"));
  });

  test("resolveImport delegates to the full resolver", () => {
    const ws = makeWorkspace(ROOT, [
      pkg({ name: "@scope/shared", dir: file("shared"), exports: { ".": "./src/index.ts" } }),
    ]);
    const known = new Set([file("shared", "src", "index.ts")]);
    const wsTyped: Workspace = ws;
    expect(resolveImport(from, "@scope/shared", known, wsTyped)).toBe(
      file("shared", "src", "index.ts"),
    );
  });
});

describe("loadWorkspace", () => {
  test("discovers packages through root workspace globs and parses JSONC manifests", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "package.json",
        JSON.stringify({ workspaces: ["packages/*", "apps/*", "apps/*/packages/*"] }),
      );
      await put(
        cwd,
        "packages/alpha/package.json",
        `{\n  // comment\n  "name": "@scope/alpha",\n  "main": "./src/main.ts",\n  "exports": { ".": "./src/index.ts" },\n  "imports": { "#x": "./src/x.ts" },\n}\n`,
      );
      await put(
        cwd,
        "packages/alpha/tsconfig.json",
        `{\n  /* block */\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } },\n}\n`,
      );
      await put(cwd, "packages/alpha/src/index.ts", "export {};");
      await put(cwd, "packages/broken/package.json", "{ not json");
      await put(cwd, "apps/web/package.json", `{"name":"web-app"}`);
      await put(cwd, "apps/web/packages/nested/package.json", `{"name":"nested"}`);
      await put(cwd, "not-a-package/readme.txt", "hi");
      const ws = await loadWorkspace(cwd);
      expect(ws.cwd).toBe(cwd);
      const alpha = ws.byName.get("@scope/alpha");
      expect(alpha?.main).toBe("./src/main.ts");
      expect(alpha?.exports).toEqual({ ".": "./src/index.ts" });
      expect(alpha?.imports).toEqual({ "#x": "./src/x.ts" });
      expect(alpha?.paths).toEqual({ "@/*": ["src/*"] });
      expect(ws.byName.has("web-app")).toBe(true);
      expect(ws.byName.has("nested")).toBe(true);
      expect(ws.packages.some((p) => p.dir.includes("broken"))).toBe(false);
      // Packages are sorted longest-dir first so nearest-package lookup is stable.
      const dirs = ws.packages.map((p) => p.dir);
      expect([...dirs].sort((a, b) => b.length - a.length)).toEqual(dirs);
      // And resolution works end-to-end against the loaded workspace.
      const known = new Set([path.join(cwd, "packages", "alpha", "src", "index.ts")]);
      expect(
        resolveSpecifier(path.join(cwd, "apps", "web", "main.ts"), "@scope/alpha", known, ws),
      ).toBe(path.join(cwd, "packages", "alpha", "src", "index.ts"));
    });
  });

  test("root workspaces override the default globs", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["libs/*"] }));
      await put(cwd, "libs/one/package.json", `{"name":"one"}`);
      await put(cwd, "packages/two/package.json", `{"name":"two"}`);
      const ws = await loadWorkspace(cwd);
      expect([...ws.byName.keys()]).toEqual(["one"]);
    });
  });

  test("missing, empty, or invalid workspace configurations fall back to the default globs", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "packages/two/package.json", `{"name":"two"}`);
      expect((await loadWorkspace(cwd)).byName.has("two")).toBe(true);
      for (const manifest of ['{"workspaces":[]}', '{"workspaces":[1]}', '{"workspaces":[']) {
        await put(cwd, "package.json", manifest);
        expect((await loadWorkspace(cwd)).byName.has("two")).toBe(true);
      }
    });
  });

  test("a manifest without a string name is kept with a null name", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(cwd, "packages/anon/package.json", `{"name": 42, "main": 7}`);
      const ws = await loadWorkspace(cwd);
      const anon = ws.packages.find((p) => p.dir.endsWith("anon"));
      expect(anon?.name).toBeNull();
      expect(anon?.main).toBeNull();
      expect(ws.byName.size).toBe(0);
    });
  });
});
