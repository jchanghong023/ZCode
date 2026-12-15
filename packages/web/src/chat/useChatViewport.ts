import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

const compactQuery = "(max-width: 767px)";

function subscribe(listener: () => void) {
  const query = window.matchMedia(compactQuery);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function getSnapshot() {
  return window.matchMedia(compactQuery).matches;
}

export function useChatViewport(phoneApp: boolean) {
  const narrow = useSyncExternalStore(subscribe, getSnapshot);
  const compact = phoneApp || narrow;
  const shellRef = useRef<HTMLDivElement>(null);

  // 手机横屏也沿用单栏；挂在 body 下的浮层与聊天内容共用同一布局判定。
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-chat-compact", compact);
    return () => root.removeAttribute("data-chat-compact");
  }, [compact]);

  useLayoutEffect(() => {
    const shell = shellRef.current;
    const viewport = window.visualViewport;
    if (!compact || !shell || !viewport) return;

    let frame: number | undefined;
    let height: number | undefined;
    let top: number | undefined;
    const clearViewport = () => {
      if (height === undefined) return;
      height = top = undefined;
      shell.style.removeProperty("--chat-viewport-height");
      shell.style.removeProperty("--chat-viewport-top");
    };

    const updateViewport = () => {
      frame = undefined;
      // Safari 弹出键盘只缩小视觉视口；聊天外壳跟随它，避免底栏留在键盘下。
      if (viewport.scale !== 1) {
        clearViewport();
        return;
      }
      const nextHeight = Math.round(viewport.height);
      const nextTop = Math.round(viewport.offsetTop);
      if (height !== nextHeight) {
        height = nextHeight;
        shell.style.setProperty("--chat-viewport-height", `${height}px`);
      }
      if (top !== nextTop) {
        top = nextTop;
        shell.style.setProperty("--chat-viewport-top", `${top}px`);
      }
    };
    // 键盘动画会在一次绘制前同时发出 resize 和 scroll，只读取最后的可视区。
    const scheduleUpdate = () => {
      frame ??= window.requestAnimationFrame(updateViewport);
    };

    updateViewport();
    viewport.addEventListener("resize", scheduleUpdate);
    viewport.addEventListener("scroll", scheduleUpdate);
    return () => {
      viewport.removeEventListener("resize", scheduleUpdate);
      viewport.removeEventListener("scroll", scheduleUpdate);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      clearViewport();
    };
  }, [compact]);

  return { compact, shellRef };
}
