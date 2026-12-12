/** MCP Apps 资源级 CSP（`McpUiResourceCsp`）：四类域。资源 `_meta` 为主，工具级 `_meta.ui.csp` 只在资源没有声明时兜底。 */
interface McpToolUiCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}
const MCP_APPS_CSP_RELAXATION_FLAGS = ["unsafeEval", "wasmUnsafeEval"] as const;
type McpAppCspRelaxationFlag = (typeof MCP_APPS_CSP_RELAXATION_FLAGS)[number];
type McpAppCspRelaxations = Partial<Record<McpAppCspRelaxationFlag, boolean>>;

/**
 * 资源可声明的浏览器权限（规范草案 `UIResourceMeta.permissions` 的四键），顺序即归一化顺序。
 * 宿主：未声明一律拒绝；camera / microphone / geolocation 首次使用时原生弹框确认，clipboardWrite 按声明放行。
 */
export const MCP_APPS_RESOURCE_PERMISSIONS = [
  "camera",
  "microphone",
  "geolocation",
  "clipboardWrite",
] as const;
type McpAppsResourcePermission = (typeof MCP_APPS_RESOURCE_PERMISSIONS)[number];

/**
 * `ui://` HTML 资源自己的 `_meta`（`resources/read` 内容项优先）。`heightHint` / `minFrameHeight` 是初始高度与
 * 最小高度（px）；`showInline` 为 true 时卡片强制常驻、不进折叠区。
 */
interface McpAppResourceMeta {
  csp?: McpToolUiCsp;
  cspRelaxations?: McpAppCspRelaxations;
  /** `_meta.ui.permissions` 声明的浏览器权限（规范四键；顺序固定、去重）。 */
  permissions?: McpAppsResourcePermission[];
  prefersBorder?: boolean;
  heightHint?: number;
  minFrameHeight?: number;
  showInline?: boolean;
  /** 资源级显式后台保留申请；缺省不保留，实际回收由宿主裁决。 */
  backgroundRetention?: boolean;
}
/** 随沙箱句柄回到 renderer 的资源级呈现信息；CSP 与放宽只在 main 生效，不回传。 */
type PluginSandboxResourceMeta = Omit<McpAppResourceMeta, "csp" | "cspRelaxations">;

/** `_meta.ui.surface` / 清单 surface id 的长度与字符集（与 sandboxId 同源：可进 CSP host-source）。 */
export const MCP_APPS_SURFACE_ID_MAX_CHARS = 128;
export const MCP_APPS_SURFACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export const MCP_APPS_RESOURCE_URI_MAX_CHARS = 2048;
/**
 * `display.ui.structuredContent` / `widgetMeta` / `content` 的持久化上限（JSON 文本的 UTF-8 字节）。
 * 超限不截断字符串（半截 JSON 没有意义）：字段整个省略，`truncated: true` 且 `truncatedBytes` 记被丢弃的字节数；
 * 页面侧 `toolOutput` 为 null、`toolResponseMetadata["zcode/truncated"] = { bytes }`，可用 tools/call 重取。
 */
export const MCP_APPS_STRUCTURED_CONTENT_MAX_BYTES = 64 * 1024;
export const MCP_APPS_WIDGET_META_MAX_BYTES = 16 * 1024;
export const MCP_APPS_CONTENT_MAX_BYTES = 32 * 1024;
/**
 * 页面经 ui/update-model-context 与 ui/message 送来的 image 块：白名单三种位图，单张解码后 ≤ 4 MiB；
 * 不在白名单或超限整个请求 -32602 `unsupported_content`。
 */
export const MCP_APPS_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MCP_APPS_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

interface PluginSandboxRegisterRequestBase {
  instance: import("./instance.js").McpAppInstance;
  requestId: string;
  /** 工作区隔离；旧调用允许缺省，新宿主登记须贯穿实际 workspace 范围。 */
  workspacePath?: string;
  workspaceIdentity?: string;
  ownerWebContentsId: number;
  /** 沙箱作用域：`tool:<toolCallId>` 或 `surface:<surfaceId>`；扩展视图为 `extension-view:<实例 id>`。 */
  scopeId: string;
  html: string;
  /** 有效 CSP：资源级优先，工具级兜底（host plugin-ui-bridge 已合并）。 */
  csp?: McpToolUiCsp;
  /** 资源级 `_meta["zcode/csp"]` 声明的放宽项。 */
  cspRelaxations?: McpAppCspRelaxations;
  /** 资源声明的浏览器权限；main 据此放宽 Permissions-Policy 与 iframe allow，并把权限请求交给闸门。 */
  permissions?: McpAppsResourcePermission[];
  prefersBorder?: boolean;
  /** 资源级尺寸提示，原样进句柄回给 renderer。 */
  heightHint?: number;
  minFrameHeight?: number;
  /** 资源级强制常驻标记，随句柄 resourceMeta 回 renderer。 */
  showInline?: boolean;
  backgroundRetention?: boolean;
}

/**
 * host → main 登记沙箱内容的消息载荷（模式同 LocalMediaPreviewPathAuthorize*）。
 * 只有扩展视图不属于会话：它不填 sessionId，也不伪造会话 id；
 * MCP App 与 Gen UI 仍必须带会话。运行时校验见 validation.ts 的登记 schema 与 Main 注册表。
 */
export type PluginSandboxRegisterRequestPayload = PluginSandboxRegisterRequestBase &
  (
    | {
        contentKind?: undefined;
        sessionId: string;
        pluginId: string;
        /** 资源所属的 MCP server 运行时名；沙箱 partition 按它派生（同一 server 的页面共享一份持久存储）。 */
        serverName: string;
      }
    | {
        /** Gen UI has Host provenance and never impersonates an MCP plugin. */
        contentKind: "gen-ui";
        sessionId: string;
        pluginId?: undefined;
        serverName?: undefined;
      }
    | {
        /** 扩展视图：Window Host 签发凭证，appIdentity 按插件派生；没有会话与 MCP server 名。 */
        contentKind: "extension";
        sessionId?: undefined;
        pluginId: string;
        serverName?: undefined;
      }
  );
export interface PluginSandboxHandle {
  instance: import("./instance.js").McpAppInstance;
  sandboxId: string;
  initId: number;
  shellUrl: string;
  partition: string;
  /** 资源级呈现信息（prefersBorder / heightHint / minFrameHeight / showInline）；资源没声明时省略。 */
  resourceMeta?: PluginSandboxResourceMeta;
}
export type PluginSandboxRegisterResultPayload =
  | ({ requestId: string; ok: true } & PluginSandboxHandle)
  | { requestId: string; ok: false; error: string };
