import { create } from "zustand";
import { logger } from "@/logger.js";

interface PendingConfirmDialogRequest {
  resolve: (confirmed: boolean) => void;
}

interface ConfirmDialogState {
  pendingRequest?: PendingConfirmDialogRequest;
  requestConfirmation: (signal: AbortSignal) => Promise<boolean>;
  settleConfirmation: (confirmed: boolean) => void;
}

export const useConfirmDialogStore = create<ConfirmDialogState>((set, get) => ({
  requestConfirmation: (signal) => {
    if (signal.aborted) return Promise.resolve(false);
    if (get().pendingRequest) {
      logger.warn("[ConfirmDialogStore] confirmation already in progress");
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      const pendingRequest: PendingConfirmDialogRequest = {
        resolve: (confirmed) => {
          signal.removeEventListener("abort", abort);
          resolve(confirmed);
        },
      };
      // 目标失效只能关闭自己的请求，不能结算后来打开的其他确认框。
      const abort = () => {
        if (get().pendingRequest === pendingRequest) get().settleConfirmation(false);
      };
      signal.addEventListener("abort", abort, { once: true });
      set({ pendingRequest });
    });
  },
  settleConfirmation: (confirmed) => {
    const pendingRequest = get().pendingRequest;
    if (!pendingRequest) return;
    set({ pendingRequest: undefined });
    pendingRequest.resolve(confirmed);
  },
}));
