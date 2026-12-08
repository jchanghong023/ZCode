export function modelUnavailable() {
  return Object.assign(new Error("当前 OMP 配置没有可用模型，请检查本机供应商配置和凭据。"), {
    publicMessage: true,
    code: "fault.omp.modelUnavailable",
  });
}
