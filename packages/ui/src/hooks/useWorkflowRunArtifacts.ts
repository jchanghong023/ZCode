import type {
  WorkflowRunArtifactKind,
  WorkflowRunArtifactSummary,
} from "@zcode/shared/zcode-protocol-v4";
import { orderArtifactsPrimaryFirst } from "@/app-shell/workflow-artifacts/artifactPresentation.js";
export interface WorkflowRunArtifactView {
  id: string;
  kind: WorkflowRunArtifactKind;
  title?: string;
  contentType?: string;
  /** 最新版的字节数（内容产物才有）。 */
  bytes?: number;
  /** 最新版号。 */
  version: number;
  /** 产物摘要中的报告条数。 */
  itemCount: number;
  /** run 的交付物。 */
  primary?: true;
}

function viewFromSummary(summary: WorkflowRunArtifactSummary): WorkflowRunArtifactView {
  return {
    id: summary.id,
    kind: summary.kind,
    ...(summary.title === undefined ? {} : { title: summary.title }),
    ...(summary.contentType === undefined ? {} : { contentType: summary.contentType }),
    ...(summary.bytes === undefined ? {} : { bytes: summary.bytes }),
    version: summary.version,
    itemCount: summary.itemCount ?? 0,
    ...(summary.primary === true ? { primary: true as const } : {}),
  };
}

export function artifactViewsFromSummaries(
  summaries: readonly WorkflowRunArtifactSummary[],
): readonly WorkflowRunArtifactView[] {
  return orderArtifactsPrimaryFirst(summaries.map(viewFromSummary));
}
