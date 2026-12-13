/** AIReq 设置页「个性化」中，每个角色的追加指令上限（UTF-8 字节）。
 * 界面按此值显示剩余空间，服务端写入时以同一上限校验。 */
export const USER_INSTRUCTIONS_MAX_BYTES = 100 * 1024;

/** saveUserInstructions 拒绝超限内容时抛出的错误码。 */
export const USER_INSTRUCTIONS_TOO_LARGE_ERROR_CODE = "user_instructions_too_large";
