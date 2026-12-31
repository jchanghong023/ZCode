import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { ImagePreviewDialog } from "./image-preview-dialog.js";

type Preview = ComponentProps<typeof ImagePreviewDialog>;

// 尾轮转历史会卸载整行；重连更换 reader 又会回收缩略图 URL。弹窗和已读原图
// 属于当前会话，不属于行。行仍负责预取、重试，弹窗只补齐打开时尚未读到的槽位。
interface PreviewHost {
  release(): void;
  revoke(url: string): void;
  update(id: symbol, props: Preview): void;
  detach(id: symbol): void;
}

function createHost(render: (preview: Preview | null) => void): PreviewHost {
  let active: Preview | null = null;
  let source: symbol | null = null;
  let attached = false;
  const deferred = new Set<string>();
  function release() {
    for (const url of deferred) URL.revokeObjectURL(url);
    deferred.clear();
    active = null;
    source = null;
    attached = false;
  }
  function close() {
    release();
    render(null);
  }
  return {
    release,
    revoke(url: string) {
      if (active?.items.some((item) => item.src === url)) deferred.add(url);
      else URL.revokeObjectURL(url);
    },
    update(id: symbol, props: Preview) {
      if (!props.open) {
        if (source === id) close();
        return;
      }
      if (active && source !== id) return;
      source = id;
      attached = true;
      const items = active
        ? active.items.map((item, index) => (item.src ? item : (props.items[index] ?? item)))
        : props.items;
      active = {
        ...props,
        items,
        onOpenChange(open) {
          if (source !== id) return;
          if (attached) props.onOpenChange(open);
          if (!open) close();
        },
        onActiveIndexChange(index) {
          if (source === id && attached) props.onActiveIndexChange?.(index);
        },
      };
      render(active);
    },
    detach(id: symbol) {
      if (source !== id || !active) return;
      attached = false;
      // 行卸载已取消未完成的读取，不让未读槽位永久停在加载中。
      active = {
        ...active,
        items: active.items.map((item) =>
          item.src ? item : { ...item, loading: false, error: true },
        ),
        onActiveIndexChange: undefined,
        onOpenChange(open) {
          if (source === id && !open) close();
        },
      };
      render(active);
    },
  };
}

const Host = createContext<PreviewHost | null>(null);

export function TimelineImagePreviewHost({ children }: { children: ReactNode }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [host] = useState(() => createHost(setPreview));
  useLayoutEffect(() => host.release, [host]);
  return (
    <Host.Provider value={host}>
      {children}
      {preview && <ImagePreviewDialog {...preview} />}
    </Host.Provider>
  );
}

function revoke(url: string) {
  URL.revokeObjectURL(url);
}

export function useRevokePreviewUrl() {
  return useContext(Host)?.revoke ?? revoke;
}

export function TimelineImagePreviewDialog(props: Preview) {
  const host = useContext(Host);
  const [id] = useState(() => Symbol());
  useLayoutEffect(() => {
    host?.update(id, props);
  }, [host, id, props]);
  useLayoutEffect(() => () => host?.detach(id), [host, id]);
  return host ? null : <ImagePreviewDialog {...props} />;
}
