// Descriptors & collection (browser-safe)
export { type ServiceDescriptor, createServiceDescriptor } from "./descriptors.js";
export { ServiceCollection, type ServiceExposurePolicy } from "./collection.js";
export { IAIReqService } from "./aireq/contract.js";
export {
  IModelSelectionService,
  WEB_MODEL_SELECTION_METHODS,
  CHAT_MODEL_METHODS,
  type ModelLevelsView,
  type ProviderUsageView,
  type ModelLevelChange,
  type ModelLevelChoice,
  type ModelLevelRole,
  type SessionModelService,
  type WebModelSelectionService,
  type WebModelSelectionView,
} from "./model-provider/providerFacadeServices.js";

// Accessor
export type { IServiceAccessor } from "./accessor.js";

// Web file service descriptor and its wire types
export { IFileService } from "./file/file.js";
export type { WebFileMediaPreview, WebFileService, WebWorkspaceFileEntry } from "./file/file.js";

// Web settings service descriptor, projection, and patch schema
export {
  ISettingService,
  createDefaultWebAppSettings,
  webAppSettingsPatchSchema,
  type WebAppSettings,
  type WebSettingService,
} from "./setting/setting.js";

// Broadcast service — IBroadcastService is both a type (interface) and value (descriptor)
export { IBroadcastService } from "./broadcast/broadcast.js";

export type {
  BroadcastMessage,
  WebBroadcastMessage,
  WebBroadcastService,
} from "./broadcast/broadcast.js";

// ZCode agent service — IZCodeAgentService is both a type (interface) and value (descriptor)
export {
  IZCodeAgentService,
  ZCODE_AGENT_RUNTIME_UNAVAILABLE_CODE,
} from "./zcode-agent/zcodeAgent.js";
export {
  createZCodeAgentConnectionScope,
  readTrustedZCodeAgentV4Connection,
} from "./zcode-agent/zcodeAgentConnectionScope.js";
export type {
  ZCodeAgentConnectionScope,
  ZCodeAgentV4ClientMode,
  ZCodeAgentV4ConnectionContext,
} from "./zcode-agent/zcodeAgentConnectionScope.js";
export type {
  ZCodeAgentAttachmentBeginParams,
  ZCodeAgentAttachmentChunkParams,
  ZCodeAgentAttachmentTerminalParams,
  ZCodeAgentRuntimePolicy,
  ZCodeAgentSessionTarget,
  ZCodeAgentWorkspaceTarget,
} from "./zcode-agent/zcodeAgent.js";

export { IProjectService } from "#src/project/contract.js";
export {
  type ManagedWorktreeGroup,
  type ManagedWorktreeWorkspace,
  type StartManagedWorktreeCreationResult,
} from "#src/managed-worktree-tasks/contract.js";
export type {
  ProjectTree,
  ProjectTask,
  ProjectTaskRef,
  VirtualProject,
  ProjectRoot,
  SaveProjectInput,
  ProjectDirectories,
  WebProjectService,
  WebProjectTree,
} from "#src/project/contract.js";

export type {
  TaskGroup,
  TaskGroupColor,
  TaskGroupStructure,
  GroupTaskRef,
  GroupNode,
  MoveGroupNode,
} from "#src/task-groups/contract.js";
