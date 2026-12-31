import type { AIReqDocumentCommentPart, AIReqObjectRef } from "@zcode/services/aireq";
import { addCloudDragonComment, deleteCloudDragonComment, readCloudDragonComments } from "./clouddragon.js";
import { addDocumentCommentPart } from "./document-comment-parts.js";
import { businessRule } from "./errors.js";
import { productionStore } from "./production-store.js";
import {
  assertCloudCatalogueCurrent,
  requireCatalogueRequirement,
  requireDevelopmentAccess,
  requireWorkflowRequirement,
  type AIReqCatalogue,
} from "./workflow.js";

export function createRequirementComments(readPage: () => Promise<AIReqCatalogue>) {
  async function locate(target: AIReqObjectRef) {
    if (productionStore().zone === "red") throw businessRule("红区不连接云龙评论。");
    const catalogue = await readPage();
    assertCloudCatalogueCurrent(catalogue, target.projectId);
    const { domain } = requireCatalogueRequirement(target, catalogue);
    return { ...target, domain };
  }

  return {
    list: async (target: AIReqObjectRef) => readCloudDragonComments(await locate(target)),
    add: async (target: AIReqObjectRef, body: string) => addCloudDragonComment(await locate(target), body),
    remove: async (target: AIReqObjectRef, id: string) => deleteCloudDragonComment(await locate(target), id),
    async addDocumentPart(target: AIReqObjectRef, part: AIReqDocumentCommentPart) {
      let started = false;
      try {
        const scope = await locate(target);
        requireDevelopmentAccess(scope.projectId);
        return await addDocumentCommentPart(requireWorkflowRequirement(target), scope, part, (destination, body) => {
          started = true;
          return addCloudDragonComment(destination, body);
        });
      } catch (error) {
        // 只有进入写端口前的业务拒绝能确定未写入；进入后以云龙回执为准，不能凭空回读重发。
        if (!started && error instanceof Error && "code" in error &&
            error.code === "BUSINESS_RULE_VIOLATION" && !("status" in error && error.status === 412))
          Object.assign(error, { retryable: true });
        throw error;
      }
    },
  };
}
