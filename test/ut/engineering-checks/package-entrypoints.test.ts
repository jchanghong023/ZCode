import { expect, test } from "bun:test";
import {
  findMissingPackageEntrypoints,
  inTemp,
  loadWorkspace,
  put,
} from "../engineering-policy/harness.js";

const manifest = (cwd: string, name: string, fields: Record<string, unknown>) =>
  put(
    cwd,
    `packages/${name}/package.json`,
    JSON.stringify({ name: `@fixture/${name}`, ...fields }),
  );

async function failures(cwd: string) {
  return (await findMissingPackageEntrypoints(await loadWorkspace(cwd))).map(
    ({ message }) => message,
  );
}

test("repeated stars in a wildcard target must match the same name", async () => {
  await inTemp(async (cwd) => {
    const target = "./src/*/entry.*.js";
    await manifest(cwd, "assets", { exports: { "./entry/*": target } });
    await put(cwd, "packages/assets/src/notes/entry.drafts.js", "export {};");
    expect(await failures(cwd)).toEqual([
      `exports ./entry/* -> "${target}": wildcard matches no file or supported TypeScript output`,
    ]);
    await put(cwd, "packages/assets/src/notes/entry.notes.js", "export {};");
    expect(await failures(cwd)).toEqual([]);
  });
});

test("wildcard entrypoints cannot be satisfied by installed dependencies or Git metadata", async () => {
  await inTemp(async (cwd) => {
    await manifest(cwd, "assets", { exports: { "./asset/*": "./*/asset.js" } });
    await put(cwd, "packages/assets/node_modules/vendor/asset.js", "export {};");
    await put(cwd, "packages/assets/.git/asset.js", "export {};");
    expect(await failures(cwd)).toEqual([
      'exports ./asset/* -> "./*/asset.js": wildcard matches no file or supported TypeScript output',
    ]);
    await put(cwd, "packages/assets/themes/asset.js", "export {};");
    expect(await failures(cwd)).toEqual([]);
  });
});

test("workspace aliases respect both the root shorthand and the most specific matching export", async () => {
  await inTemp(async (cwd) => {
    await Promise.all([
      manifest(cwd, "consumer", {
        imports: {
          "#root": "@fixture/root-only",
          "#no-public-surface": "@fixture/internal",
          "#theme": "@fixture/theme/feature/blue",
          "#private-theme": "@fixture/theme/feature/private/blue",
          "#extension": "@fixture/theme/feature/blue.js",
        },
      }),
      manifest(cwd, "root-only", { exports: "./index.js" }),
      manifest(cwd, "internal", { main: "./index.js" }),
      manifest(cwd, "theme", {
        exports: {
          "./feature/*": "./public/*.js",
          "./feature/*.js": null,
          "./feature/private/*": null,
          "./feature/palette/*": "./palette/*.js",
        },
      }),
      put(cwd, "packages/root-only/index.js", "export {};"),
      put(cwd, "packages/internal/index.js", "export {};"),
      put(cwd, "packages/theme/public/blue.js", "export {};"),
      put(cwd, "packages/theme/public/blue.js.js", "export {};"),
      put(cwd, "packages/theme/public/private/blue.js", "export {};"),
      put(cwd, "packages/theme/palette/gray.js", "export {};"),
    ]);
    expect(await failures(cwd)).toEqual([
      'imports #no-public-surface -> "@fixture/internal": workspace imports target has no public export',
      'imports #private-theme -> "@fixture/theme/feature/private/blue": workspace imports target has no public export',
      'imports #extension -> "@fixture/theme/feature/blue.js": workspace imports target has no public export',
    ]);
  });
});

test("a malformed wildcard condition remains visible through the consuming imports alias", async () => {
  await inTemp(async (cwd) => {
    await manifest(cwd, "broken", {
      exports: { "./feature/*": { default: "./src/*.js", types: false } },
    });
    await manifest(cwd, "consumer", { imports: { "#feature": "@fixture/broken/feature/blue" } });
    await put(cwd, "packages/broken/src/blue.js", "export {};");
    expect((await failures(cwd)).sort()).toEqual([
      "exports ./feature/* > types -> false: target must be a string or null",
      'imports #feature -> "@fixture/broken/feature/blue": workspace imports target: target must be a string or null',
    ]);
  });
});

test("a root shorthand diagnostic names the package root", async () => {
  await inTemp(async (cwd) => {
    await manifest(cwd, "broken", { exports: "./missing.js" });
    expect(await failures(cwd)).toEqual([
      'exports . -> "./missing.js": target is not a file or supported TypeScript output',
    ]);
  });
});

test("inherited declaration-only builds cannot back a missing runtime entrypoint", async () => {
  await inTemp(async (cwd) => {
    await manifest(cwd, "builder", {
      exports: { ".": { types: "./dist/main.d.ts", import: "./dist/main.js" } },
    });
    await put(cwd, "tsconfig.types.json", JSON.stringify({
      compilerOptions: { declaration: true, emitDeclarationOnly: true },
    }));
    await put(cwd, "packages/builder/tsconfig.json", JSON.stringify({
      extends: "../../tsconfig.types.json",
      compilerOptions: { rootDir: "src", outDir: "dist" },
      include: ["src"],
    }));
    await put(cwd, "packages/builder/src/main.ts", "export const value = 1;");
    expect(await failures(cwd)).toEqual([
      'exports . > import -> "./dist/main.js": target is not a file or supported TypeScript output',
    ]);
  });
});

test("only sources within the package and configured root can back missing emitted entrypoints", async () => {
  await inTemp(async (cwd) => {
    await Promise.all([
      manifest(cwd, "builder", {
        exports: {
          ".": { import: "./dist/main.mjs", types: "./types/main.d.mts" },
          "./declaration-input": "./types/existing.d.ts",
          "./past-root-dir": "./loose/legacy.js",
          "./neighbor": "./dist/shared/neighbor.js",
        },
      }),
      put(
        cwd,
        "packages/builder/tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            rootDir: "src",
            outDir: "dist",
            declaration: true,
            declarationDir: "types",
          },
          include: ["src", "loose"],
        }),
      ),
      put(
        cwd,
        "packages/builder/tsconfig.neighbor.json",
        JSON.stringify({
          compilerOptions: { rootDir: "..", outDir: "dist" },
          include: ["../shared/neighbor.ts"],
        }),
      ),
      put(cwd, "packages/builder/src/main.mts", "export const build = 1;"),
      put(cwd, "packages/builder/src/existing.d.ts", "export declare const existing: number;"),
      put(cwd, "packages/builder/loose/legacy.ts", "export const legacy = 1;"),
      put(cwd, "packages/shared/neighbor.ts", "export const neighbor = 1;"),
    ]);
    expect(await failures(cwd)).toEqual([
      'exports ./declaration-input -> "./types/existing.d.ts": target is not a file or supported TypeScript output',
      'exports ./past-root-dir -> "./loose/legacy.js": target is not a file or supported TypeScript output',
      'exports ./neighbor -> "./dist/shared/neighbor.js": target is not a file or supported TypeScript output',
    ]);
  });
});
