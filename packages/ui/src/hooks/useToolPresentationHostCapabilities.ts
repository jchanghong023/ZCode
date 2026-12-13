import { useMemo } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import type { ToolPresentationCapabilities } from "@/ToolCallBlocks/presentationCapabilities.js";

/** 宿主能力只在 App 装配；公开 renderer 不读取用户配置或平台服务。 */
export function useToolPresentationHostCapabilities(): ToolPresentationCapabilities {
  const services = useOptionalServices();
  return useMemo(
    () => ({
      readMediaPreview: services
        ? (path: string) => services.fileService.readMediaPreview({ path })
        : undefined,
    }),
    [services],
  );
}
