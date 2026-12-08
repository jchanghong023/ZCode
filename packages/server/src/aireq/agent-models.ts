import { businessRule } from "./errors.js";

export interface NativeRuntimeModel {
  providerId: string;
  modelId: string;
  reasoning: string;
}

let ompDefaultModel: NativeRuntimeModel | undefined;

export function setOmpDefaultModel(model: NativeRuntimeModel | undefined): void {
  ompDefaultModel = model;
}

export function readOmpDefaultModel(): NativeRuntimeModel | undefined {
  return ompDefaultModel;
}

export function requireOmpDefaultModel(): NativeRuntimeModel {
  const model = readOmpDefaultModel();
  if (!model) throw businessRule("OMP 默认模型不可用，请检查服务端 OMP 配置。");
  return model;
}
