export function modelUnavailable(cause?: unknown) {
  return Object.assign(new Error("当前 OMP 配置没有可用模型，请检查本机供应商配置和凭据。", { cause }), {
    publicMessage: true,
    code: "fault.omp.modelUnavailable",
  });
}

// 只有预先写好的安全文案进入命令回执，原始 SDK/I/O 异常只作为服务端 cause。
export class SkillCatalogueUnavailable extends Error {
  readonly publicMessage = true;
  readonly code = "fault.omp.skillCatalogueUnavailable";

  constructor(cause: unknown) {
    super("无法读取 OMP 技能目录，请稍后重试。", { cause });
  }
}

export function unsupportedThinkingLevel() {
  return Object.assign(new Error("OMP 模型不支持所选思考档位。"), { publicMessage: true });
}

export function reviewNotRecoverable(cause?: unknown) {
  return Object.assign(new Error("OMP 评审会话不可恢复。", { cause }), { publicMessage: true });
}
