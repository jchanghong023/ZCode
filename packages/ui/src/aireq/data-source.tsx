import { createContext, useContext, useState, type ReactNode } from "react";
import type { AIReqDataSource } from "./contract.js";
import { DocumentCommentDelivery } from "./proposals/document-comment-delivery.js";
import { RequirementMutations } from "./proposals/requirement-mutation.js";

export interface IRFieldDraft {
  value: string;
  json: boolean;
  expected: unknown;
  review?: "read-required" | "ready";
}
const Context = createContext<AIReqDataSource | null>(null);
const CommentDeliveries = createContext<Map<string, DocumentCommentDelivery> | null>(null);
const RequirementMutationContext = createContext<RequirementMutations | null>(null);
const IRFieldDrafts = createContext<Map<string, IRFieldDraft> | null>(null);
export function AIReqDataSourceProvider({
  source,
  children,
}: {
  source: AIReqDataSource;
  children: ReactNode;
}) {
  // 断线会替换数据源，但同页尚未核对的写入不能因此恢复成可发送。
  const [deliveries] = useState(() => new Map<string, DocumentCommentDelivery>());
  const [mutations] = useState(() => new RequirementMutations());
  // 重连替换数据源而不退出当前工号；草稿随本页工作台挂载，退出时一并释放。
  const [irFieldDrafts] = useState(() => new Map<string, IRFieldDraft>());
  return (
    <Context.Provider value={source}>
      <CommentDeliveries.Provider value={deliveries}>
        <RequirementMutationContext.Provider value={mutations}>
          <IRFieldDrafts.Provider value={irFieldDrafts}>{children}</IRFieldDrafts.Provider>
        </RequirementMutationContext.Provider>
      </CommentDeliveries.Provider>
    </Context.Provider>
  );
}
export function useOptionalAIReqDataSource() {
  return useContext(Context);
}
export function useAIReqDataSource(): AIReqDataSource {
  const source = useOptionalAIReqDataSource();
  if (!source) throw new Error("AIReqDataSourceProvider is required");
  return source;
}

export function useIRFieldDrafts() {
  const drafts = useContext(IRFieldDrafts);
  if (!drafts) throw new Error("AIReqDataSourceProvider is required");
  return drafts;
}

export function useRequirementMutations(): RequirementMutations {
  const mutations = useContext(RequirementMutationContext);
  if (!mutations) throw new Error("AIReqDataSourceProvider is required");
  return mutations;
}

export function useDocumentCommentDelivery(projectId: string, irId: string) {
  const deliveries = useContext(CommentDeliveries);
  if (!deliveries) throw new Error("AIReqDataSourceProvider is required");
  const key = JSON.stringify([projectId, irId]);
  let delivery = deliveries.get(key);
  if (!delivery) {
    delivery = new DocumentCommentDelivery({ projectId, irId });
    deliveries.set(key, delivery);
  }
  return delivery;
}
