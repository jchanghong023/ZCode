import type { IAIReqService } from "./contract.js";
import type { AIReqIdentity } from "./types.js";

/** Reconnect reads facts and all-project document counts in one call; it never repeats a mutation. */
export async function readAIReqProject(service: IAIReqService, identity: AIReqIdentity) {
  const bootstrap = await service.bootstrap(identity);
  const workflow = await service.call(identity, "readWorkflow", [
    { projectId: bootstrap.initialProjectId },
  ]);
  return { bootstrap, workflow };
}

export function subscribeAIReqProjection(service: IAIReqService, invalidate: () => void) {
  return service.onDidChange((event) => {
    if (event.type !== "presence") invalidate();
  });
}
