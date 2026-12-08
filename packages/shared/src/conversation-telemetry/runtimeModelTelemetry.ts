import { ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import {
  resolveTelemetryModelValue,
  resolveTelemetryProviderId,
} from "./providerTelemetryIdentity.js";
export function resolveRuntimeModelValue(params: {
  configProvider?: string | null;
  modelName?: string | null;
}): string | null | undefined {
  const configProvider = params.configProvider?.trim();
  const modelName = params.modelName?.trim();
  if (!configProvider || !modelName || configProvider === ZCODE_AGENT_PROVIDER) {
    return params.modelName;
  }
  if (modelName.startsWith(`${configProvider}/`)) return resolveTelemetryModelValue(modelName);
  return `${resolveTelemetryProviderId(configProvider)}/${modelName}`;
}
