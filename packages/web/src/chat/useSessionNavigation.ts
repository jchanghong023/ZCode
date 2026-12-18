import { useLayoutEffect, useRef, useState, type HTMLAttributes } from "react";

export function useSessionNavigation(
  compact: boolean,
  swipeToOpenSessions: boolean | undefined,
  onOpenSessions: () => void,
) {
  const [showSessions, setShowSessions] = useState(false);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const canSwipe = swipeToOpenSessions && compact && !showSessions;
  const openSessionsButton = useRef<HTMLButtonElement>(null);
  const closeSessionsButton = useRef<HTMLButtonElement>(null);
  const sessionsWereVisible = useRef(false);

  function openSessions() {
    onOpenSessions();
    setShowSessions(true);
  }

  useLayoutEffect(() => {
    if (compact && showSessions) {
      closeSessionsButton.current?.focus();
    } else if (compact && sessionsWereVisible.current) {
      openSessionsButton.current?.focus();
    }
    sessionsWereVisible.current = compact && showSessions;
  }, [compact, showSessions]);

  const gestures: HTMLAttributes<HTMLDivElement> = canSwipe
    ? {
        onTouchStartCapture: (event) => {
          swipeStart.current = null;
          const { target, touches, currentTarget } = event;
          const touch = touches[0];
          if (touches.length !== 1 || !touch || !(target instanceof Element)) return;
          // Portal 的事件也会沿 React 树传回；只接收聊天主区内的手势。
          const main = target.closest("main");
          if (!main || !currentTarget.contains(main)) return;
          if (
            target.closest(
              'dialog, [role="dialog"], input, textarea, [contenteditable], [data-v4-composer-dock-content]',
            )
          )
            return;
          for (
            let node: Element | null = target;
            node && node !== main;
            node = node.parentElement
          ) {
            if (
              node.scrollWidth > node.clientWidth &&
              /auto|scroll/.test(getComputedStyle(node).overflowX)
            )
              return;
          }
          swipeStart.current = { x: touch.clientX, y: touch.clientY };
        },
        onTouchCancelCapture: () => {
          swipeStart.current = null;
        },
        onTouchEndCapture: ({ changedTouches, touches }) => {
          const start = swipeStart.current;
          swipeStart.current = null;
          const end = changedTouches[0];
          if (!start || !end || touches.length) return;
          const right = end.clientX - start.x;
          if (right >= 56 && right > 2 * Math.abs(end.clientY - start.y)) openSessions();
        },
      }
    : {};

  return { showSessions, setShowSessions, openSessions, openSessionsButton, closeSessionsButton, gestures };
}
