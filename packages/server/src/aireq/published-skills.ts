import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SkillSummary } from "@zcode/shared";
import { AIREQ_BACKEND } from "./backend.js";
import { businessRule } from "./errors.js";
import { readProjectSettings } from "./project-settings.js";
import type { ProductionStore } from "./production-store.js";

export function productionSkillRoots(store: ProductionStore, workspacePath?: string) {
  const roots = [
    {
      logicalPath: AIREQ_BACKEND.userSkillsDirectory,
      directory: join(store.root, "skills", "shared"),
    },
  ];
  for (const project of readProjectSettings().projects) {
    if (workspacePath !== undefined && workspacePath !== project.root) continue;
    roots.push({
      logicalPath: project.root + "/.omp/skills",
      directory: join(store.root, "projects", project.id, ".omp", "skills"),
    });
  }
  return roots;
}

/** Read-only boundary for published skill directories on the server-owned volume. */
function directoryPath(root: string, path: string): string | undefined {
  const tail = relative(resolve(root), path);
  if (tail === ".." || tail.startsWith(".." + sep) || isAbsolute(tail))
    throw businessRule("技能目录超出部署范围。");
  let directory = realpathSync(root);
  for (const component of tail.split(sep).filter(Boolean)) {
    directory = join(directory, component);
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw businessRule("技能目录必须位于当前部署的数据目录内。");
  }
  return directory;
}

export function skillMetadata(body: string, expectedName: string) {
  const frontmatter = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1];
  let parsed: unknown;
  try {
    if (frontmatter !== undefined) parsed = Bun.YAML.parse(frontmatter);
  } catch {
    throw businessRule("SKILL.md 的 YAML 元数据无效。");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("name" in parsed) ||
    parsed.name !== expectedName ||
    !("description" in parsed) ||
    typeof parsed.description !== "string" ||
    !parsed.description.trim()
  ) {
    throw businessRule("SKILL.md 须包含与候选标识相同的 name 和非空 description。");
  }
  return { name: expectedName, description: parsed.description.trim() };
}

export function readPublishedSkills(
  store: ProductionStore,
  workspacePath?: string,
): SkillSummary[] {
  const roots = productionSkillRoots(store, workspacePath ?? "");
  const skills: SkillSummary[] = [];
  for (const root of roots) {
    const directory = directoryPath(store.root, root.directory);
    if (!directory) continue;
    for (const child of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (!child.isDirectory() || child.name.startsWith(".")) continue;
      const main = join(directory, child.name, "SKILL.md");
      if (!lstatSync(main, { throwIfNoEntry: false })?.isFile()) continue;
      const body = readFileSync(main, "utf8");
      const { name, description } = skillMetadata(body, child.name);
      const logical = root.logicalPath + "/" + name;
      skills.push({
        id: "skill:" + logical,
        name,
        description,
        body,
        path: logical + "/SKILL.md",
        scope: root.logicalPath === AIREQ_BACKEND.userSkillsDirectory ? "user" : "workspace",
        enabled: true,
      });
    }
  }
  return skills;
}

