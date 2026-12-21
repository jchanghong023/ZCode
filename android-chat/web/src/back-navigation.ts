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

function openOverlayContains(target: EventTarget | null): boolean {
  // Radix 菜单、弹窗等展开内容带 data-state="open"；焦点在其中时仍先关闭该层。
  return target instanceof Element && target.closest('[data-state="open"]') !== null;
}

function handleBack(): boolean {
  const cancelTeamExit = document.querySelector<HTMLButtonElement>(
    '[data-chat-team-exit][data-state="open"] [data-chat-team-cancel]',
  );
  if (cancelTeamExit) {
    // 返回只取消退出确认，不能落到生成中的会话上并被当作停止生成。
    cancelTeamExit.click();
    return true;
  }
  // 合成 Esc 会走 Radix 的关闭链路，但不会触发浏览器原生 dialog 的默认取消操作。
  const settings =
    document.querySelector<HTMLDialogElement>(".android-chat-settings[open]") ??
    document.querySelector<HTMLDialogElement>(".level-dialog[open]");
  if (settings) {
    if (settings.dispatchEvent(new Event("cancel", { cancelable: true }))) settings.close();
    return true;
  }
  // Bug 原因：面板展开时焦点通常留在正文输入框，而运行中的回合会在窗口层把这次 Esc
  // 当作「停止生成」并 preventDefault，下面基于焦点的派发因此提前返回，面板收不起来。
  // 规格的返回层级是「菜单或弹窗 → 状态／待办面板 → 会话列表」，所以焦点不在展开的
  // 菜单/弹窗内时，先让面板处理 Esc，再交回焦点元素。
  const collapse = document.querySelector("[data-status-panel-collapse]");
  const collapsible = Boolean(collapse?.getClientRects().length);
  if (
    collapse &&
    collapsible &&
    !openOverlayContains(document.activeElement) &&
    pressEscape(collapse)
  )
    return true;
  // 聊天主界面不能派发 Esc：生成中会误停回复，空闲时则可能交回系统退出。
  const openSessions = document.querySelector<HTMLButtonElement>(
    '.chat-shell[data-mobile-view="chat"] button[aria-controls="chat-sessions"]',
  );
  if (
    !openSessions ||
    openOverlayContains(document.activeElement) ||
    document.querySelector('[role="listbox"], [role="menu"], [role="dialog"][data-state="open"]')
  ) {
    if (pressEscape(document.activeElement ?? document.body)) return true;
  }
  // 状态面板可能没有焦点（例如点按后仍保留正文焦点）。复用其键盘收起操作。
  if (collapse && collapsible && pressEscape(collapse)) return true;
  if (openSessions) {
    openSessions.click();
    return true;
  }
  // 触控后焦点可能不在侧栏，回退仍应关闭当前可见的会话列表。
  const sidebar = document.querySelector('.chat-shell[data-mobile-view="sessions"] #chat-sessions');
  return sidebar ? pressEscape(sidebar) : false;
}

Object.assign(window, { zcodeAndroidBack: handleBack });
