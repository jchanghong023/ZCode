function pressEscape(target: EventTarget): boolean {
  return !target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
}

function closeCurrentSurface(): boolean {
  // 合成 Esc 会走 Radix 的关闭链路，但不会触发浏览器原生 dialog 的默认取消操作。
  const settings = document.querySelector<HTMLDialogElement>(".android-chat-settings[open]");
  if (settings) {
    if (settings.dispatchEvent(new Event("cancel", { cancelable: true }))) settings.close();
    return true;
  }
  if (pressEscape(document.activeElement ?? document.body)) return true;
  // 状态面板可能没有焦点（例如点按后仍保留正文焦点）。复用其键盘收起操作。
  const collapse = document.querySelector("[data-status-panel-collapse]");
  if (collapse?.getClientRects().length && pressEscape(collapse)) return true;
  // 触控后焦点可能不在侧栏，回退仍应关闭当前可见的会话列表。
  const sidebar = document.querySelector('.chat-shell[data-mobile-view="sessions"] #chat-sessions');
  return sidebar ? pressEscape(sidebar) : false;
}

Object.assign(window, { zcodeAndroidBack: closeCurrentSurface });
