import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";

export const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const noticeName =
  /(?:^|[._-])(?:licen[sc]es?|copying|notice|copyright|unlicense|third.party|ofl)(?:[._-]|$)/iu;

async function readPackageNotices(directory) {
  const files = [];
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (["node_modules", ".git", "test", "tests", "fixtures"].includes(entry.name)) continue;
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && noticeName.test(entry.name)) {
        const bytes = await readFile(full);
        if (bytes.includes(0) || bytes.length === 0) continue;
        files.push({ member: relative(directory, full).replaceAll("\\", "/"), bytes });
      } else if (entry.isFile() && /^readme(?:\.[^/]*)?$/iu.test(entry.name)) {
        const text = await readFile(full, "utf8");
        const match = /^(?:#{1,6}\s+licen[sc]e[^\n]*\n|licen[sc]e\s*\n[=-]+\n)/imu.exec(text);
        if (match) {
          const section = text.slice(match.index).split(/\n(?=#{1,6}\s)/u)[0];
          files.push({
            member: `${relative(directory, full).replaceAll("\\", "/")} (license section)`,
            bytes: Buffer.from(section),
          });
        }
      }
    }
  }
  await visit(directory);
  return files.sort((a, b) => a.member.localeCompare(b.member, "en"));
}

function matchesPlatform(constraint, host) {
  if (!constraint) return true;
  const values = typeof constraint === "string" ? [constraint] : constraint;
  return (
    !values.includes(`!${host}`) &&
    (values.includes(host) ||
      values.includes("any") ||
      values.every((value) => value.startsWith("!")))
  );
}

function hostLibc() {
  if (process.platform !== "linux") return null;
  return process.report.getReport().header.glibcVersionRuntime ? "glibc" : "musl";
}

const dependencyFields = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "devDependencies",
];
const packageSegments = /(?:@[^/]+\/)?[^/]+/gu;
const resolutionPattern = /^((?:@[^/]+\/)?[^@/]+)@(.+)$/u;
const npmVersion = /^\d+\.\d+\.\d+(?:[-+].*)?$/u;

function sameDependencies(first = {}, second = {}) {
  const entries = Object.entries(first);
  return (
    entries.length === Object.keys(second).length &&
    entries.every(([name, range]) => Object.hasOwn(second, name) && second[name] === range)
  );
}

export async function readWorkspaceProductionGraph(root) {
  root = await realpath(root);
  const lock = Bun.JSONC.parse(await readFile(join(root, "bun.lock"), "utf8"));
  if (lock.lockfileVersion !== 2 || !Object.hasOwn(lock.workspaces ?? {}, "") || !lock.packages) {
    throw new Error("Unsupported bun.lock format. Expected a Bun v2 text lockfile.");
  }

  const projects = [];
  const workspacePaths = new Map();
  for (const [workspacePath, manifest] of Object.entries(lock.workspaces)) {
    const path = join(root, workspacePath);
    const current = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
    if (
      current.name !== manifest.name ||
      dependencyFields.some((field) => !sameDependencies(current[field], manifest[field]))
    ) {
      throw new Error(
        `Workspace dependencies differ from bun.lock: ${workspacePath || "."}/package.json. Run bun install.`,
      );
    }
    projects.push({ name: manifest.name, path });
    workspacePaths.set(workspacePath, path);
  }

  const packages = new Map(Object.entries(lock.packages));
  const workspacePrefixes = new Map();
  for (const [workspacePath, info] of Object.entries(lock.workspaces)) {
    if (!workspacePath) continue;
    const linked = packages.get(info.name)?.[0] === `${info.name}@workspace:${workspacePath}`;
    workspacePrefixes.set(linked ? info.name : `./${info.name}`, {
      path: workspacePaths.get(workspacePath),
      info,
    });
  }
  const required = new Map();
  const slots = new Map();
  const visited = new Set();
  const libc = hostLibc();

  function findPackage(segments, alias) {
    // bun.lock uses package-name path segments (including scoped names), not workspace paths.
    for (let length = segments.length; length >= 0; length--) {
      const key = length ? `${segments.slice(0, length).join("/")}/${alias}` : alias;
      if (packages.has(key)) return key;
    }
  }

  function visitDependencies(segments, info) {
    const edges = { ...info.peerDependencies, ...info.dependencies, ...info.optionalDependencies };
    for (const alias of Object.keys(edges)) {
      const direct = Object.hasOwn(info.dependencies ?? {}, alias);
      const optional = Object.hasOwn(info.optionalDependencies ?? {}, alias);
      // Optional peers do not install a package: their provider must be reachable by another edge.
      if (!direct && !optional && info.optionalPeers?.includes(alias)) continue;
      if (optional && info.unresolved?.includes(alias)) continue;
      const key = findPackage(segments, alias);
      if (!key) {
        if (optional) continue;
        throw new Error(`Missing locked dependency: ${alias} (from ${segments.join("/") || "."})`);
      }
      visitPackage(key);
    }
  }

  function visitPackage(key) {
    if (visited.has(key)) return;
    visited.add(key);
    const [resolution, registryOrInfo, npmInfo] = packages.get(key);
    const [, name, version] = resolutionPattern.exec(resolution) ?? [];
    if (!name) throw new Error(`Invalid bun.lock package resolution: ${key}`);
    const segments = key.match(packageSegments);
    const workspaceLength = segments[0] === "." ? 2 : 1;
    const owner =
      segments.length > workspaceLength
        ? workspacePrefixes.get(segments.slice(0, workspaceLength).join("/"))
        : undefined;
    let directory = owner?.path ?? root;
    for (let index = owner ? workspaceLength : 0; index < segments.length; index++) {
      directory = join(directory, "node_modules", segments[index]);
    }

    if (version.startsWith("workspace:")) {
      const workspacePath = workspacePaths.get(version.slice("workspace:".length));
      if (!workspacePath) throw new Error(`Unknown bun.lock workspace: ${resolution}`);
      slots.set(directory, { name, workspacePath });
      return;
    }
    if (!npmVersion.test(version)) {
      throw new Error(`Unsupported bun.lock production package resolution: ${resolution}`);
    }
    const info = typeof registryOrInfo === "string" ? npmInfo : registryOrInfo;
    if (
      !matchesPlatform(info.os, process.platform) ||
      !matchesPlatform(info.cpu, process.arch) ||
      (libc && !matchesPlatform(info.libc, libc))
    ) {
      return;
    }
    const item = { name, version };
    slots.set(directory, item);
    required.set(resolution, item);
    visitDependencies(segments, info);
  }

  visitDependencies([], lock.workspaces[""]);
  for (const [prefix, { info }] of workspacePrefixes) {
    visitDependencies(prefix.match(packageSegments), info);
  }
  return { required, projects, slots };
}

export async function readInstalledProductionPackages(slots) {
  const installed = new Map();
  for (const [directory, { name, version, workspacePath }] of slots) {
    const key = workspacePath ? name : `${name}@${version}`;
    let entry;
    try {
      if (workspacePath) {
        if ((await realpath(directory)) === workspacePath) continue;
      } else {
        const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
        if (pkg.name === name && pkg.version === version) entry = { pkg, directory };
      }
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
    if (!entry) {
      throw new Error(
        `Missing installed dependency: ${key} at ${directory}. Run bun install --frozen-lockfile.`,
      );
    }
    if (!installed.has(key)) installed.set(key, entry);
  }
  return installed;
}

export async function scanInstalledPackages(root, projects) {
  // Include development packages as well as production packages, deduping linked trees.
  const installed = new Map();
  const visited = new Set();
  async function scanNodeModules(directory) {
    let actual;
    try {
      actual = await realpath(directory);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    if (visited.has(actual)) return;
    visited.add(actual);
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(directory, entry.name);
      if (entry.name.startsWith("@")) {
        for (const scoped of await readdir(path)) await scanPackage(join(path, scoped));
      } else await scanPackage(path);
    }
  }
  async function scanPackage(directory) {
    let pkg;
    try {
      pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return;
      throw error;
    }
    if (pkg.name && pkg.version) installed.set(`${pkg.name}@${pkg.version}`, { pkg, directory });
    await scanNodeModules(join(directory, "node_modules"));
  }
  for (const project of projects) await scanNodeModules(join(project.path, "node_modules"));
  await scanNodeModules(join(root, "node_modules"));
  return installed;
}

export async function collectNpmNotices(root, overrides) {
  root = await realpath(root);
  const { required, projects, slots } = await readWorkspaceProductionGraph(root);
  const installed = await readInstalledProductionPackages(slots);
  const packages = [];
  for (const [key, item] of [...required].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const { pkg, directory } = installed.get(key);
    const notices = await readPackageNotices(directory);
    const override = overrides.find((record) => record.package === key);
    if (override?.file) {
      const bytes = await readFile(join(root, override.file));
      if (hashBytes(bytes) !== override.sha256) throw new Error(`Changed upstream notice: ${key}`);
      notices.push({ member: override.source, bytes });
    }
    packages.push({
      ...item,
      license:
        pkg.license ??
        pkg.licenses?.map((item) => (typeof item === "string" ? item : item.type)).join(" OR ") ??
        override?.license ??
        "(not declared)",
      repository: typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url,
      notices,
    });
  }
  return {
    packages,
    workspaceManifests: projects.map((project) =>
      relative(root, join(project.path, "package.json")).replaceAll("\\", "/"),
    ),
  };
}
