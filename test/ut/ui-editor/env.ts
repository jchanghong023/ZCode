// 必须在任何 Lexical 模块加载前导入：jsdom 缺少 InputEvent.getTargetRanges，
// Lexical 以此判断 CAN_USE_BEFORE_INPUT；补齐后 beforeinput 驱动路径与 Chromium 一致。
if (typeof InputEvent !== "undefined" && !("getTargetRanges" in InputEvent.prototype)) {
  Object.defineProperty(InputEvent.prototype, "getTargetRanges", {
    configurable: true,
    value: () => [],
  });
}

// jsdom 没有 ClipboardEvent 构造器，Lexical 粘贴处理以 instanceof 守卫；补最小实现保持同一分发路径。
if (typeof globalThis.ClipboardEvent === "undefined") {
  class ClipboardEventStub extends Event {
    clipboardData: DataTransfer | null;
    constructor(
      type: string,
      init: { bubbles?: boolean; cancelable?: boolean; clipboardData?: DataTransfer | null } = {},
    ) {
      super(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true });
      this.clipboardData = init.clipboardData ?? null;
    }
  }
  globalThis.ClipboardEvent = ClipboardEventStub as unknown as typeof ClipboardEvent;
}

// Lexical asks the browser to extend a collapsed selection by one character for Backspace.
// jsdom implements Range/Selection but not this native operation.
if (!("modify" in Selection.prototype)) {
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  Object.defineProperty(Selection.prototype, "modify", {
    configurable: true,
    value(this: Selection, alter: string, direction: string, granularity: string) {
      const { focusNode, focusOffset } = this;
      if (!(focusNode instanceof Text) || granularity !== "character") return;
      const backward = direction === "backward" || direction === "left";
      const segments = graphemes.segment(focusNode.data);
      const segment = segments.containing(backward ? focusOffset - 1 : focusOffset);
      if (!segment) return;
      const offset = backward ? segment.index : segment.index + segment.segment.length;
      if (alter === "extend") this.extend(focusNode, offset);
      else this.collapse(focusNode, offset);
    },
  });
}
