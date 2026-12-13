import { createContext, useContext, useState, type ReactNode } from "react";
import type { AIReqDataSource } from "./contract.js";
import { DocumentCommentDelivery } from "./proposals/document-comment-delivery.js";
import { RequirementMutations } from "./proposals/requirement-mutation.js";

const Context = createContext<AIReqDataSource | null>(null);
const CommentDeliveries = createContext<Map<string, DocumentCommentDelivery> | null>(null);
const RequirementMutationContext = createContext<RequirementMutations | null>(null);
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
  return (
    <Context.Provider value={source}>
      <CommentDeliveries.Provider value={deliveries}>
        <RequirementMutationContext.Provider value={mutations}>
          {children}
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
