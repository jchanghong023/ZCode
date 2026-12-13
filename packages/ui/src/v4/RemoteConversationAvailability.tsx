import { createContext, useContext, type ReactNode } from "react";

const Context = createContext(true);

/** 仅投影 attachment 门禁；会话、草稿和消息继续留在既有 owner。 */
export function RemoteConversationAvailability({
  available,
  children,
}: {
  available: boolean;
  children: ReactNode;
}) {
  return (
    <Context.Provider value={available}>
      <div className="flex h-full min-h-0 flex-1 flex-col">
        {/* Bug 根因：此前整棵 pane 子树 inert，断连时连已保留的历史都无法滚动/选中
            （inert 阻断命中测试与文本选择），与“失败时保留已读消息”冲突。输入区/队列
            的 inert 由 SessionPane 的 bottom dock 承担，这里只负责可用性与降透明度。 */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className={available ? "contents" : "flex min-h-0 flex-1 flex-col opacity-60"}>
            {children}
          </div>
        </div>
      </div>
    </Context.Provider>
  );
}

export function useRemoteConversationAvailable() {
  return useContext(Context);
}
