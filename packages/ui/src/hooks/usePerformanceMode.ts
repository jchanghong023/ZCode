import { useState } from "react";
import { loadPerformanceMode } from "@/lib/performanceMode.js";
import { useZCodeStoreWithDefault } from "@/store/StoreProvider.js";

export function usePerformanceMode(): boolean {
  // 独立 Chat 没有工作台 store，沿用本地偏好；工作台以内存设置为准，可即时停用动效。
  const [standalone] = useState(loadPerformanceMode);
  return useZCodeStoreWithDefault((state) => state.performanceMode, standalone);
}
