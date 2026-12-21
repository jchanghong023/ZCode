import type { InstanceStore } from "./instance-store.js";
import { scoutJournalStatus } from "./omp-native-events.js";
import type { SdkModules } from "./omp-sdk.js";
import type { OmpParentOwner, ScoutAssignment } from "./omp-turn.js";

/** 从持久化记录和原生登记恢复归属，避免重建 owner 后丢失可续聊的子代理。 */
export function preloadOwnerAssignments(
  store: InstanceStore,
  sdk: SdkModules,
  owner: OmpParentOwner,
): void {
  if (owner.scouts) {
    const entries = owner.session.sessionManager.getEntries();
    const ownerId = sdk.VibeSessionRegistry.global().ownerScope(
      sdk.vibeParentSession(owner.session),
    ).ownerId;
    const prefix = "omp-scout:" + JSON.stringify([owner.sessionId]).slice(0, -1) + ",";
    for (const [, value] of store.entries<ScoutAssignment>(prefix)) {
      const scout = value;
      if (
        !scout ||
        typeof scout.agentId !== "string" ||
        typeof scout.turnId !== "string" ||
        typeof scout.parentToolCallId !== "string" ||
        scout.nativeId !== owner.nativeId ||
        scoutJournalStatus(entries, scout.agentId, owner.nativeId, ownerId) === undefined
      )
        continue;
      owner.scouts.set(scout.agentId, scout);
    }
  }
  const registry = sdk.AgentRegistry?.global();
  const instanceKey = owner.session.instanceKey;
  if (!registry || !instanceKey) return;
  for (const ref of registry.list()) {
    if (ref.kind !== "sub" || !ref.sessionFile) continue;
    if (ref.parentSessionKey !== instanceKey || ref.history?.rootSessionId !== owner.nativeId)
      continue;
    if (owner.scouts?.has(ref.id) || owner.children.has(ref.id)) continue;
    owner.children.set(ref.id, {});
  }
}
