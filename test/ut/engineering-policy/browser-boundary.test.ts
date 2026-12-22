import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  browserBoundaryViolations,
  importDeclarationsOf,
  inTemp,
  loadWorkspace,
  makeGlobal,
  makePackage,
  makePolicy,
  makeWorkspace,
  put,
  type ArchPolicy,
  type Declaration,
  type Violation,
} from "./harness.js";

interface Fixture {
  cwd: string;
  browser: string;
  server: string;
  declarations: Map<string, Declaration[]>;
  files: string[];
}

async function buildFixture(cwd: string, sources: Record<string, string>): Promise<Fixture> {
  const written: Record<string, string> = {};
  for (const [relPath, content] of Object.entries(sources)) {
    written[relPath] = await put(cwd, relPath, content);
  }
  const files = Object.values(written);
  const declarations = new Map<string, Declaration[]>();
  for (const [relPath, abs] of Object.entries(written)) {
    declarations.set(abs, importDeclarationsOf(abs, sources[relPath]!));
  }
  return {
    cwd,
    browser: path.join(cwd, "browser"),
    server: path.join(cwd, "server"),
    declarations,
    files,
  };
}

async function runBrowser(
  fx: Fixture,
  globalOverrides: Parameters<typeof makeGlobal>[0] = {},
  policyModules: ArchPolicy["modules"] = [],
): Promise<Violation[]> {
  const workspace = await loadWorkspace(fx.cwd);
  const policy = makePolicy(policyModules, {
    browserScopes: [path.relative(fx.cwd, fx.browser)],
    ...globalOverrides,
  });
  // browserScopes/nodeScopes in a loaded policy are cwd-relative/absolute
  // respectively; the function resolves scopes against cwd itself.
  return browserBoundaryViolations({
    cwd: fx.cwd,
    policy,
    workspace,
    files: fx.files,
    declarationsByFile: fx.declarations,
  });
}

function rules(issues: Violation[]): Array<{ rule: string; file: string; detail: unknown }> {
  return issues.map((i) => ({ rule: i.rule, file: i.file, detail: i.detail }));
}

describe("browserBoundaryViolations", () => {
  test("browser code importing a Node builtin at runtime is reported", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `import { readFileSync } from "node:fs";\nexport const x = readFileSync;`,
        "server/node.ts": `export const y = 1;`,
      });
      const issues = await runBrowser(fx);
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-import",
        file: "browser/index.ts",
        detail: "node:fs",
      });
      expect(issues.every((i) => i.global)).toBe(true);
    });
  });

  test("bare builtin names (fs) are forbidden too, dynamic import() included", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `export async function load() { return import("path"); }`,
      });
      const issues = await runBrowser(fx);
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-import",
        file: "browser/index.ts",
        detail: "path",
      });
    });
  });

  test("type-only imports of builtins are allowed in browser code", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `import type { Stats } from "node:fs";\nexport type S = Stats;`,
      });
      await expect(runBrowser(fx)).resolves.toEqual([]);
    });
  });

  test("relative runtime import of a node-scope leaf is a browser-node-entrypoint", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `export { value } from "../server/leaf.js";`,
        "server/leaf.ts": `export const value = 1;`,
      });
      const issues = await runBrowser(fx, {
        nodeScopes: [path.join(cwd, "server")],
      });
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-entrypoint",
        file: "server/leaf.ts",
        detail: "server/leaf.ts",
      });
    });
  });

  test("type-only import of a node-scope file is a contract violation, not an entrypoint", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `import type { Id } from "../server/types.js";\nexport type { Id };`,
        "server/types.ts": `export type Id = string;`,
      });
      const issues = await runBrowser(fx, {
        nodeScopes: [path.join(cwd, "server")],
      });
      expect(rules(issues)).toEqual([
        {
          rule: "browser-node-contract",
          file: "browser/index.ts",
          detail: "../server/types.js",
        },
      ]);
    });
  });

  test("clean shared types reachable from the browser root produce no violations", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `import type { Shared } from "./shared.js";\nexport type { Shared };\nexport { help } from "./helper.js";`,
        "browser/shared.ts": `export type Shared = number;`,
        "browser/helper.ts": `export const help = () => 1;`,
        "server/node.ts": `import { readFileSync } from "node:fs";\nexport const y = readFileSync;`,
      });
      const issues = await runBrowser(fx, {
        nodeScopes: [path.join(cwd, "server")],
      });
      expect(issues).toEqual([]);
    });
  });

  test("a node import one hop away is attributed to the intermediate file", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `export { mid } from "./mid.js";`,
        "browser/mid.ts": `import { join } from "node:path";\nexport const mid = join;`,
      });
      const issues = await runBrowser(fx);
      expect(rules(issues)).toEqual([
        { rule: "browser-node-import", file: "browser/mid.ts", detail: "node:path" },
      ]);
    });
  });

  test("a type-only edge to a runtime-tainted intermediate is a contract violation", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `import type { T } from "./tainted.js";\nexport type { T };`,
        "browser/tainted.ts": `import { readFileSync } from "node:fs";\nexport type T = typeof readFileSync;`,
      });
      const issues = await runBrowser(fx);
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-contract",
        file: "browser/index.ts",
        detail: "./tainted.js",
      });
    });
  });

  test("unreachable server files importing Node builtins are not reported", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `export const clean = 1;`,
        "server/api.ts": `import { readFileSync } from "node:fs";\nexport const api = readFileSync;`,
      });
      await expect(runBrowser(fx)).resolves.toEqual([]);
    });
  });

  test("circular browser imports terminate and still report the Node import once", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/a.ts": `import { b } from "./b.js";\nexport const a = b;`,
        "browser/b.ts": `import { a } from "./a.js";\nimport "node:os";\nexport const b = a;`,
      });
      const issues = await runBrowser(fx);
      expect(rules(issues)).toEqual([
        { rule: "browser-node-import", file: "browser/b.ts", detail: "node:os" },
      ]);
    });
  });

  test("unresolvable nodeEntrypoints and empty browser scopes are policy violations", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `export const clean = 1;`,
      });
      const issues = await runBrowser(fx, {
        nodeEntrypoints: ["@scope/missing"],
        browserScopes: [path.join(cwd, "browser"), path.join(cwd, "nowhere-scope")],
      });
      expect(rules(issues)).toContainEqual({
        rule: "browser-policy",
        file: "architecture-policy.yaml",
        detail: "@scope/missing",
      });
      expect(rules(issues)).toContainEqual({
        rule: "browser-policy",
        file: "architecture-policy.yaml",
        detail: "nowhere-scope",
      });
    });
  });

  test("a missing browser package is a policy violation", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `export const clean = 1;`,
      });
      const issues = await runBrowser(fx, { browserPackages: ["@scope/absent"] });
      expect(rules(issues)).toContainEqual({
        rule: "browser-policy",
        file: "architecture-policy.yaml",
        detail: "@scope/absent",
      });
    });
  });

  test("nodeEntrypoint specifiers and their subpaths are forbidden at runtime", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(
        cwd,
        "packages/server/package.json",
        JSON.stringify({
          name: "@scope/server",
          exports: { ".": "./src/index.ts", "./cli": "./src/cli.ts" },
        }),
      );
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `import "@scope/server/cli";\nexport const clean = 1;`,
        "packages/server/src/index.ts": `export const s = 1;`,
        "packages/server/src/cli.ts": `export const cli = 1;`,
      });
      const issues = await runBrowser(fx, {
        nodeEntrypoints: ["@scope/server"],
      });
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-import",
        file: "browser/index.ts",
        detail: "@scope/server/cli",
      });
    });
  });

  test("nativePackages specifiers are forbidden in browser code", async () => {
    await inTemp(async (cwd) => {
      const fx = await buildFixture(cwd, {
        "browser/index.ts": `import binding from "native-lib/core";\nexport const b = binding;`,
      });
      const issues = await runBrowser(fx, { nativePackages: ["native-lib"] });
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-import",
        file: "browser/index.ts",
        detail: "native-lib/core",
      });
    });
  });

  test("browser package entrypoints become roots governed by the boundary", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(
        cwd,
        "packages/shared/package.json",
        JSON.stringify({
          name: "@scope/shared",
          exports: { ".": "./src/index.ts", "./web": "./src/web.ts" },
        }),
      );
      const fx = await buildFixture(cwd, {
        "packages/shared/src/index.ts": `import "node:fs";\nexport const s = 1;`,
        "packages/shared/src/web.ts": `export const w = 1;`,
        "browser/unused.ts": `export const clean = 1;`,
      });
      const issues = await runBrowser(fx, {
        browserPackages: ["@scope/shared"],
        browserScopes: [path.join(cwd, "browser")],
      });
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-import",
        file: "packages/shared/src/index.ts",
        detail: "node:fs",
      });
    });
  });

  test("wildcard browser package exports govern every matching file", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(
        cwd,
        "packages/shared/package.json",
        JSON.stringify({
          name: "@scope/shared",
          exports: { "./*": "./src/*.ts" },
        }),
      );
      const fx = await buildFixture(cwd, {
        "packages/shared/src/good.ts": `export const g = 1;`,
        "packages/shared/src/bad.ts": `import "node:net";\nexport const b = 1;`,
        "browser/unused.ts": `export const clean = 1;`,
      });
      const issues = await runBrowser(fx, {
        browserPackages: ["@scope/shared"],
        browserScopes: [path.join(cwd, "browser")],
      });
      const bad = issues.filter((i) => i.file.endsWith("bad.ts"));
      expect(rules(bad)).toContainEqual({
        rule: "browser-node-import",
        file: "packages/shared/src/bad.ts",
        detail: "node:net",
      });
    });
  });

  test("browser conditions select browser exports, never the node implementation", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(
        cwd,
        "packages/shared/package.json",
        JSON.stringify({
          name: "@scope/shared",
          exports: {
            ".": { browser: "./src/web.ts", node: "./src/node.ts", default: "./src/fallback.ts" },
          },
        }),
      );
      const fx = await buildFixture(cwd, {
        "packages/shared/src/web.ts": `export const w = 1;`,
        "packages/shared/src/node.ts": `import "node:fs";\nexport const n = 1;`,
        "packages/shared/src/fallback.ts": `import "node:path";\nexport const f = 1;`,
        "browser/index.ts": `import { w } from "@scope/shared";\nexport const x = w;`,
      });
      const issues = await runBrowser(fx, {
        browserPackages: ["@scope/shared"],
        browserScopes: [path.join(cwd, "browser")],
      });
      expect(issues).toEqual([]);
    });
  });

  test("a package exposing only a node condition resolves to nothing for the browser", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(
        cwd,
        "packages/shared/package.json",
        JSON.stringify({
          name: "@scope/shared",
          exports: { ".": { node: "./src/node.ts" } },
        }),
      );
      const fx = await buildFixture(cwd, {
        "packages/shared/src/node.ts": `import "node:fs";\nexport const n = 1;`,
        "browser/index.ts": `import { n } from "@scope/shared";\nexport const x = n;`,
      });
      const issues = await runBrowser(fx, {
        browserPackages: ["@scope/shared"],
        browserScopes: [path.join(cwd, "browser")],
      });
      expect(issues).toEqual([]);
    });
  });

  test("package imports (#) aliases of builtins are caught through the mapping", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(
        cwd,
        "packages/web/package.json",
        JSON.stringify({
          name: "web",
          imports: { "#node": "node:fs" },
        }),
      );
      const fx = await buildFixture(cwd, {
        "packages/web/index.ts": `import { readFileSync } from "#node";\nexport const r = readFileSync;`,
      });
      const issues = await browserBoundaryViolations({
        cwd,
        policy: makePolicy([], {
          browserScopes: [path.join(cwd, "packages", "web")],
        }),
        workspace: await loadWorkspace(cwd),
        files: fx.files,
        declarationsByFile: fx.declarations,
      });
      expect(rules(issues)).toContainEqual({
        rule: "browser-node-import",
        file: "packages/web/index.ts",
        detail: "#node",
      });
    });
  });

  test("a browser package entrypoint that is also a node entrypoint is not a browser root", async () => {
    await inTemp(async (cwd) => {
      const pkgDir = path.join(cwd, "shared");
      const nodeFile = path.join(pkgDir, "src", "index.ts");
      const workspace = makeWorkspace(cwd, [
        makePackage({
          name: "@scope/shared",
          dir: pkgDir,
          exports: { ".": "./src/index.ts" },
        }),
      ]);
      const fx = await buildFixture(cwd, {
        "shared/src/index.ts": `import "node:fs";\nexport const s = 1;`,
      });
      const issues = browserBoundaryViolations({
        cwd,
        policy: makePolicy([], {
          browserScopes: [],
          browserPackages: ["@scope/shared"],
          nodeEntrypoints: ["@scope/shared"],
        }),
        workspace,
        files: [nodeFile, ...fx.files.filter((f) => f !== nodeFile)],
        declarationsByFile: fx.declarations,
      });
      // The node-only file is governed as a node entrypoint, not as a
      // browser root, so its own builtin import is not a browser violation.
      expect(issues.filter((i) => i.rule === "browser-node-import")).toEqual([]);
      expect(issues).toEqual([]);
    });
  });
});
