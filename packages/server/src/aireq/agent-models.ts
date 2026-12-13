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
