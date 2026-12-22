import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  findMissingPackageEntrypoints,
  inTemp,
  makePackage,
  makeWorkspace,
  put,
} from "./harness.js";

async function setup(
  cwd: string,
  pkgName: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
) {
  const dir = path.join(cwd, "pkg");
  await put(cwd, "pkg/package.json", JSON.stringify(manifest));
  for (const [rel, content] of Object.entries(files)) {
    await put(cwd, `pkg/${rel}`, content);
  }
  void pkgName;
  return makeWorkspace(cwd, [
    makePackage({
      name: pkgName,
      dir,
      exports: manifest.exports ?? null,
      imports: manifest.imports ?? null,
    }),
  ]);
}

describe("findMissingPackageEntrypoints", () => {
  test("existing string, conditional and array targets pass silently", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: {
            ".": {
              types: "./src/index.d.ts",
              import: "./src/index.ts",
              require: "./src/index.cjs",
            },
            "./feature": ["./src/feature.ts"],
          },
        },
        {
          "src/index.d.ts": "export {};",
          "src/index.ts": "export {};",
          "src/index.cjs": "module.exports = {};",
          "src/feature.ts": "export {};",
        },
      );
      await expect(findMissingPackageEntrypoints(ws)).resolves.toEqual([]);
    });
  });

  test("a missing root target is reported with its condition location", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: { ".": { browser: "./src/web.ts", node: "./src/missing.ts" } },
        },
        { "src/web.ts": "export {};" },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.detail).toBe(`exports . > node -> "./src/missing.ts"`);
      expect(failures[0]!.message).toContain("target is not a file or supported TypeScript output");
      expect(failures[0]!.file).toBe(path.join(cwd, "pkg", "package.json"));
    });
  });

  test("array fallbacks are checked branch by branch, including the failing index", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: { ".": ["./src/missing.ts", "./src/index.ts"] },
        },
        { "src/index.ts": "export {};" },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures.map((f) => f.detail)).toEqual([`exports . > [0] -> "./src/missing.ts"`]);
    });
  });

  test("missing subpath export is reported", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: { ".": "./src/index.ts", "./gone": "./src/gone.ts" },
        },
        { "src/index.ts": "export {};" },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures.map((f) => f.detail)).toEqual([`exports ./gone -> "./src/gone.ts"`]);
    });
  });

  test("wildcard exports pass when a file matches and fail when none does", async () => {
    await inTemp(async (cwd) => {
      const ok = await setup(
        cwd,
        "@scope/a",
        {
          exports: { "./features/*": "./src/features/*.ts" },
        },
        { "src/features/alpha.ts": "export {};" },
      );
      await expect(findMissingPackageEntrypoints(ok)).resolves.toEqual([]);
    });

    await inTemp(async (cwd2) => {
      const bad = await setup(cwd2, "@scope/a", {
        exports: { "./features/*": "./src/features/*.ts" },
      });
      const failures = await findMissingPackageEntrypoints(bad);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.message).toContain("wildcard matches no file");
    });
  });

  test("top-level conditional exports (no dot keys) are treated as the root entry", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: { import: "./src/index.ts", types: "./src/missing.d.ts" },
        },
        { "src/index.ts": "export {};" },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures.map((f) => f.detail)).toEqual([`exports types -> "./src/missing.d.ts"`]);
    });
  });

  test("string-form exports only cover the root subpath", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: "./src/index.ts",
          imports: { "#sub": "@scope/a/sub" },
        },
        { "src/index.ts": "export {};" },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      // The string export covers "."; the #sub imports target has no public
      // export because a string-form map has no subpaths.
      expect(failures.map((f) => f.message)).toContain(
        `imports #sub -> "@scope/a/sub": workspace imports target has no public export`,
      );
    });
  });

  test.each([
    ["./../outside.ts", "target escapes the package or contains a forbidden path segment"],
    ["./src/../outside.ts", "target escapes the package or contains a forbidden path segment"],
    ["./src/./index.ts", "target escapes the package or contains a forbidden path segment"],
    [
      "./node_modules/pkg/index.js",
      "target escapes the package or contains a forbidden path segment",
    ],
    ["./src/%2e%2e/outside.ts", "target escapes the package or contains a forbidden path segment"],
    ["./src/%2fetc.ts", "target escapes the package or contains a forbidden path segment"],
    ["./src\\win.ts", "target escapes the package or contains a forbidden path segment"],
    ["./src/%ZZ.ts", "target contains invalid URL encoding"],
  ])("rejects escaping target %s", async (target, messagePart) => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        { exports: { ".": target } },
        {
          "src/index.ts": "export {};",
          "src/win.ts": "export {};",
        },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.message).toContain(messagePart);
    });
  });

  test("exports targets must start with ./ (bare and absolute targets rejected)", async () => {
    await inTemp(async (cwd) => {
      for (const target of ["src/index.ts", "node:fs", "/abs/index.ts"]) {
        const ws = await setup(
          cwd,
          "@scope/a",
          { exports: { ".": target } },
          {
            "src/index.ts": "export {};",
          },
        );
        const failures = await findMissingPackageEntrypoints(ws);
        expect(failures).toHaveLength(1);
        expect(failures[0]!.message).toContain(
          "exports target must start with ./ and stay inside the package",
        );
      }
    });
  });

  test("non-string targets are reported; null targets are silently allowed", async () => {
    await inTemp(async (cwd) => {
      const numeric = await setup(cwd, "@scope/a", { exports: { ".": 42 } });
      const numericFailures = await findMissingPackageEntrypoints(numeric);
      expect(numericFailures).toHaveLength(1);
      expect(numericFailures[0]!.message).toContain("target must be a string or null");

      const boolWs = await setup(cwd, "@scope/a", { exports: { ".": true } });
      expect(await findMissingPackageEntrypoints(boolWs)).toHaveLength(1);

      const nullWs = await setup(cwd, "@scope/a", { exports: { ".": null } });
      await expect(findMissingPackageEntrypoints(nullWs)).resolves.toEqual([]);
    });
  });

  test("a directory is not a valid file target", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        { exports: { ".": "./src" } },
        {
          "src/index.ts": "export {};",
        },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.message).toContain("target is not a file or supported TypeScript output");
    });
  });

  test("dist targets backed by a real emitting tsconfig pass without built files", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: { ".": "./dist/index.js", "./types": "./dist/index.d.ts" },
        },
        {
          "src/index.ts": "export const value = 1;",
          "tsconfig.json": JSON.stringify({
            compilerOptions: {
              outDir: "dist",
              rootDir: "src",
              declaration: true,
              module: "esnext",
              target: "es2022",
              moduleResolution: "bundler",
            },
            include: ["src"],
          }),
        },
      );
      await expect(findMissingPackageEntrypoints(ws)).resolves.toEqual([]);
    });
  });

  test("a noEmit tsconfig does not legitimize dist targets", async () => {
    await inTemp(async (cwd) => {
      const ws = await setup(
        cwd,
        "@scope/a",
        {
          exports: { ".": "./dist/index.js" },
        },
        {
          "src/index.ts": "export const value = 1;",
          "tsconfig.json": JSON.stringify({
            compilerOptions: { outDir: "dist", rootDir: "src", noEmit: true },
            include: ["src"],
          }),
        },
      );
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.message).toContain("target is not a file or supported TypeScript output");
    });
  });

  test("imports targets: builtin, internal files and workspace packages are valid", async () => {
    await inTemp(async (cwd) => {
      const aDir = path.join(cwd, "a");
      const bDir = path.join(cwd, "b");
      await put(cwd, "a/src/internal.ts", "export {};");
      await put(cwd, "b/src/index.ts", "export {};");
      await put(cwd, "b/src/feature.ts", "export {};");
      const ws = makeWorkspace(cwd, [
        makePackage({
          name: "@scope/a",
          dir: aDir,
          exports: { ".": "./src/internal.ts" },
          imports: {
            "#internal": "./src/internal.ts",
            "#node": "node:fs",
            "#shared": "@scope/b",
            "#feature": "@scope/b/feature",
          },
        }),
        makePackage({
          name: "@scope/b",
          dir: bDir,
          exports: { ".": "./src/index.ts", "./feature": "./src/feature.ts" },
        }),
      ]);
      await expect(findMissingPackageEntrypoints(ws)).resolves.toEqual([]);
    });
  });

  test("imports targets: external packages and missing workspace exports are reported", async () => {
    await inTemp(async (cwd) => {
      const aDir = path.join(cwd, "a");
      const bDir = path.join(cwd, "b");
      await put(cwd, "a/src/internal.ts", "export {};");
      await put(cwd, "b/src/index.ts", "export {};");
      const ws = makeWorkspace(cwd, [
        makePackage({
          name: "@scope/a",
          dir: aDir,
          exports: { ".": "./src/internal.ts" },
          imports: {
            "#ext": "some-external-package",
            "#ghost": "@scope/b/ghost",
            "#broken": "@scope/b/broken",
          },
        }),
        makePackage({
          name: "@scope/b",
          dir: bDir,
          exports: { ".": "./src/index.ts", "./broken": "./src/missing.ts" },
        }),
      ]);
      const failures = await findMissingPackageEntrypoints(ws);
      const messages = failures.map((f) => f.message);
      expect(messages).toContain(
        `imports #ext -> "some-external-package": external imports target is not a Node builtin or an existing workspace package`,
      );
      expect(messages).toContain(
        `imports #ghost -> "@scope/b/ghost": workspace imports target has no public export`,
      );
      expect(messages).toContain(
        `imports #broken -> "@scope/b/broken": workspace imports target: target is not a file or supported TypeScript output`,
      );
      // The broken export of @scope/b itself is also reported directly.
      expect(messages.some((m) => m.startsWith(`exports ./broken -> "./src/missing.ts"`))).toBe(
        true,
      );
    });
  });

  test("imports targets may use wildcard workspace exports", async () => {
    await inTemp(async (cwd) => {
      const aDir = path.join(cwd, "a");
      const bDir = path.join(cwd, "b");
      await put(cwd, "a/src/x.ts", "export {};");
      await put(cwd, "b/src/features/alpha.ts", "export {};");
      const ws = makeWorkspace(cwd, [
        makePackage({
          name: "@scope/a",
          dir: aDir,
          exports: { ".": "./src/x.ts" },
          imports: { "#feat": "@scope/b/features/alpha" },
        }),
        makePackage({
          name: "@scope/b",
          dir: bDir,
          exports: { "./features/*": "./src/features/*.ts" },
        }),
      ]);
      await expect(findMissingPackageEntrypoints(ws)).resolves.toEqual([]);
    });
  });

  test("failures accumulate across packages in package order (exports before imports)", async () => {
    await inTemp(async (cwd) => {
      const aDir = path.join(cwd, "pa");
      const bDir = path.join(cwd, "pb");
      await put(cwd, "pa/package.json", "{}");
      await put(cwd, "pb/package.json", "{}");
      const ws = makeWorkspace(cwd, [
        makePackage({
          name: "@scope/a",
          dir: aDir,
          exports: { ".": "./missing-a.ts" },
          imports: { "#x": "./missing-import.ts" },
        }),
        makePackage({
          name: "@scope/b",
          dir: bDir,
          exports: { ".": "./missing-b.ts" },
        }),
      ]);
      // makeWorkspace sorts by dir length; both dirs have equal length here,
      // insertion order decides. Assert set membership + relative order
      // within the first package instead of a brittle global order.
      const failures = await findMissingPackageEntrypoints(ws);
      expect(failures).toHaveLength(3);
      const aFailures = failures.filter((f) => f.file.includes(`${path.sep}pa${path.sep}`));
      expect(aFailures.map((f) => f.detail)).toEqual([
        `exports . -> "./missing-a.ts"`,
        `imports #x -> "./missing-import.ts"`,
      ]);
    });
  });
});
