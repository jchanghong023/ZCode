import { expect, test } from "vitest";
import { checkArchitecture, inTemp, put } from "./harness.js";

const policy = `version: 1
modules:
  - id: host
    roots: [packages/host/src]
productScopes:
  aireq: [packages/host/src/workbench]
  omp-chat: [packages/host/src/personal.ts, phone]
sourceLaunchers: [packages/host/src/dev.ts]
global:
  browserScopes: [phone]
  nodeScopes: [packages/host/src]
`;

async function setup(cwd: string) {
  await put(cwd, "architecture-policy.yaml", policy);
  await put(cwd, "packages/host/package.json", JSON.stringify({
    name: "@test/host",
    exports: {
      "./conditional": { types: "./src/types.ts", bun: "./src/workbench/store.ts", default: "./src/native.ts" },
    },
    imports: { "#personal": "./src/personal.ts" },
  }));
  await put(cwd, "packages/host/src/types.ts", "export interface Record { id: string }");
  await put(cwd, "packages/host/src/native.ts", "export const execute = () => {};");
  await put(cwd, "packages/host/src/workbench/store.ts", "export const openBusinessStore = () => {}; export interface BusinessStore {};");
  await put(cwd, "packages/host/src/personal.ts", `
    import { execute } from "./native.js";
    import type { BusinessStore } from "./workbench/store.js";
    export const openPersonalHistory = execute;
    export type { BusinessStore };
  `);
  await put(cwd, "packages/host/src/dev.ts", `
    export { openPersonalHistory } from "./personal.js";
    export { openBusinessStore } from "./workbench/store.js";
  `);
  await put(cwd, "phone/entry.ts", "export const platform = 'android';");
}

test("independent products use shared runtime; erased types and source-only dispatch are not runtime back edges", async () => {
  await inTemp(async (cwd) => {
    await setup(cwd);
    expect(await checkArchitecture({ cwd })).toEqual([]);
  });
});

test("changed mode rejects product imports through shared barrels, dynamic imports, aliases and Bun conditions", async () => {
  await inTemp(async (cwd) => {
    await setup(cwd);
    await put(cwd, "packages/host/src/native.ts", `
      export { openBusinessStore } from "./workbench/store.js";
      export const loadPersonal = () => import("#personal");
    `);
    await put(cwd, "packages/host/src/workbench/host.ts", `
      export const loadOther = () => require("#personal");
    `);
    await put(cwd, "packages/host/src/personal.ts", `
      export * from "@test/host/conditional";
      export const fallback = () => import("./dev.js");
    `);
    const issues = await checkArchitecture({ cwd, changedFiles: ["packages/host/package.json"] });
    expect(issues.map(({ rule, file, detail }) => [rule, file, detail])).toEqual(expect.arrayContaining([
      ["product-runtime-import", "packages/host/src/native.ts", "packages/host/src/workbench/store.ts"],
      ["product-runtime-import", "packages/host/src/native.ts", "packages/host/src/personal.ts"],
      ["product-runtime-import", "packages/host/src/workbench/host.ts", "packages/host/src/personal.ts"],
      ["product-runtime-import", "packages/host/src/personal.ts", "packages/host/src/workbench/store.ts"],
      ["product-runtime-import", "packages/host/src/personal.ts", "packages/host/src/dev.ts"],
    ]));
    expect(issues).toHaveLength(5);
  });
});

test("same-product ownership does not let the Android browser import even type-only server code", async () => {
  await inTemp(async (cwd) => {
    await setup(cwd);
    await put(cwd, "phone/entry.ts", `export type { BusinessStore } from "../packages/host/src/personal.js";`);
    expect(await checkArchitecture({ cwd, changedFiles: [] })).toEqual([
      expect.objectContaining({ rule: "browser-node-contract", file: "phone/entry.ts" }),
    ]);
  });
});
