import type { AIReqObjectRef } from "@zcode/services/aireq";
import { createServiceLogger, diagnosticError, type DiagnosticError } from "@zcode/services/logger";
import { businessRule } from "./errors.js";
import { mergeSourceRequirement, type AIReqCatalogue } from "./catalogue-source.js";
import {
  readCloudDragonProjects,
  readCloudDragonRequirements,
  type AIReqCloudDomain,
  type CloudDragonProject,
  type CloudDragonRequirement,
} from "./clouddragon.js";
import { productionStore, type ProductionStore } from "./production-store.js";
import { projectSettingsForSource, readProjectSetting, syncProjectNames } from "./project-settings.js";
import type { WorkflowState } from "./workflow-state.js";

type CatalogueRead = { catalogue: AIReqCatalogue; failure?: { cause: unknown } };
type SavedCatalogue = {
  projects: CloudDragonProject[];
  details: [string, [string, CloudDragonRequirement][]][];
  domains?: [string, readonly AIReqCloudDomain[]][];
  failures: string[];
};
const savedCatalogueKey = "cloud-catalogue";
const logger = createServiceLogger("aireq.workflow");

interface WorkflowStateOwner {
  current(): WorkflowState;
  install(next: WorkflowState): void;
}

/** 云龙目录读取与持久只读投影。工作流仍拥有项目配置、材料和会话。 */
export function createCloudCatalogue(owner: WorkflowStateOwner) {
  function refreshProjectList(cloudProjects: CloudDragonProject[]): void {
    const projects = cloudProjects.map(projectSettingsForSource);
    const live = owner.current();
    if (JSON.stringify(projects) !== JSON.stringify(live.projects)) {
      const next = { ...live, projects, revision: live.revision + 1 };
      productionStore().set("workflow", next);
      owner.install(next);
    }
    syncProjectNames(cloudProjects);
  }

  function installRequirements(
    projectId: string,
    { items, domainNames }: { items: CloudDragonRequirement[]; domainNames: ReadonlyMap<string, string | undefined> },
  ): AIReqCloudDomain[] {
    // ir list --all 返回项目的全部需求域，空域也供新建需求选择。
    const domains: AIReqCloudDomain[] = [...domainNames].map(([id, name]) =>
      name ? { id, name } : { id },
    );
    if (!readProjectSetting(projectId)) throw businessRule("云龙目录已不包含此项目，请重新选择。");
    const live = owner.current();
    const current = live.requirements.filter((row) => row.projectId === projectId);
    const byId = new Map(current.map((row) => [row.id, row]));
    const requirements = items.map((item) =>
      mergeSourceRequirement(
        projectId,
        item,
        domainNames.get(item.domain),
        byId.get(item.businessNo),
      ),
    );
    const activeIds = new Set(requirements.map((row) => row.id));
    const active = current.filter((row) => activeIds.has(row.id));
    if (
      requirements.every((row, index) => row === active[index]) &&
      active.length === requirements.length
    )
      return domains;

    const next = {
      ...live,
      revision: live.revision + 1,
      requirements: live.requirements
        .filter((row) => row.projectId !== projectId || !activeIds.has(row.id))
        .concat(requirements),
    };
    productionStore().set("workflow", next);
    owner.install(next);
    return domains;
  }

  let catalogueRead: Promise<CatalogueRead> | undefined;
  let catalogueCompletedAt: number | undefined;
  let previousCatalogue: AIReqCatalogue | undefined;
  let failedProjectList = false;

  function catalogueRequirements(details: AIReqCatalogue["details"]) {
    return owner.current().requirements.filter(({ projectId, id }) => details.get(projectId)?.has(id));
  }

  function lastReadableCatalogue(store: ProductionStore): AIReqCatalogue | undefined {
    if (previousCatalogue) return previousCatalogue;
    const saved = store.get<SavedCatalogue>(savedCatalogueKey);
    if (!saved) return;
    const details = new Map(saved.details.map(([id, records]) => [id, new Map(records)]));
    return (previousCatalogue = {
      projects: saved.projects.map(projectSettingsForSource),
      details,
      domains: saved.domains && new Map(saved.domains),
      requirements: catalogueRequirements(details),
      failures: saved.failures,
    });
  }

  function assertCloudCatalogueCurrent(catalogue: AIReqCatalogue, target?: string | AIReqObjectRef): void {
    if (typeof target === "object") {
      // 项目读取失败时保留上次成功的明细，包括已清空的目录；故障不能让旧标签复活已删除的 IR。
      // 从未读到明细时，仅在已知项目列表也不含该项目时才能认定移除。
      const removed = (source: AIReqCatalogue) => {
        const rows = source.details.get(target.projectId);
        if (rows) return !rows.has(target.irId);
        return source.cloudCatalogue !== "unavailable" &&
          !source.projects.some(({ id }) => id === target.projectId);
      };
      if (removed(catalogue) || (previousCatalogue && previousCatalogue !== catalogue && removed(previousCatalogue)))
        throw businessRule("当前项目不存在该需求。");
      return;
    }
    const projectId = target;
    if (catalogue.cloudCatalogue || failedProjectList ||
        (projectId && catalogue.failures.includes(projectId)))
      throw businessRule("云龙项目目录不可用，请先刷新项目。");
  }

  async function invalidateCloudCatalogueAfterEdit(removed?: AIReqObjectRef) {
    // 已在途的项目列表读取可能早于云龙提交，不能供下一次刷新或新页面复用。
    await catalogueRead?.catch(() => undefined);
    catalogueRead = undefined;
    // 删除端口已用完整目录核实移除，不等发起删除的页面再次刷新才禁止旧标签提交。
    // 不原地修改页面已经接纳的只读目录，也不删除历史材料。
    if (removed && previousCatalogue) {
      const rows = new Map(previousCatalogue.details.get(removed.projectId));
      if (rows.delete(removed.irId)) {
        previousCatalogue = {
          ...previousCatalogue,
          details: new Map(previousCatalogue.details).set(removed.projectId, rows),
        };
      }
    }
  }

  function readCloudCatalogue(store: ProductionStore, explicitRefresh: boolean): Promise<CatalogueRead> {
    if (
      catalogueRead &&
      // 显式刷新继续合并在途读取，但不能复用已完成的快照，否则用户修正云龙数据后仍读到旧归属。
      (catalogueCompletedAt === undefined ||
        (!explicitRefresh && performance.now() - catalogueCompletedAt < 3_000))
    )
      return catalogueRead;
    catalogueCompletedAt = undefined;
    catalogueRead = (async () => {
      let cloudProjects: CloudDragonProject[];
      try {
        cloudProjects = await readCloudDragonProjects();
      } catch (error) {
        failedProjectList = true;
        // 云龙读取失败不等于没有项目。停机后从持久目录恢复只读投影，保留真实故障供刷新和交接报告。
        const snapshot = lastReadableCatalogue(store);
        if (snapshot) syncProjectNames(snapshot.projects);
        logger.warn(undefined, "Workbench catalogue project list failed", {
          operation: "readCatalogue", stage: "project-list", retainedProjects: snapshot?.projects.length ?? 0,
          error: diagnosticError(error),
        });
        return {
          catalogue: snapshot
            ? { ...snapshot, requirements: catalogueRequirements(snapshot.details), cloudCatalogue: "saved" as const }
            : { projects: [], requirements: [], details: new Map(), failures: [], cloudCatalogue: "unavailable" as const },
          failure: { cause: error },
        };
      }
      const previous = lastReadableCatalogue(store);
      refreshProjectList(cloudProjects);
      const projects = owner.current().projects;
      const projectIds = projects.map(({ id }) => id);
      // 子项目只降级实际的云龙读取错误；持久层写入失败不能伪装成上游目录暂不可用。
      const reads = await Promise.allSettled(projectIds.map(readCloudDragonRequirements));
      const details = new Map<string, ReadonlyMap<string, CloudDragonRequirement>>();
      const domains = new Map<string, readonly AIReqCloudDomain[]>();
      const failures: string[] = [];
      let retained = 0;
      const failureReasons = new Map<string, DiagnosticError>();
      reads.forEach((result, index) => {
        const id = projectIds[index]!;
        if (result.status === "fulfilled") {
          details.set(id, new Map(result.value.items.map((ir) => [ir.businessNo, ir])));
          domains.set(id, installRequirements(id, result.value));
        } else {
          failures.push(id);
          const error = diagnosticError(result.reason);
          failureReasons.set(JSON.stringify(error), error);
          const prior = previous?.details.get(id);
          if (prior) {
            retained++;
            details.set(id, prior);
          }
          const priorDomains = previous?.domains?.get(id);
          if (priorDomains) domains.set(id, priorDomains);
        }
      });
      if (failures.length) {
        logger.warn(undefined, "Workbench catalogue returned incomplete project data", {
          operation: "readCatalogue",
          stage: "project-requirements",
          failedProjects: failures.length,
          successfulProjects: projects.length - failures.length,
          retainedProjects: retained,
          errors: [...failureReasons.values()],
        });
      }
      store.set(savedCatalogueKey, {
        projects: projects.map(({ id, name }) => ({ id, name })),
        details: [...details].map(([id, rows]) => [id, [...rows]]),
        domains: [...domains],
        failures,
      } satisfies SavedCatalogue);
      failedProjectList = false;
      const catalogue = {
        projects, requirements: catalogueRequirements(details), details, domains, failures,
      };
      previousCatalogue = catalogue;
      return { catalogue };
    })().finally(() => {
      catalogueCompletedAt = performance.now();
    });
    return catalogueRead;
  }

  return {
    read: readCloudCatalogue,
    assertCurrent: assertCloudCatalogueCurrent,
    invalidate: invalidateCloudCatalogueAfterEdit,
  };
}
