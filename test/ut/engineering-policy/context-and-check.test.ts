import { describe, expect, test } from "bun:test";
import { checkArchitecture, generateContext, inTemp, put, type Violation } from "./harness.js";

const ruleList = (issues: Violation[]) => issues.map((i) => i.rule);

async function contextFixture(cwd: string) {
  await put(
    cwd,
    "architecture-policy.yaml",
    [
      "version: 1",
      "modules:",
      "  - id: alpha",
      "    roots: [alpha]",
      "    managed: true",
      "    requires: [beta]",
      "    publicEntrypoints: [index.ts]",
      "    owner: team-a",
      "    layers: { domain: domain, ui: ui }",
      "  - id: beta",
      "    roots: [beta]",
      "    requires: []",
      "",
    ].join("\n"),
  );
  await put(cwd, "alpha/module.ts", 'export const alpha = { requires: ["beta"] };\n');
  await put(cwd, "alpha/contract.ts", "export interface AlphaApi { alphaOnlyMethod(): void; }\n");
  await put(cwd, "alpha/contract.extra.ts", "export interface AlphaExtra { extraOnly(): void; }\n");
  await put(cwd, "alpha/CONTRACT.md", "# Alpha contract doc\n\nAlphaDocBodyMarker\n");
  await put(cwd, "alpha/index.ts", "export const entry = 1;\n");
  await put(cwd, "beta/contract.ts", "export interface BetaApi { betaOnlyMethod(): void; }\n");
  await put(cwd, "beta/CONTRACT.md", "# Beta doc\n\nBetaDocMarkerShouldNotInlineAsDependency\n");
}

describe("generateContext", () => {
  test("summary lists owner, graph, manifest, contracts, public entrypoints and CONTRACT.md", async () => {
    await inTemp(async (cwd) => {
      await contextFixture(cwd);
      const text = await generateContext({ cwd, moduleId: "alpha" });
      expect(text).toContain("# Architecture context: alpha");
      expect(text).toContain("owner: team-a");
      expect(text).toContain("managed: true");
      expect(text).toContain("requires: beta");
      expect(text).toContain("layers: domain < ui");
      expect(text).toContain("## Files");
      expect(text).toContain("- alpha/module.ts");
      expect(text).toContain("- alpha/contract.ts");
      expect(text).toContain("- alpha/contract.extra.ts");
      expect(text).toContain("- public: index.ts");
      expect(text).toContain("- alpha/CONTRACT.md");
      // Summary mode never inlines bodies.
      expect(text).not.toContain("AlphaDocBodyMarker");
      expect(text).not.toContain("alphaOnlyMethod");
      expect(text).not.toContain("## Contract");
    });
  });

  test("full mode inlines own contract.ts + CONTRACT.md and direct dependency contracts", async () => {
    await inTemp(async (cwd) => {
      await contextFixture(cwd);
      const text = await generateContext({ cwd, moduleId: "alpha", full: true });
      expect(text).toContain("## Contract");
      expect(text).toContain("### alpha/CONTRACT.md");
      expect(text).toContain("AlphaDocBodyMarker");
      expect(text).toContain("### alpha/contract.ts");
      expect(text).toContain("```ts\nexport interface AlphaApi { alphaOnlyMethod(): void; }\n```");
      // contract.extra.ts is listed under Files but not inlined as a contract.
      expect(text).not.toContain("### alpha/contract.extra.ts");
      expect(text).not.toContain("extraOnly");
      expect(text).toContain("## Direct dependency contracts");
      expect(text).toContain("### beta/contract.ts");
      expect(text).toContain("betaOnlyMethod");
      // Dependency CONTRACT.md docs are not dependency contracts.
      expect(text).not.toContain("BetaDocMarkerShouldNotInlineAsDependency");
      expect(text).toContain("## Boundaries");
      expect(text).toContain(
        "Cross-module imports must use declared requirements and public entrypoints.",
      );
      expect(text).toContain(
        "Document the public entrypoint and its invariants when exposing a new capability.",
      );
    });
  });

  test("defaults render for ownerless, layerless, requirementless modules; missing manifest is flagged", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: solo\n    roots: [solo]\n",
      );
      await put(cwd, "solo/index.ts", "export const x = 1;\n");
      const text = await generateContext({ cwd, moduleId: "solo", full: true });
      expect(text).toContain("owner: unassigned");
      expect(text).toContain("managed: false");
      expect(text).toContain("requires: none");
      expect(text).toContain("layers: none");
      expect(text).toContain("- module.ts: missing");
      expect(text).toContain("## Direct dependency contracts");
      expect(text).toContain("- none discovered");
    });
  });

  test("layers fall back to declaration order when layerOrder is absent", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: m\n    roots: [m]\n    layers: { ui: ui, domain: domain }\n",
      );
      await put(cwd, "m/index.ts", "export {};\n");
      const text = await generateContext({ cwd, moduleId: "m" });
      expect(text).toContain("layers: ui < domain");
    });
  });

  test("a dependency without contract.ts reports none discovered in full mode", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: a\n    roots: [a]\n    requires: [b]\n  - id: b\n    roots: [b]\n",
      );
      await put(cwd, "a/index.ts", "export {};\n");
      await put(cwd, "b/index.ts", "export {};\n");
      await put(cwd, "b/contract.extra.ts", "export interface Hidden { hidden(): void; }\n");
      const text = await generateContext({ cwd, moduleId: "a", full: true });
      expect(text).toContain("- none discovered");
      expect(text).not.toContain("hidden()");
    });
  });

  test("unknown module ids are rejected", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: solo\n    roots: [solo]\n",
      );
      await expect(generateContext({ cwd, moduleId: "ghost" })).rejects.toThrow(/未知模块: ghost/);
    });
  });

  test("CONTRACT.md and module.ts are found in any of the module roots", async () => {
    await inTemp(async (cwd) => {
      await put(
        cwd,
        "architecture-policy.yaml",
        "version: 1\nmodules:\n  - id: multi\n    roots: [one, two]\n",
      );
      await put(cwd, "two/module.ts", "export const m = { requires: [] };\n");
      await put(cwd, "two/CONTRACT.md", "# Two root doc\n");
      await put(cwd, "two/contract.ts", "export interface Two { twoMethod(): void; }\n");
      const text = await generateContext({ cwd, moduleId: "multi", full: true });
      expect(text).toContain("- two/module.ts");
      expect(text).toContain("### two/CONTRACT.md");
      expect(text).toContain("### two/contract.ts");
    });
  });
});

// ---------------------------------------------------------------------------
// checkArchitecture integration over throwaway fixture repositories.
// ---------------------------------------------------------------------------

interface CheckFixtureOptions {
  policy: string;
  files?: Record<string, string>;
}

async function checkFixture(cwd: string, options: CheckFixtureOptions) {
  await put(cwd, "architecture-policy.yaml", options.policy);
  for (const [rel, content] of Object.entries(options.files ?? {})) {
    await put(cwd, rel, content);
  }
}

const TWO_MODULE_POLICY = `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
    requires: [beta]
    publicEntrypoints: [index.ts]
  - id: beta
    roots: [beta]
    managed: true
    publicEntrypoints: [index.ts]
`;

const TWO_MODULE_ARTIFACTS = {
  "alpha/module.ts": 'export const alpha = { requires: ["beta"] };\n',
  "alpha/CONTRACT.md": "# Alpha\n",
  "alpha/index.ts": "export const a = 1;\n",
  "beta/module.ts": "export const beta = { requires: [] };\n",
  "beta/CONTRACT.md": "# Beta\n",
  "beta/index.ts": "export const b = 1;\n",
};

describe("checkArchitecture basics", () => {
  test("a clean two-module fixture produces no violations", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, { policy: TWO_MODULE_POLICY, files: TWO_MODULE_ARTIFACTS });
      await expect(checkArchitecture({ cwd })).resolves.toEqual([]);
    });
  });

  test("missing policy paths and bad package entrypoints are global violations", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      await put(
        cwd,
        "packages/broken/package.json",
        JSON.stringify({
          name: "@scope/broken",
          exports: { ".": "./src/missing.ts" },
        }),
      );
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [alpha, gone]
    managed: true
    publicEntrypoints: [no-entry.ts]
exceptions:
  - id: ex
    rule: max-file-lines
    paths: [missing-exception.ts]
`,
        files: {
          "alpha/module.ts": "export const alpha = { requires: [] };\n",
          "alpha/CONTRACT.md": "# Alpha\n",
          "alpha/index.ts": "export const a = 1;\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      const missing = issues.filter((i) => i.rule === "missing-policy-path");
      expect(missing.map((i) => i.detail).sort()).toEqual([
        "alpha:publicEntrypoint:no-entry.ts",
        "alpha:root:gone",
        "ex:exception:missing-exception.ts",
      ]);
      expect(missing.every((i) => i.global)).toBe(true);
      const pkgIssues = issues.filter((i) => i.rule === "missing-package-entrypoint");
      expect(pkgIssues).toHaveLength(1);
      expect(pkgIssues[0]!.global).toBe(true);
      expect(pkgIssues[0]!.detail).toContain(`exports . -> "./src/missing.ts"`);
    });
  });

  test("expired exceptions are global violations; live ones are not", async () => {
    await inTemp(async (cwd) => {
      await put(cwd, "alpha.ts", "export {};\n");
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [.]
exceptions:
  - id: old-one
    rule: max-file-lines
    paths: [architecture-policy.yaml]
    expires: "2000-01-01"
  - id: future-one
    rule: max-file-lines
    paths: [architecture-policy.yaml]
    expires: "2999-01-01"
  - rule: disable-count
    paths: [architecture-policy.yaml]
    expires: "1999-12-31"
`,
        files: {},
      });
      const issues = await checkArchitecture({ cwd });
      const expired = issues.filter((i) => i.rule === "expired-exception");
      expect(expired.map((i) => i.detail).sort()).toEqual(["disable-count", "old-one"]);
      expect(expired.every((i) => i.global)).toBe(true);
      expect(expired[0]!.message).toContain("过期");
    });
  });

  test("managed modules missing module.ts/CONTRACT.md are reported; unmanaged are not", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: managed-mod
    roots: [managed]
    managed: true
  - id: legacy-mod
    roots: [legacy]
`,
        files: {
          "managed/index.ts": "export {};\n",
          "legacy/index.ts": "export {};\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      const missingArtifacts = issues.filter((i) => i.rule === "missing-module-artifact");
      expect(missingArtifacts.map((i) => i.detail).sort()).toEqual(["CONTRACT.md", "module.ts"]);
      expect(missingArtifacts.every((i) => i.module === "managed-mod")).toBe(true);
      expect(missingArtifacts.map((i) => i.file).sort()).toEqual([
        "managed/CONTRACT.md",
        "managed/module.ts",
      ]);
    });
  });

  test("manifest requires must mirror policy requires (unknown, manifest-only, policy-only)", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
    requires: [beta]
  - id: beta
    roots: [beta]
    managed: true
`,
        files: {
          "alpha/module.ts": 'export const alpha = { requires: ["ghost", "beta"] };\n',
          "alpha/CONTRACT.md": "# Alpha\n",
          "beta/module.ts": "export const beta = { requires: [] };\n",
          "beta/CONTRACT.md": "# Beta\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      const mismatch = issues.filter((i) => i.rule === "manifest-policy-mismatch");
      expect(mismatch).toHaveLength(1);
      expect(mismatch[0]!.detail).toContain("未知模块 ghost");
      expect(mismatch[0]!.detail).toContain("仅 module.ts 声明 ghost");

      // Policy-only side: manifest declares nothing, policy requires beta.
      await put(cwd, "alpha/module.ts", "export const alpha = { requires: [] };\n");
      const second = await checkArchitecture({ cwd });
      const secondMismatch = second.filter((i) => i.rule === "manifest-policy-mismatch");
      expect(secondMismatch).toHaveLength(1);
      expect(secondMismatch[0]!.detail).toContain("仅 policy 声明 beta");
    });
  });

  test("module.ts requires drive the dependency rule even when they diverge from policy", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
    publicEntrypoints: [index.ts]
  - id: beta
    roots: [beta]
    managed: true
    publicEntrypoints: [index.ts]
`,
        files: {
          "alpha/module.ts": 'export const alpha = { requires: ["beta"] };\n',
          "alpha/CONTRACT.md": "# Alpha\n",
          "alpha/index.ts": 'import { b } from "../beta/index.js";\nexport const a = b;\n',
          "beta/module.ts": "export const beta = { requires: [] };\n",
          "beta/CONTRACT.md": "# Beta\n",
          "beta/index.ts": "export const b = 1;\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      // Manifest says beta is required, so no module-dependency violation,
      // but the divergence itself is reported.
      expect(ruleList(issues)).not.toContain("module-dependency");
      expect(ruleList(issues)).toContain("manifest-policy-mismatch");
    });
  });
});

describe("checkArchitecture size and lint rules", () => {
  const SIZE_POLICY = `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
global:
  maxFileLines: 3
  maxContractLines: 2
  maxPublicMethods: 2
`;

  async function sizeFixture(cwd: string, files: Record<string, string>, extraPolicy = "") {
    await checkFixture(cwd, {
      policy: SIZE_POLICY + extraPolicy,
      files: {
        "alpha/module.ts": "export const alpha = { requires: [] };\n",
        "alpha/CONTRACT.md": "# Alpha\n",
        ...files,
      },
    });
  }

  test("files over the line limit are reported with the exact count; at-limit files pass", async () => {
    await inTemp(async (cwd) => {
      await sizeFixture(cwd, {
        "alpha/at.ts": "one\ntwo\nthree\n",
        "alpha/over.ts": "one\ntwo\nthree\nfour\n",
        "alpha/over-no-newline.ts": "one\ntwo\nthree\nfour",
      });
      const issues = await checkArchitecture({ cwd });
      const lineIssues = issues.filter((i) => i.rule === "max-file-lines");
      expect(lineIssues.map((i) => [i.file, i.detail]).sort()).toEqual([
        ["alpha/over-no-newline.ts", "4"],
        ["alpha/over.ts", "4"],
      ]);
    });
  });

  test("an exception suppresses max-file-lines for matching files", async () => {
    await inTemp(async (cwd) => {
      await sizeFixture(
        cwd,
        { "alpha/over.ts": "one\ntwo\nthree\nfour\n" },
        'exceptions:\n  - id: big\n    rule: max-file-lines\n    paths: ["alpha/over.ts"]\n',
      );
      const issues = await checkArchitecture({ cwd });
      expect(ruleList(issues)).not.toContain("max-file-lines");
    });
  });

  test("contracts over the contract line limit are reported (and exceptions do not apply)", async () => {
    await inTemp(async (cwd) => {
      await sizeFixture(
        cwd,
        {
          "alpha/contract.ts":
            "export interface A { a(): void; }\nexport interface B { b(): void; }\nexport interface C { c(): void; }\n",
          "alpha/plain.ts": "export const x = 1;\nexport const y = 2;\nexport const z = 3;\n",
        },
        'exceptions:\n  - id: big\n    rule: max-file-lines\n    paths: ["alpha/contract.ts"]\n',
      );
      const issues = await checkArchitecture({ cwd });
      const contractIssues = issues.filter((i) => i.rule === "max-contract-lines");
      expect(contractIssues).toHaveLength(1);
      expect(contractIssues[0]!.file).toBe("alpha/contract.ts");
      expect(contractIssues[0]!.detail).toBe("3");
      // The max-file-lines exception covers plain.ts? No: plain.ts is 3 lines
      // (at limit) and contract.ts is covered by the exception.
      expect(ruleList(issues)).not.toContain("max-file-lines");
    });
  });

  test("lint-disable comments are counted per line and can be excepted", async () => {
    await inTemp(async (cwd) => {
      // Exactly 3 lines (maxFileLines: 3 in SIZE_POLICY), each carrying a disable.
      await sizeFixture(cwd, {
        "alpha/linted.ts":
          "// eslint-disable-next-line\nconst a = 1; // oxlint-disable\n// eslint-disable",
      });
      const issues = await checkArchitecture({ cwd });
      const disable = issues.filter((i) => i.rule === "disable-count");
      expect(disable).toHaveLength(1);
      expect(disable[0]!.file).toBe("alpha/linted.ts");
      expect(disable[0]!.detail).toBe("3");
    });
  });

  test("contract public methods over the limit are reported; at-limit passes", async () => {
    await inTemp(async (cwd) => {
      await sizeFixture(cwd, {
        "alpha/contract.ts": "export interface Api { a(): void; b(): void; }\n",
        "alpha/big.ts": "export class Big { a() {} b() {} c() {} }\n",
      });
      let issues = await checkArchitecture({ cwd });
      expect(ruleList(issues)).not.toContain("max-public-methods");

      await put(
        cwd,
        "alpha/contract.ts",
        "export interface Api { a(): void; b(): void; c(): void; }\n",
      );
      issues = await checkArchitecture({ cwd });
      const methodIssues = issues.filter((i) => i.rule === "max-public-methods");
      expect(methodIssues).toHaveLength(1);
      expect(methodIssues[0]!.file).toBe("alpha/contract.ts");
      expect(methodIssues[0]!.detail).toBe("3");
    });
  });
});

describe("checkArchitecture module graph rules", () => {
  test("cross-module import without requires: module-dependency; deep import adds deep-import", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: TWO_MODULE_POLICY.replace("requires: [beta]", "requires: []"),
        files: {
          ...TWO_MODULE_ARTIFACTS,
          "alpha/index.ts":
            'import { b } from "../beta/index.js";\nimport { deep } from "../beta/internal.js";\nexport const a = [b, deep];\n',
          "alpha/module.ts": "export const alpha = { requires: [] };\n",
          "beta/internal.ts": "export const deep = 1;\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      const deps = issues.filter((i) => i.rule === "module-dependency");
      expect(deps).toHaveLength(2);
      const deep = issues.filter((i) => i.rule === "deep-import");
      expect(deep).toHaveLength(1);
      expect(deep[0]!.detail).toContain("beta/internal.ts");
    });
  });

  test("declared dependency through the public entrypoint is clean; deep path alone is not", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: TWO_MODULE_POLICY,
        files: {
          ...TWO_MODULE_ARTIFACTS,
          "alpha/index.ts": 'import { b } from "../beta/index.js";\nexport const a = b;\n',
        },
      });
      await expect(checkArchitecture({ cwd })).resolves.toEqual([]);

      await put(
        cwd,
        "alpha/index.ts",
        'import { deep } from "../beta/internal.js";\nexport const a = deep;\n',
      );
      await put(cwd, "beta/internal.ts", "export const deep = 1;\n");
      const issues = await checkArchitecture({ cwd });
      expect(ruleList(issues)).toContain("deep-import");
      expect(ruleList(issues)).not.toContain("module-dependency");
    });
  });

  test("forbidDeepImports=false allows internal cross-module imports", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `${TWO_MODULE_POLICY}global:\n  forbidDeepImports: false\n`,
        files: {
          ...TWO_MODULE_ARTIFACTS,
          "alpha/index.ts": 'import { deep } from "../beta/internal.js";\nexport const a = deep;\n',
          "beta/internal.ts": "export const deep = 1;\n",
        },
      });
      await expect(checkArchitecture({ cwd })).resolves.toEqual([]);
    });
  });

  test("a target module without public entrypoints is exempt from deep-import", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
    requires: [beta]
  - id: beta
    roots: [beta]
    managed: true
`,
        files: {
          "alpha/module.ts": 'export const alpha = { requires: ["beta"] };\n',
          "alpha/CONTRACT.md": "# Alpha\n",
          "alpha/index.ts": 'import { deep } from "../beta/internal.js";\nexport const a = deep;\n',
          "beta/module.ts": "export const beta = { requires: [] };\n",
          "beta/CONTRACT.md": "# Beta\n",
          "beta/internal.ts": "export const deep = 1;\n",
        },
      });
      await expect(checkArchitecture({ cwd })).resolves.toEqual([]);
    });
  });

  test("type-only cross-module imports still respect dependency and deep-import rules", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: TWO_MODULE_POLICY.replace("requires: [beta]", "requires: []"),
        files: {
          ...TWO_MODULE_ARTIFACTS,
          "alpha/index.ts":
            'import type { Deep } from "../beta/internal.js";\nexport type { Deep };\n',
          "alpha/module.ts": "export const alpha = { requires: [] };\n",
          "beta/internal.ts": "export type Deep = string;\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      expect(ruleList(issues)).toContain("module-dependency");
      expect(ruleList(issues)).toContain("deep-import");
    });
  });

  test("cycles are reported unless forbidCycles is off", async () => {
    await inTemp(async (cwd) => {
      const files = {
        ...TWO_MODULE_ARTIFACTS,
        "alpha/index.ts": 'import { b } from "../beta/index.js";\nexport const a = b;\n',
        "beta/index.ts": 'import { a } from "../alpha/index.js";\nexport const b = a;\n',
        "beta/module.ts": 'export const beta = { requires: ["alpha"] };\n',
      };
      const cyclicPolicy = `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
    requires: [beta]
    publicEntrypoints: [index.ts]
  - id: beta
    roots: [beta]
    managed: true
    requires: [alpha]
    publicEntrypoints: [index.ts]
`;
      await checkFixture(cwd, { policy: cyclicPolicy, files });
      let issues = await checkArchitecture({ cwd });
      expect(ruleList(issues)).toEqual(["cycle"]);
      expect(issues[0]!.global).toBe(true);

      await put(cwd, "architecture-policy.yaml", `${cyclicPolicy}global:\n  forbidCycles: false\n`);
      issues = await checkArchitecture({ cwd });
      expect(ruleList(issues)).not.toContain("cycle");
    });
  });
});

describe("checkArchitecture layer rules", () => {
  const LAYER_POLICY = `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
    layers: { domain: domain, app: app, ui: ui }
    layerOrder: [domain, app, ui]
`;

  const LAYER_FILES = {
    "alpha/module.ts": "export const alpha = { requires: [] };\n",
    "alpha/CONTRACT.md": "# Alpha\n",
  };

  test("domain layer cannot import IO/Node specifiers at runtime, but type-only is fine", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: LAYER_POLICY,
        files: {
          ...LAYER_FILES,
          "alpha/domain/model.ts": [
            `import { readFileSync } from "node:fs";`,
            `import path from "path";`,
            `import { app } from "electron";`,
            `import type { Stats } from "node:fs";`,
            `import { typestat } from "./types.js";`,
            `export const m = [readFileSync, path, app, typestat];`,
            `export type S = Stats;`,
            "",
          ].join("\n"),
          "alpha/domain/types.ts": "export const typestat = 1;\n",
          "alpha/app/service.ts": `import { readFileSync } from "node:fs";\nexport const s = readFileSync;\n`,
        },
      });
      const issues = await checkArchitecture({ cwd });
      const io = issues.filter((i) => i.rule === "domain-io" && i.file === "alpha/domain/model.ts");
      expect(io.map((i) => i.detail).sort()).toEqual(["electron", "node:fs", "path"]);
    });
  });

  test("domain layer runtime calls fetch/setTimeout/setInterval are reported once", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: LAYER_POLICY,
        files: {
          ...LAYER_FILES,
          "alpha/domain/logic.ts":
            "export function run() { setTimeout(() => fetch('/x')); setInterval(() => {}); }\n",
          "alpha/domain/commenty.ts": "// fetch( mentioned in a comment\nexport const c = 1;\n",
          "alpha/app/service.ts": "export function run() { setTimeout(() => {}); }\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      const io = issues.filter((i) => i.rule === "domain-io" && i.detail === "runtime-call");
      expect(io.map((i) => i.file).sort()).toEqual([
        "alpha/domain/commenty.ts",
        "alpha/domain/logic.ts",
      ]);
    });
  });

  test("lower layers must not depend on higher layers of the same module", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: LAYER_POLICY,
        files: {
          ...LAYER_FILES,
          "alpha/domain/model.ts":
            'import { view } from "../ui/view.js";\nexport const m = view;\n',
          "alpha/ui/view.ts": 'import { m } from "../domain/model2.js";\nexport const view = m;\n',
          "alpha/domain/model2.ts":
            'export const m = 1;\nimport { sibling } from "./sibling.js";\nexport const s = sibling;\n',
          "alpha/domain/sibling.ts": "export const sibling = 1;\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      const layerIssues = issues.filter((i) => i.rule === "layer-direction");
      expect(layerIssues).toHaveLength(1);
      expect(layerIssues[0]!.file).toBe("alpha/domain/model.ts");
      expect(layerIssues[0]!.detail).toContain("alpha/ui/view.ts");
    });
  });

  test("UI layer must not import service/repository implementations by path segment", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: LAYER_POLICY,
        files: {
          ...LAYER_FILES,
          "alpha/ui/view.ts": [
            `import { svc } from "../services/userService.js";`,
            `import { repo } from "../repository/userRepo.js";`,
            `import { helper } from "../myservices/helper.js";`,
            `export const v = [svc, repo, helper];`,
            "",
          ].join("\n"),
          "alpha/services/userService.ts": "export const svc = 1;\n",
          "alpha/repository/userRepo.ts": "export const repo = 1;\n",
          "alpha/myservices/helper.ts": "export const helper = 1;\n",
        },
      });
      const issues = await checkArchitecture({ cwd });
      const uiIssues = issues.filter((i) => i.rule === "ui-implementation-import");
      expect(uiIssues).toHaveLength(2);
      expect(uiIssues[0]!.file).toBe("alpha/ui/view.ts");
    });
  });
});

describe("checkArchitecture scope handling", () => {
  test("CONTRACT.md content is never treated as source", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
global:
  maxFileLines: 2
`,
        files: {
          "alpha/module.ts": "export const alpha = { requires: [] };\n",
          "alpha/index.ts": "export {};\n",
          "alpha/CONTRACT.md":
            '# Doc\nimport { x } from "node:fs";\nfetch(1);\n// eslint-disable\nmany\nmany\nmany\nlines\n',
        },
      });
      await expect(checkArchitecture({ cwd })).resolves.toEqual([]);
    });
  });

  test("unmanaged modules are skipped under managedOnly, examined when it is false", async () => {
    await inTemp(async (cwd) => {
      const build = async (managedOnly: boolean) => {
        await put(
          cwd,
          "architecture-policy.yaml",
          `version: 1
modules:
  - id: legacy
    roots: [legacy]
  - id: alpha
    roots: [alpha]
    managed: true
global:
  managedOnly: ${managedOnly}
  maxFileLines: 2
`,
        );
      };
      await put(cwd, "alpha/module.ts", "export const alpha = { requires: [] };\n");
      await put(cwd, "alpha/CONTRACT.md", "# Alpha\n");
      await put(cwd, "alpha/index.ts", "export {};\n");
      await put(cwd, "legacy/big.ts", "one\ntwo\nthree\n");
      await build(true);
      let issues = await checkArchitecture({ cwd });
      expect(ruleList(issues)).not.toContain("max-file-lines");

      await build(false);
      issues = await checkArchitecture({ cwd });
      const lineIssues = issues.filter((i) => i.rule === "max-file-lines");
      expect(lineIssues.map((i) => i.file)).toEqual(["legacy/big.ts"]);
    });
  });

  test("changed-files filtering keeps globals and reverse-dependent violations only", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [alpha]
    managed: true
  - id: beta
    roots: [beta]
    managed: true
global:
  maxFileLines: 2
`,
        files: {
          "alpha/module.ts": "export const alpha = { requires: [] };\n",
          "alpha/CONTRACT.md": "# Alpha\n",
          "alpha/uses-beta.ts": 'import { b } from "../beta/index.js";\nexport const u = b;\n',
          "alpha/big.ts": "one\ntwo\nthree\n",
          "beta/module.ts": "export const beta = { requires: [] };\n",
          "beta/CONTRACT.md": "# Beta\n",
          "beta/index.ts": "export const b = 1;\n",
        },
      });
      // Full run: alpha has a module-dependency violation (uses-beta does
      // not declare beta) and a max-file-lines violation (big.ts).
      const full = await checkArchitecture({ cwd });
      expect(full.some((i) => i.rule === "module-dependency")).toBe(true);
      expect(full.some((i) => i.rule === "max-file-lines")).toBe(true);

      // Nothing changed: all non-global violations are filtered out.
      await expect(checkArchitecture({ cwd, changedFiles: [] })).resolves.toEqual([]);

      // Changing beta/index.ts pulls in its importer alpha/uses-beta.ts
      // (reverse closure) but not the unrelated alpha/big.ts.
      const changedBeta = await checkArchitecture({ cwd, changedFiles: ["beta/index.ts"] });
      expect(changedBeta.map((i) => i.rule)).toContain("module-dependency");
      expect(changedBeta.map((i) => i.rule)).not.toContain("max-file-lines");

      // Changing the violating file itself keeps its violation.
      const changedBig = await checkArchitecture({ cwd, changedFiles: ["alpha/big.ts"] });
      expect(changedBig.map((i) => i.rule)).toEqual(["max-file-lines"]);
    });
  });

  test("deleted module artifacts anchor to the changed candidate path", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: alpha
    roots: [alpha, other]
    managed: true
`,
        files: {
          "alpha/index.ts": "export {};\n",
          "other/index.ts": "export {};\n",
        },
      });
      const issues = await checkArchitecture({
        cwd,
        changedFiles: ["other/module.ts"],
      });
      const missing = issues.filter(
        (i) => i.rule === "missing-module-artifact" && i.detail === "module.ts",
      );
      expect(missing).toHaveLength(1);
      expect(missing[0]!.file).toBe("other/module.ts");

      // Without a changed candidate, the first root is the anchor and the
      // violation is filtered out of an unrelated change set.
      const filtered = await checkArchitecture({ cwd, changedFiles: ["alpha/index.ts"] });
      expect(filtered.filter((i) => i.rule === "missing-module-artifact")).toEqual([]);
    });
  });

  test("browser-boundary violations surface through checkArchitecture and stay global", async () => {
    await inTemp(async (cwd) => {
      await checkFixture(cwd, {
        policy: `
version: 1
modules:
  - id: web
    roots: [web]
  - id: server
    roots: [server]
global:
  browserScopes: [web]
  nodeScopes: [server]
`,
        files: {
          "web/index.ts": 'import "node:fs";\nexport const w = 1;\n',
          "server/api.ts": "export const s = 1;\n",
        },
      });
      const issues = await checkArchitecture({ cwd, changedFiles: ["server/api.ts"] });
      const browser = issues.filter((i) => i.rule.startsWith("browser-"));
      expect(browser).toHaveLength(1);
      expect(browser[0]).toMatchObject({
        rule: "browser-node-import",
        file: "web/index.ts",
        detail: "node:fs",
        global: true,
      });
    });
  });
});
