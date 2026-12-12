import { z } from "zod";

// 原因随 Account State 发送，必须与严格协议共用枚举，避免整份快照被拒绝。
// credential-failed 表示凭据获取/校验失败，不能据此断言 OAuth 已失效。
export const accountProviderUnavailableReasonSchema = z.enum([
  "not-authenticated",
  "not-connected",
  "credential-failed",
  "not-entitled",
]);
export type AccountProviderUnavailableReason = z.infer<
  typeof accountProviderUnavailableReasonSchema
>;

export type ZCodeAccountAccess = {
  type: "zhipu-account";
  family: "zai" | "bigmodel";
} & (
  | { planKind: "start-plan" }
  | { planKind: "individual-coding-plan" }
  | { planKind: "team-coding-plan"; productId: string; organizationId: string; projectId: string }
);

/** Active Model 固定账号访问类别；当前商品和 Team scope 由账号服务在请求期解析。 */
export const zcodeProviderAccountAccessSchema = z
  .object({
    type: z.literal("zhipu-account"),
    accountType: z.enum(["zai", "bigmodel"]),
    // highspeed 表示加速卡访问类别，而非模型名。
    mode: z.enum(["start-plan", "individual-coding-plan", "team-coding-plan", "off-peak", "highspeed"]),
    entitled: z.boolean(),
  })
  .strict();
export type ZCodeProviderAccountAccess = z.infer<typeof zcodeProviderAccountAccessSchema>;
