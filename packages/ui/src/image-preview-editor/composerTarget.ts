import type { ImageComposerTarget } from "@/image-preview-editor/contract.js";
const REQUEST_TARGET = "zcode:image-preview-composer-target";
const TARGET_CHANGED = "zcode:image-preview-composer-target-changed";
interface TargetRequest {
  target: ImageComposerTarget | null;
}
/** 同步捕获当前接收方。异步导出完成后不能重新查找，以免追加到另一会话。 */
export function captureImageComposerTarget(
  events: EventTarget = window,
): ImageComposerTarget | null {
  const detail: TargetRequest = { target: null };
  events.dispatchEvent(new CustomEvent<TargetRequest>(REQUEST_TARGET, { detail }));
  return detail.target;
}

// 注册方变动时更新按钮语义，不用是否处于聊天页面来猜测接收能力。
export function subscribeImageComposerTarget(listener: () => void): () => void {
  window.addEventListener(TARGET_CHANGED, listener);
  return () => window.removeEventListener(TARGET_CHANGED, listener);
}

export function hasImageComposerTarget(): boolean {
  return captureImageComposerTarget() !== null;
}
export function registerImageComposerTarget(
  target: ImageComposerTarget,
  events: EventTarget = window,
): () => void {
  let active = true;
  const scopedTarget: ImageComposerTarget = { append: (file) => active && target.append(file) };
  const receive = (event: Event) => {
    const request = (event as CustomEvent<TargetRequest>).detail;
    request.target ??= scopedTarget;
  };
  events.addEventListener(REQUEST_TARGET, receive);
  events.dispatchEvent(new Event(TARGET_CHANGED));
  return () => {
    active = false;
    events.removeEventListener(REQUEST_TARGET, receive);
    events.dispatchEvent(new Event(TARGET_CHANGED));
  };
}
