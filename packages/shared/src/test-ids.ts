/**
 * 统一管理所有 data-testid，UI 组件和 E2E 测试共用此单一来源。
 * 新增 testid 时请在此文件添加，不要在组件中硬编码字符串。
 * 并且每个都需要中文注释
 */

// Login entry
/** 右上角登录触发按钮 */
export const TID_LOGIN_TRIGGER = "login-trigger";
// App
/** 主题切换按钮 */
export const TID_THEME_TOGGLE = "theme-toggle";
/** 输入框里的网页元素 chip（data-count 为元素数） */
export const TID_WEB_ELEMENT_CONTEXT_CHIP = "web-element-context-chip";
/** 工具调用摘要行触发按钮（动态后缀为 toolId） */
export const TID_TOOL_SUMMARY_TRIGGER = "tool-summary-trigger";

// ChatView
/** 聊天输入区上方的错误横幅 */
export const TID_CHAT_ERROR_BANNER = "chat-error-banner";
/** Hook 阻断错误的详情按钮 */
export const TID_CHAT_ERROR_DETAILS_BUTTON = "chat-error-details-button";
/** Hook 阻断错误横幅左侧图标 */
export const TID_CHAT_ERROR_HOOK_ICON = "chat-error-hook-icon";
/** 聊天空状态容器 */
export const TID_CHAT_EMPTY = "chat-empty";
/** 聊天附件按钮 */
export const TID_CHAT_ATTACHMENT_BUTTON = "chat-attachment-button";
/** 聊天附件菜单项 */
export const TID_CHAT_ATTACHMENT_MENU_ITEM = "chat-attachment-menu-item";
/** 聊天发送按钮 */
export const TID_CHAT_SEND_BUTTON = "chat-send-button";
/** 聊天加载指示器 */
export const TID_CHAT_LOADING = "chat-loading";
/** 聊天右上角状态摘要面板 */
export const TID_CHAT_SUMMARY_PANEL = "chat-summary-panel";
/** 聊天助手消息历史折叠触发器（动态后缀为 historyStateKey） */
export const TID_CHAT_ASSISTANT_HISTORY_TRIGGER = "chat-assistant-history-trigger";
/** 聊天助手消息历史折叠内容（动态后缀为 historyStateKey） */
export const TID_CHAT_ASSISTANT_HISTORY_CONTENT = "chat-assistant-history-content";
/** 独立后台结果轮的任务标题（动态后缀为 turn key） */
export const TID_CHAT_BACKGROUND_RESULT_TITLE = "chat-background-result-title";
/** 聊天工具调用块容器（动态后缀为 toolCallId） */
export const TID_CHAT_TOOL_CALL_BLOCK = "chat-tool-call-block";
/** 聊天输入框前缀提示面板 */
export const TID_PROMPT_SUGGESTION_PANEL = "prompt-suggestion-panel";
/** 聊天输入框前缀提示分组（动态后缀为分组 id） */
export const TID_PROMPT_SUGGESTION_SECTION = "prompt-suggestion-section";
/** 聊天输入框前缀提示选项（动态后缀为选项 id） */
export const TID_PROMPT_SUGGESTION_OPTION = "prompt-suggestion-option";
/** 聊天输入框前缀提示状态行（动态后缀为分组 id） */
export const TID_PROMPT_SUGGESTION_STATUS = "prompt-suggestion-status";
// TaskList
/** 任务列表下方设置入口按钮 */
export const TID_TASK_SETTINGS_BUTTON = "task-settings-button";

// Chat Toolbar
/** 聊天工具栏模型选择按钮 */
export const TID_CHAT_MODEL_SELECT_TRIGGER = "chat-model-select-trigger";
/** 聊天工具栏模型供应商分组（动态后缀为 provider group key） */
export const TID_CHAT_MODEL_SELECT_GROUP = "chat-model-select-group";
/** 聊天工具栏模型选择条目（动态后缀为模型 value） */
export const TID_CHAT_MODEL_SELECT_ITEM = "chat-model-select-item";
/** 聊天工具栏思考深度选择按钮 */
export const TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER = "chat-thought-level-select-trigger";
/** 聊天工具栏思考深度选择条目（动态后缀为思考深度 value） */
export const TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM = "chat-thought-level-select-item";
/** 聊天工具栏模式选择按钮（v4 switchCollaborationMode e2e 锚点） */
export const TID_CHAT_MODE_SELECT_TRIGGER = "chat-mode-select-trigger";
/** 聊天工具栏模式选择条目（动态后缀为 mode value） */
export const TID_CHAT_MODE_SELECT_ITEM = "chat-mode-select-item";
/** 聊天工具栏 context 消耗按钮 */
export const TID_CHAT_CONTEXT_USAGE_TRIGGER = "chat-context-usage-trigger";
/** 思考块折叠触发按钮 */
export const TID_CHAT_REASONING_TRIGGER = "chat-reasoning-trigger";
/** 思考块折叠内容容器 */
export const TID_CHAT_REASONING_CONTENT = "chat-reasoning-content";

// V4 会话 pane（protocol-v4 竖切；定位协议带 paneId 维度：同 session 双 pane 时靠 paneId 后缀区分）
/** v4 会话 pane 容器（动态后缀为 paneId） */
export const TID_V4_SESSION_PANE = "v4-session-pane";
/** v4 消息时间线容器 */
export const TID_V4_TIMELINE = "v4-timeline";
/** v4 投影行（动态后缀为 rowId） */
export const TID_V4_ROW = "v4-row";
/** v4 composer 容器 */
export const TID_V4_COMPOSER = "v4-composer";
/** v4 composer 文本输入 */
export const TID_V4_COMPOSER_INPUT = "v4-composer-input";
/** v4 composer 当前会话后台任务入口 */
export const TID_V4_COMPOSER_BACKGROUND_WORK_TRIGGER = "v4-composer-background-work-trigger";
/** v4 composer 发送按钮 */
export const TID_V4_COMPOSER_SEND = "v4-composer-send";
/** v4 暂停队列发送确认：清空队列并发送 */
export const TID_V4_COMPOSER_CLEAR_QUEUE_SEND = "v4-composer-clear-queue-send";
/** v4 暂停队列发送确认：保留队列并发送 */
export const TID_V4_COMPOSER_KEEP_QUEUE_SEND = "v4-composer-keep-queue-send";
/** v4 暂停队列发送确认弹窗 */
export const TID_V4_PAUSED_QUEUE_SEND_DIALOG = "v4-paused-queue-send-dialog";
/** V4 composer 附件 chip（动态后缀为附件 id） */
export const TID_V4_ATTACHMENT = "v4-attachment";
/** V4 composer 附件上传进度（动态后缀为附件 id） */
export const TID_V4_ATTACHMENT_UPLOAD_PROGRESS = "v4-attachment-upload-progress";
/** V4 composer 附件上传重试（动态后缀为附件 id） */
export const TID_V4_ATTACHMENT_UPLOAD_RETRY = "v4-attachment-upload-retry";
/** v4 stop 按钮 */
export const TID_V4_STOP = "v4-stop";
/** v4 assistant 行 fork 按钮（动态后缀为 rowId） */
export const TID_V4_FORK = "v4-fork";
/** v4 fork 目的地菜单：在当前目录分叉（动态后缀为 rowId） */
export const TID_V4_FORK_HERE = "v4-fork-here";
/** v4 fork 目的地菜单：在新 worktree 中分叉（动态后缀为 rowId） */
export const TID_V4_FORK_TO_WORKTREE = "v4-fork-to-worktree";
/** 新建任务 composer 头部的 worktree 复选框 */
export const TID_WORKTREE_TOGGLE = "composer-worktree-toggle";
/** 会话历史中的"已创建 worktree"标记 */
export const TID_WORKTREE_CREATED_MARKER = "worktree-created-marker";
/** v4 turn Hook 详情按钮（动态后缀为 product turnId） */
export const TID_V4_HOOK_DETAILS_TRIGGER = "v4-hook-details-trigger";
/** v4 turn Hook 详情 Popover（动态后缀为 product turnId） */
export const TID_V4_HOOK_DETAILS_CONTENT = "v4-hook-details-content";
/** v4 queue 面板容器 */
export const TID_V4_QUEUE = "v4-queue";
/** v4 暂停队列原因/恢复提示条 */
export const TID_V4_QUEUE_PAUSED_BANNER = "v4-queue-paused-banner";
/** v4 暂停队列继续自动消费按钮 */
export const TID_V4_QUEUE_RESUME = "v4-queue-resume";
/** v4 queue 项（动态后缀为 queueItemId） */
export const TID_V4_QUEUE_ITEM = "v4-queue-item";
/** v4 queue 项删除按钮（动态后缀为 queueItemId） */
export const TID_V4_QUEUE_ITEM_DELETE = "v4-queue-item-delete";
/** v4 queue 项旧版编辑锁提示（动态后缀为 queueItemId） */
export const TID_V4_QUEUE_ITEM_EDIT_LOCK = "v4-queue-item-edit-lock";
/** v4 queue 项手动解除旧版编辑锁按钮（动态后缀为 queueItemId） */
export const TID_V4_QUEUE_ITEM_RELEASE_EDIT = "v4-queue-item-release-edit";
/** v4 queue 项立即发送按钮（动态后缀为 queueItemId） */
export const TID_V4_QUEUE_ITEM_SEND_NOW = "v4-queue-item-send-now";
/** v4 后台工作项（动态后缀为 workId） */
export const TID_V4_BACKGROUND_WORK_ITEM = "v4-background-work-item";
/** v4 后台工作取消按钮（cancelBackgroundWork 命令；动态后缀为 workId） */
export const TID_V4_BACKGROUND_WORK_CANCEL = "v4-background-work-cancel";
// v4-model-provider-input / v4-model-model-input / v4-model-thought-input /
// v4-model-apply（调试表单）已退役——模型切换由 composer 工具条的
// TID_CHAT_MODEL_SELECT_* / TID_CHAT_THOUGHT_LEVEL_SELECT_* 承载。
/** v4 订阅失败重连按钮 */
export const TID_V4_RETRY_SUBSCRIBE = "v4-retry-subscribe";
/** v4 userInput 交互弹窗容器 */
export const TID_V4_USER_INPUT_DIALOG = "v4-user-input-dialog";
/** v4 userInput 选项按钮（动态后缀为 optionId） */
export const TID_V4_USER_INPUT_OPTION = "v4-user-input-option";
/** v4 userInput 自由文本输入 */
export const TID_V4_USER_INPUT_TEXT = "v4-user-input-text";
/** v4 时间线「回到底部」按钮（解除底部跟随后出现，虚拟滚动锚定） */
export const TID_V4_TIMELINE_BOTTOM = "v4-timeline-bottom";
/** v4 关闭窗格按钮（非 primary pane header；一期为「关闭分屏」） */
export const TID_V4_SPLIT_CLOSE = "v4-split-close";
/** v4 pane header 的 workspace 徽标（跨 workspace pane 显示归属） */
export const TID_V4_PANE_WORKSPACE_BADGE = "v4-pane-workspace-badge";
/** v4 对话轮次全局导航 rail（宽屏 2+ 可导航 turn 时出现） */
export const TID_V4_TURN_NAVIGATOR = "v4-turn-navigator";
/** v4 对话轮次导航项（动态后缀为 render unit key） */
export const TID_V4_TURN_NAVIGATOR_ITEM = "v4-turn-navigator-item";
/** v4 对话轮次导航 HoverCard 预览（动态后缀为 render unit key） */
export const TID_V4_TURN_NAVIGATOR_TOOLTIP = "v4-turn-navigator-tooltip";
export const TID_V4_SUBAGENT_OPEN_SIDE_PANE = "v4-subagent-open-side-pane";
/** v4 userInput 行附件列表（动态后缀为 rowId） */
export const TID_V4_ROW_ATTACHMENTS = "v4-row-attachments";

// Automations / 定时任务
export const TID_CRON_CREATE_CARD = "cron-create-card";
export const TID_CRON_CREATE_OPEN = "cron-create-open";
export const TID_OFFPEAK_CREATE_CARD = "offpeak-create-card";
export const TID_OFFPEAK_CREATE_OPEN = "offpeak-create-open";
export const TID_CONFIRM_DIALOG_CONFIRM = "confirm-dialog-confirm";

/** 为动态元素生成带后缀的 testid，如 file-tree-item-/home/user */
export function testId(base: string, suffix: string): string {
  return `${base}-${suffix}`;
}
