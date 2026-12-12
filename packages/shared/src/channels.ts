/** RPC 服务频道名。与 ServiceDescriptor.channelName 对应。 */
export const ServiceChannels = {
  /** AIReq 共享内存业务，经现有二进制 Channel RPC 提供。 */
  AIReq: "aireq",
  File: "file",
  Setting: "setting",
  /** 跨窗口广播 */
  Broadcast: "broadcast",
  /** ZCode Protocol agent 服务 */
  ZCodeAgent: "zcode-agent",
  Project: "project",
  /** 新 Provider Registry 的模型选择 Facade */
  ModelSelection: "model-selection",
} as const;
