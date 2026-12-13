import { createRoot } from "react-dom/client";
import { AppErrorBoundary } from "@zcode/ui";
import { WebChat } from "./index.js";

document.documentElement.classList.add("dark", "theme-zai-dark");
// Bugfix: /chat 原先只挂 IntlProvider，任一未被子级 Scoped 边界覆盖的渲染错误会整树卸载成白屏；
// 与 AIReq 入口一致，在 Provider 之外包根级边界，至少保留重试/刷新出口。
createRoot(document.getElementById("root")!).render(
  <AppErrorBoundary>
    <WebChat />
  </AppErrorBoundary>,
);
