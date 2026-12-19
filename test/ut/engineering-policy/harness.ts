import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// The architecture tooling under test is plain .mjs; with allowJs the
// imports below carry their inferred types, and the shared shapes used by
// the tests are derived from those inferred signatures instead of being
// redeclared by hand.
import * as policyMod from "../../../scripts/architecture/policy.mjs";
import * as resolverMod from "../../../scripts/architecture/resolver.mjs";
import * as violationsMod from "../../../scripts/architecture/violations.mjs";
import * as browserMod from "../../../scripts/architecture/browser-boundary.mjs";
import * as packageEntriesMod from "../../../scripts/architecture/package-entrypoints.mjs";
import * as contextMod from "../../../scripts/architecture/context.mjs";
import * as gitBaseMod from "../../../scripts/architecture/git-base.mjs";
import * as indexMod from "../../../scripts/architecture/index.mjs";

export type ArchPolicy = Awaited<ReturnType<typeof policyMod.loadPolicy>>;
export type ArchModule = ArchPolicy["modules"][number];
export type ArchGlobal = ArchPolicy["global"];
export type ArchException = ArchPolicy["exceptions"][number];
export type Workspace = Awaited<ReturnType<typeof resolverMod.loadWorkspace>>;
export type WorkspacePackage = Workspace["packages"][number];
export type Violation = Awaited<ReturnType<typeof indexMod.checkArchitecture>>[number];
export type Declaration = ReturnType<typeof policyMod.importDeclarationsOf>[number];

export const {
  posix,
  layerForFile,
  publicEntrypointMatches,
  manifestRequires,
  countPublicMethods,
  loadPolicy,
  findMissingPolicyPaths,
  moduleForFile,
  discoverFiles,
  importDeclarationsOf,
  importsOf,
  isException,
} = policyMod;
export const { loadWorkspace } = resolverMod;
export const { cycleViolations } = violationsMod;
export const { browserBoundaryViolations } = browserMod;
export const { findMissingPackageEntrypoints } = packageEntriesMod;
export const { generateContext } = contextMod;
export const { changedFilesFromGit } = gitBaseMod;

// A few .mjs exports default their parameters to null / destructure options,
// which allowJs inference narrows to `null`-only parameter types that reject
// every real caller. Those functions keep a narrow signature here (return
// types still derived by inference where applicable); the runtime values
// are the real implementations, not stand-ins.
type ResolveSpecifierFn = (
  from: string,
  specifier: string,
  knownFiles: Set<string>,
  workspace?: Workspace | null,
  conditions?: string[] | null,
) => string | null;
export const resolveSpecifier: ResolveSpecifierFn =
  resolverMod.resolveSpecifier as unknown as ResolveSpecifierFn;
export const resolveImport: (
  from: string,
  specifier: string,
  knownFiles: Set<string>,
  workspace?: Workspace | null,
) => string | null = policyMod.resolveImport as unknown as ResolveSpecifierFn;
export const targetsOf: (value: unknown, conditions?: string[] | null) => string[] =
  resolverMod.targetsOf as unknown as (value: unknown, conditions?: string[] | null) => string[];
export const mappedImportTargets: (
  from: string,
  specifier: string,
  workspace: Workspace | null,
  conditions?: string[] | null,
) => string[] = resolverMod.mappedImportTargets as unknown as (
  from: string,
  specifier: string,
  workspace: Workspace | null,
  conditions?: string[] | null,
) => string[];
export const violation: (options: {
  rule: string;
  file: string;
  detail?: unknown;
  message: string;
  module?: { id: string } | null;
  global?: boolean;
  cwd?: string;
}) => Violation = violationsMod.violation as unknown as (options: {
  rule: string;
  file: string;
  detail?: unknown;
  message: string;
  module?: { id: string } | null;
  global?: boolean;
  cwd?: string;
}) => Violation;
export const checkArchitecture: (options?: {
  cwd?: string;
  changedFiles?: string[] | null;
}) => Promise<Violation[]> = indexMod.checkArchitecture as unknown as (options?: {
  cwd?: string;
  changedFiles?: string[] | null;
}) => Promise<Violation[]>;
export const resolveDiffBase: (
  cwd?: string,
  options?: { explicit?: string | null; env?: Record<string, string | undefined> },
) => Promise<{ base: string; label: string }> = gitBaseMod.resolveDiffBase as unknown as (
  cwd?: string,
  options?: { explicit?: string | null; env?: Record<string, string | undefined> },
) => Promise<{ base: string; label: string }>;

/** Run `fn` inside a fresh temp directory that is always removed afterwards. */
export async function inTemp<T>(fn: (cwd: string) => Promise<T>): Promise<T> {
  const cwd = await mkdtemp(path.join(tmpdir(), "arch-policy-"));
  try {
    return await fn(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** Write `content` to `rel` under `root`, creating parent directories. */
export async function put(root: string, rel: string, content: string): Promise<string> {
  const target = path.join(root, rel);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
}

export function makeModule(overrides: Partial<ArchModule> & Pick<ArchModule, "id">): ArchModule {
  return {
    roots: [],
    managed: false,
    requires: [],
    publicEntrypoints: [],
    layers: {},
    layerOrder: [],
    owner: null,
    ...overrides,
  };
}

export function makeGlobal(overrides: Partial<ArchGlobal> = {}): ArchGlobal {
  return {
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
    ...overrides,
  };
}

export function makePolicy(
  modules: ArchModule[],
  globalOverrides: Partial<ArchGlobal> = {},
  exceptions: ArchException[] = [],
): ArchPolicy {
  return { version: 1, modules, global: makeGlobal(globalOverrides), exceptions };
}

export function makeWorkspace(cwd: string, packages: WorkspacePackage[]): Workspace {
  const sorted = [...packages].sort((a, b) => b.dir.length - a.dir.length);
  const byName = new Map<string, WorkspacePackage>();
  for (const pkg of sorted) if (pkg.name) byName.set(pkg.name, pkg);
  return { cwd, packages: sorted, byName };
}

export function makePackage(
  overrides: Partial<WorkspacePackage> & Pick<WorkspacePackage, "dir">,
): WorkspacePackage {
  return {
    name: null,
    exports: null,
    imports: null,
    main: null,
    paths: null,
    pathsBase: overrides.dir,
    ...overrides,
  };
}

/** Initialize a throwaway git repository (on branch `main`) inside `cwd`. */
export function gitInit(cwd: string): void {
  const git = (args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git(["init", "--quiet", "--template="]);
  git(["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(["config", "user.name", "Fixture"]);
  git(["config", "user.email", "fixture@example.invalid"]);
  git(["config", "commit.gpgsign", "false"]);
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export function gitCommitAll(cwd: string, message = "fixture"): string {
  git(cwd, "add", "-A");
  git(cwd, "commit", "--quiet", "--no-gpg-sign", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}
