import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type * as NodeUrl from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import {
  collectNpmNotices,
  readWorkspaceProductionGraph,
  scanInstalledPackages,
} from "../../../scripts/third-party-npm.mjs";

const boundary = vi.hoisted(() => ({ cliPath: "" }));

vi.mock("node:url", async (load) => {
  const actual = await load<typeof NodeUrl>();
  return {
    ...actual,
    fileURLToPath(url: string | URL) {
      if (new URL(url).pathname.endsWith("/scripts/licenses.mjs")) {
        if (!boundary.cliPath) throw new Error("License CLI needs an isolated workspace");
        return boundary.cliPath;
      }
      return actual.fileURLToPath(url);
    },
  };
});

type Workspace = {
  name: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
type LockPackages = Record<string, unknown[]>;
const npm = (name: string, version = "1.0.0", info = {}) => [`${name}@${version}`, "", info, ""];
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const noticeFile = "THIRD-PARTY-NOTICES.md";
const inventoryFile = "third-party/inventory.json";
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "zcode-license-workspace-")));
  boundary.cliPath = join(root, "scripts", "licenses.mjs");
});

afterEach(async () => {
  boundary.cliPath = "";
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function put(file: string, bytes: string | Buffer) {
  const target = join(root, file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}

function manifest(directory: string, pkg: Record<string, unknown>) {
  return put(`${directory}/package.json`, JSON.stringify(pkg));
}

function install(name: string, fields: Record<string, unknown> = {}, modules = "node_modules") {
  return manifest(`${modules}/${name}`, { version: "1.0.0", name, ...fields });
}

async function seedLock(workspaces: Record<string, Workspace>, packages: LockPackages) {
  for (const [directory, workspace] of Object.entries(workspaces)) {
    await manifest(directory, workspace);
  }
  const lock = JSON.stringify({ lockfileVersion: 2, workspaces, packages }, null, 2);
  await put("bun.lock", lock.replace(/\n}$/, ",\n}\n").replaceAll("\n", "\r\n"));
}

async function seedWorkspace(dependencies: Record<string, string> = {}) {
  await seedLock(
    { "": { name: "root" }, "apps/web": { name: "web", dependencies } },
    {
      web: ["web@workspace:apps/web"],
      ...Object.fromEntries(
        Object.entries(dependencies).map(([name, version]) => [name, npm(name, version)]),
      ),
    },
  );
}

async function seedNoticeInputs() {
  await put("bunfig.toml", '[install]\nlinker = "hoisted"\n');
  await put("third-party/npm-overrides.json", "[]\n");
  await put("third-party/copied-components.json", "[]\n");
  await put("scripts/license-texts/Apache-2.0.txt", "Apache 2.0 fixture text\n");
}

class CommandExit extends Error {
  constructor(readonly status: number | string | null | undefined) {
    super(`licenses exited (${status})`);
  }
}

async function runCli(command?: string) {
  const argv = process.argv;
  process.argv = [process.execPath, boundary.cliPath, ...(command === undefined ? [] : [command])];
  const exit = vi.spyOn(process, "exit").mockImplementation((status) => {
    throw new CommandExit(status);
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.resetModules();
    let status = 0;
    try {
      // The CLI runs at module load, after its argv and workspace have been isolated.
      await import("../../../scripts/licenses.mjs");
    } catch (error) {
      if (!(error instanceof CommandExit)) throw error;
      status = Number(error.status);
    }
    return {
      status,
      stdout: log.mock.calls.flat().join("\n"),
      stderr: errorLog.mock.calls.flat().join("\n"),
    };
  } finally {
    process.argv = argv;
    exit.mockRestore();
    log.mockRestore();
    errorLog.mockRestore();
  }
}

it("walks root and workspace production edges through Bun's hoisted and scoped nested slots", async () => {
  const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  const libc = report.header.glibcVersionRuntime ? "glibc" : "musl";
  await seedLock(
    {
      "": {
        name: "root",
        dependencies: { "root-prod": "*" },
        devDependencies: { "dev-only": "*" },
      },
      "apps/web": {
        name: "@app/web",
        dependencies: { alpha: "npm:@resolved/foo@1.0.0", nested: "2.0.0" },
        optionalDependencies: {
          "host-platform": "*",
          "foreign-os": "*",
          "foreign-cpu": "*",
          "native-libc": "*",
          "other-libc": "*",
          "denied-host": "*",
          "allowed-host": "*",
        },
      },
      "apps/backend": { name: "backend", dependencies: { nested: "1.0.0" } },
    },
    {
      "@app/web": ["@app/web@workspace:apps/web"],
      backend: ["backend@workspace:apps/backend"],
      "@app/web/nested": npm("nested", "2.0.0", { dependencies: { child: "*" } }),
      "@app/web/child": npm("child", "3.0.0", { dependencies: { nested: "*" } }),
      "root-prod": npm("root-prod"),
      "dev-only": npm("dev-only"),
      nested: npm("nested"),
      alpha: npm("@resolved/foo", "1.0.0", {
        peerDependencies: { "auto-peer": "*", "dev-only": "*" },
        optionalPeers: ["dev-only"],
      }),
      "auto-peer": npm("auto-peer"),
      "host-platform": npm("host-platform", "1.0.0", { os: process.platform, cpu: process.arch }),
      "foreign-os": npm("foreign-os", "1.0.0", {
        os: "none",
        dependencies: { "not-shipped": "*" },
      }),
      "not-shipped": npm("not-shipped"),
      "foreign-cpu": npm("foreign-cpu", "1.0.0", { cpu: "none" }),
      "native-libc": npm("native-libc", "1.0.0", { libc }),
      "other-libc": npm("other-libc", "1.0.0", { libc: libc === "musl" ? "glibc" : "musl" }),
      "denied-host": npm("denied-host", "1.0.0", { os: [`!${process.platform}`] }),
      "allowed-host": npm("allowed-host", "1.0.0", {
        os: [`!${process.platform === "win32" ? "linux" : "win32"}`],
      }),
    },
  );

  const { required } = await readWorkspaceProductionGraph(root);
  expect([...required.keys()].sort()).toEqual([
    "@resolved/foo@1.0.0",
    "allowed-host@1.0.0",
    "auto-peer@1.0.0",
    "child@3.0.0",
    "host-platform@1.0.0",
    "native-libc@1.0.0",
    "nested@1.0.0",
    "nested@2.0.0",
    ...(process.platform === "linux" ? [] : ["other-libc@1.0.0"]),
    "root-prod@1.0.0",
  ]);
});

it("rejects an incomplete lock rather than quietly dropping a required transitive dependency", async () => {
  await seedLock(
    { "": { name: "root", dependencies: { alpha: "*" } } },
    {
      alpha: npm("alpha", "1.0.0", { dependencies: { missing: "*" } }),
    },
  );
  await expect(readWorkspaceProductionGraph(root)).rejects.toThrow(
    "Missing locked dependency: missing (from alpha)",
  );
});

it("follows a linked scoped installation once even when its dependencies link back to the module tree", async () => {
  await install("@scope/shared", { license: "ISC" }, "store");
  await mkdir(join(root, "node_modules/@scope"), { recursive: true });
  const storeEntry = join(root, "store/@scope/shared");
  const type = process.platform === "win32" ? "junction" : "dir";
  await symlink(storeEntry, join(root, "node_modules/@scope/shared"), type);
  await symlink(join(root, "node_modules"), join(storeEntry, "node_modules"), type);
  await put("node_modules/loose-file", "not an installed package\n");
  await mkdir(join(root, "node_modules/no-manifest"));

  const scanned = await scanInstalledPackages(root, []);
  expect([...scanned.keys()]).toEqual(["@scope/shared@1.0.0"]);
  expect(scanned.get("@scope/shared@1.0.0")?.pkg.license).toBe("ISC");
});

it("collects only production notice evidence, including README sections and checksum-pinned overrides", async () => {
  await seedWorkspace({ alpha: "1.0.0", beta: "1.0.0", gamma: "1.0.0", omega: "1.0.0" });
  await install("alpha", {
    license: "MIT",
    licenses: ["wrong"],
    repository: { url: "https://example.test/alpha" },
  });
  await install("beta", {
    licenses: ["ISC", { type: "Apache-2.0" }],
    repository: "https://example.test/beta",
  });
  await install("gamma");
  await install("omega");
  await install("dev-only", { license: "GPL-3.0" });
  await put("node_modules/alpha/dist/LICENSE.md", "Primary terms\r\n");
  await put(
    "node_modules/alpha/README.md",
    "# Project\nIntroduction\n## License\nREADME terms\n## API\nNot evidence\n",
  );
  await put(
    "node_modules/beta/README",
    "About\n\nLicence\n=======\nUnderline terms\n# API\nNot evidence\n",
  );
  await put("node_modules/beta/license-preview.bin", Buffer.from([1, 0, 2]));
  await put("node_modules/beta/empty-notice", "");
  await put("node_modules/gamma/tests/LICENSE", "Not distributed evidence\n");
  await put("node_modules/gamma/node_modules/unrelated/LICENSE", "Not gamma's evidence\n");
  const evidence = "Reviewed terms\r\n";
  await put("third-party/gamma.txt", evidence);
  const override = {
    package: "gamma@1.0.0",
    file: "third-party/gamma.txt",
    sha256: sha(evidence),
    source: "Reviewed publisher terms",
    license: "MIT-0",
  };

  const result = await collectNpmNotices(root, [override]);
  expect(result.workspaceManifests).toEqual(["package.json", "apps/web/package.json"]);
  expect(result.packages).toEqual([
    {
      name: "alpha",
      version: "1.0.0",
      license: "MIT",
      repository: "https://example.test/alpha",
      notices: [
        { member: "dist/LICENSE.md", bytes: Buffer.from("Primary terms\r\n") },
        { member: "README.md (license section)", bytes: Buffer.from("## License\nREADME terms") },
      ],
    },
    {
      name: "beta",
      version: "1.0.0",
      license: "ISC OR Apache-2.0",
      repository: "https://example.test/beta",
      notices: [
        {
          member: "README (license section)",
          bytes: Buffer.from("Licence\n=======\nUnderline terms"),
        },
      ],
    },
    {
      name: "gamma",
      version: "1.0.0",
      license: "MIT-0",
      notices: [{ member: override.source, bytes: Buffer.from(evidence) }],
    },
    { name: "omega", version: "1.0.0", license: "(not declared)", notices: [] },
  ]);
  await put(override.file, evidence.replaceAll("\r\n", "\n"));
  await expect(collectNpmNotices(root, [override])).rejects.toThrow(
    "Changed upstream notice: gamma@1.0.0",
  );
});

it("generates verifiable notices and an exact inventory, and refuses a stale workspace manifest on check", async () => {
  await seedWorkspace({ good: "1.0.0", shared: "1.0.0" });
  await seedNoticeInputs();
  await install("good", { license: ["MPL-2.0", { type: " MIT " }] });
  await install("shared", { license: "(MIT AND Apache-2.0)" });
  await install("lightningcss", { license: "MPL-2.0" });
  await install("some-react-doctor", { license: "SEE LICENSE IN LICENSE" });
  await install("buffers", { version: "0.1.1" });
  await install("chainsaw", { version: "0.1.0", license: "MIT/X11" });
  await install("khroma");
  await install("web", { license: "UNLICENSED" });
  const terms = "Copyright original publisher\r\nFixture license text\r\n";
  await put("node_modules/good/LICENSE", terms);
  await put("node_modules/shared/COPYING", terms);
  await put("third-party/npm-evidence.txt", terms);
  const override = {
    package: "good@1.0.0",
    file: "third-party/npm-evidence.txt",
    sha256: sha(terms),
    source: "publisher metadata and standard terms",
    evidenceKind: "publisher-metadata",
  };
  await put("third-party/npm-overrides.json", JSON.stringify([override]));
  const source = "// Modified by ZCode: adapted for test\r\n";
  await put("copied/component.js", source);
  await put("copied/nested/original.js", "export const unchanged = true;\n");
  await put("third-party/copied.txt", terms);
  await put(
    "third-party/copied-components.json",
    JSON.stringify([
      {
        id: "copied-example",
        license: "MIT",
        roots: ["copied"],
        modifiedFiles: ["copied/component.js"],
        file: "third-party/copied.txt",
        sha256: sha(terms),
        source: "upstream LICENSE",
      },
    ]),
  );
  await put(
    "package.json",
    JSON.stringify({ name: "root", patchedDependencies: { "good@1.0.0": "patches/good.patch" } }),
  );
  const patch = "fixture patch\n";
  await put("patches/good.patch", patch);

  const generated = await runCli();
  expect(generated).toMatchObject({
    status: 0,
    stderr: "",
    stdout: expect.stringContaining("2 package versions, 1 copied components"),
  });
  const notices = await readFile(join(root, noticeFile), "utf8");
  const inventory = JSON.parse(await readFile(join(root, inventoryFile), "utf8"));
  expect(notices.match(/Copyright original publisher/g)).toHaveLength(1);
  expect(notices).toContain("- good@1.0.0: LICENSE");
  expect(notices).toContain("- shared@1.0.0: COPYING");
  expect(notices).toContain("- copied-example: upstream LICENSE");
  expect(notices).toContain("- good@1.0.0: publisher metadata and standard terms");
  expect(notices).not.toContain("lightningcss");
  expect(inventory).toMatchObject({
    noticesSha256: sha(notices),
    packages: [
      {
        name: "good",
        notices: [
          { member: "LICENSE", sha256: sha(terms) },
          { member: override.source, sha256: sha(terms) },
        ],
      },
      { name: "shared", notices: [{ member: "COPYING", sha256: sha(terms) }] },
    ],
    copied: [
      {
        id: "copied-example",
        files: [
          { file: "copied/component.js", sha256: sha(source) },
          { file: "copied/nested/original.js", sha256: sha("export const unchanged = true;\n") },
        ],
      },
    ],
    patches: [{ package: "good@1.0.0", file: "patches/good.patch", sha256: sha(patch) }],
    exceptions: [override],
    inputs: { "copied/component.js": sha(source.replaceAll("\r\n", "\n")) },
  });
  expect(await runCli("check")).toMatchObject({
    status: 0,
    stderr: "",
    stdout: expect.stringContaining("7 个实装包（构建依赖复核 1 项）"),
  });

  await manifest("apps/web", {
    name: "web",
    version: "2.0.0",
    dependencies: { good: "1.0.0", shared: "1.0.0" },
  });
  await expect(runCli("check")).rejects.toThrow("Third-party input changed: apps/web/package.json");
  await expect(readFile(join(root, noticeFile), "utf8")).resolves.toBe(notices);
});

it("reports blocked production and development licenses without applying a build exemption to production", async () => {
  await seedLock(
    { "": { name: "root" }, "apps/web": { name: "web", dependencies: { carrier: "1.0.0" } } },
    {
      web: ["web@workspace:apps/web"],
      carrier: npm("carrier", "1.0.0", { dependencies: { lightningcss: "2.0.0" } }),
      "carrier/lightningcss": npm("lightningcss", "2.0.0"),
      lightningcss: npm("lightningcss"),
    },
  );
  await install("lightningcss", { license: "MPL-2.0" });
  await install("carrier", { license: "MIT" });
  await install(
    "lightningcss",
    { version: "2.0.0", license: "EPL-2.0" },
    "node_modules/carrier/node_modules",
  );
  const blocked = [
    ["agpl", "AGPL-3.0-only", "red-agpl"],
    ["gpl", "GPL-3.0-only", "red-gpl"],
    ["lgpl", "LGPL-3.0-only", "yellow-lgpl"],
    ["semiopen", "BUSL-1.1", "red-semiopen"],
    ["noncommercial", "CC-BY-NC-4.0", "red-nc"],
    ["sharealike", "CC-BY-SA-4.0", "yellow-cc"],
    ["unresolved", "See Licence In NOTICE", "unresolved"],
    ["missing", " ", "missing"],
  ] as const;
  for (const [name, license] of blocked) await install(name, { license });
  await install("chainsaw", { version: "0.1.1", license: "MIT/X11" });
  const result = await runCli("check");
  expect(result).toMatchObject({ status: 1, stdout: "" });
  expect(result.stderr).toContain("10 个包超出 allowlist");
  for (const [name, license, bucket] of blocked)
    expect(result.stderr).toContain(`[${bucket}] ${name}@1.0.0 → ${license.trim()}`);
  expect(result.stderr).toContain("[review] chainsaw@0.1.1 → MIT/X11");
  expect(result.stderr).toContain("[yellow-weak] lightningcss@2.0.0 → EPL-2.0");
  expect(result.stderr).not.toContain("lightningcss@1.0.0");
});

it("returns usage for an unknown single command without altering a published notice", async () => {
  await seedWorkspace();
  await put(noticeFile, "Existing notice\n");
  expect(await runCli("unknown")).toMatchObject({
    status: 2,
    stderr: expect.stringContaining("bun scripts/licenses.mjs [notices|check]"),
  });
  await expect(readFile(join(root, noticeFile), "utf8")).resolves.toBe("Existing notice\n");
});

it.each([
  ["changed license", "Changed copied-source license: example"],
  ["missing license", "Missing copied-source license: example: third-party/source.txt"],
  ["missing path", "Missing copied component path: example: copied"],
  ["missing local notice", "Missing file-local modification notice: copied/example.js"],
  ["outside roots", "Modified source outside copied roots: outside.js"],
  ["stale override", "Stale npm notice override: retired@1.0.0"],
  ["wrong installed version", "Missing installed dependency: exact@2.0.0"],
] as const)(
  "rejects %s without replacing either previously published artifact",
  async (defect, diagnostic) => {
    if (defect === "wrong installed version") {
      await seedWorkspace({ exact: "2.0.0" });
      await install("exact", { license: "MIT" });
    } else {
      await seedWorkspace();
    }
    await seedNoticeInputs();
    await put(noticeFile, "Previous notices\n");
    await put(inventoryFile, "Previous inventory\n");
    if (defect !== "missing license") await put("third-party/source.txt", "Pinned terms\n");
    if (defect !== "missing path") await put("copied/example.js", "export const example = 1;\n");
    await put(
      "third-party/copied-components.json",
      JSON.stringify([
        {
          id: "example",
          roots: ["copied"],
          file: "third-party/source.txt",
          source: "publisher license",
          sha256: sha(defect === "changed license" ? "different bytes" : "Pinned terms\n"),
          modifiedFiles: [defect === "outside roots" ? "outside.js" : "copied/example.js"],
        },
      ]),
    );
    if (defect === "stale override")
      await put(
        "third-party/npm-overrides.json",
        JSON.stringify([{ package: "retired@1.0.0", license: "MIT" }]),
      );

    await expect(runCli("notices")).rejects.toThrow(diagnostic);
    await expect(readFile(join(root, noticeFile), "utf8")).resolves.toBe("Previous notices\n");
    await expect(readFile(join(root, inventoryFile), "utf8")).resolves.toBe("Previous inventory\n");
  },
);
