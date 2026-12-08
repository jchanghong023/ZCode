import { businessRule } from "./errors.js";
import type { ProductionStore } from "./production-store.js";
import type { BusinessOmpReview, DocumentReviewRun } from "./document-review.js";

export function prepareReviewContext(
  store: ProductionStore,
  run: DocumentReviewRun,
  readCwd: () => string | undefined,
  signal?: AbortSignal,
): BusinessOmpReview {
  if ((run.agent === "requirements") !== (store.zone === "yellow"))
    throw businessRule("此评审不属于当前部署区。");
  signal?.throwIfAborted();
  const cwd = readCwd();
  if (!cwd) throw businessRule("请先在项目设置中配置工作目录。");
  const instructions = `${run.prompt}\n依据提供的版本快照和已保存的评审追加指令独立评审，只输出实际评审报告。`;
  const prompt = JSON.stringify({
    projectId: run.projectId,
    irId: run.irId,
    version: run.version,
    files: run.materials
      .filter((file) => run.agent === "solution" || file.kind === "ir")
      .map(({ path, content }) => ({ path, content })),
    reviewId: run.id,
    additionalInstructions: run.promptSnapshot,
  });
  return { cwd, prompt, instructions };
}
