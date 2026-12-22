import {
  createEditor,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  $isTextNode,
  type ParagraphNode,
  type TextNode,
  type RangeSelection,
} from "lexical";
import { describe, expect, it } from "bun:test";
import {
  $getAtomicPromptSelection,
  $getPromptMarkdown,
  $getPromptSelectionMarkdown,
} from "../../../packages/ui/src/mentions/promptSerialization.js";
import {
  $createPromptMentionNode,
  $isPromptMentionNode,
  PromptMentionNode,
} from "../../../packages/ui/src/mentions/nodes/PromptMentionNode.js";
import { getCurrentTextNodeSelection } from "../../../packages/ui/src/mentions/mentionHelpers.js";

// 无 DOM 的 headless Lexical 编辑器：只验序列化语义，不碰渲染。
function buildEditor() {
  const editor = createEditor({
    nodes: [PromptMentionNode],
    onError: (error) => {
      throw error;
    },
  });
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      const first = $createParagraphNode();
      first.append(
        $createTextNode("see "),
        $createPromptMentionNode({
          id: "m1",
          category: "files",
          label: "a.ts",
          value: "src/a.ts",
          markdown: "[a.ts](./src/a.ts)",
          data: { kind: "file", relativePath: "src/a.ts" },
        }),
        $createTextNode(" done"),
      );
      const second = $createParagraphNode();
      second.append($createTextNode("next"));
      root.append(first, second);
    },
    { discrete: true },
  );
  return editor;
}

function firstParagraph(): ParagraphNode {
  const node = $getRoot().getFirstChild();
  if (!$isElementNode(node)) throw new Error("fixture paragraph missing");
  return node as ParagraphNode;
}

function firstTextNode(paragraph: ParagraphNode = firstParagraph()): TextNode {
  const node = paragraph.getFirstChild();
  if (!$isTextNode(node)) throw new Error("fixture text node missing");
  return node;
}

function mentionNode(): PromptMentionNode {
  const node = firstParagraph().getChildAtIndex(1);
  if (!$isPromptMentionNode(node)) throw new Error("fixture mention node missing");
  return node;
}

describe("$getPromptMarkdown", () => {
  it("emits canonical mention markdown and joins paragraphs with a blank line", () => {
    const editor = buildEditor();
    editor.getEditorState().read(() => {
      expect($getPromptMarkdown()).toBe("see [a.ts](./src/a.ts) done\n\nnext");
    });
  });

  it("a paragraph-less root serializes children inline without separators", () => {
    const editor = buildEditor();
    editor.getEditorState().read(() => {
      const paragraph = $getRoot().getFirstChild();
      expect(paragraph).not.toBeNull();
      expect($getPromptMarkdown(paragraph!)).toBe("see [a.ts](./src/a.ts) done");
    });
  });
});

// 选择的创建/修改必须在可写 update 里完成；序列化读取本身两种模式都可以。
describe("$getPromptSelectionMarkdown", () => {
  it("replaces a fully covered mention with its canonical markdown", () => {
    const editor = buildEditor();
    let result = "";
    editor.update(
      () => {
        const paragraph = firstParagraph();
        const firstText = firstTextNode(paragraph);
        const mention = mentionNode();
        const selection = firstText.select(1, 4);
        selection.focus.set(mention.getKey(), mention.getTextContentSize(), "text");
        result = $getPromptSelectionMarkdown(selection);
      },
      { discrete: true },
    );
    expect(result).toBe("ee [a.ts](./src/a.ts)");
  });

  it("collapsed selections serialize to empty", () => {
    const editor = buildEditor();
    let result = "unset";
    editor.update(
      () => {
        const firstText = firstTextNode();
        result = $getPromptSelectionMarkdown(firstText.select(2, 2));
      },
      { discrete: true },
    );
    expect(result).toBe("");
  });
});

describe("getCurrentTextNodeSelection", () => {
  it("returns caret context for a collapsed text selection", () => {
    const editor = buildEditor();
    let captured: unknown;
    editor.update(
      () => {
        const firstText = firstTextNode();
        firstText.select(2, 2);
        captured = getCurrentTextNodeSelection();
      },
      { discrete: true },
    );
    expect(captured).toMatchObject({
      cursorOffset: 2,
      text: "see ",
      textBeforeCursor: "se",
      textAfterCursor: "e ",
      nodeKey: expect.any(String),
    });
  });

  it("returns null for a range selection", () => {
    const editor = buildEditor();
    let captured: unknown = null;
    editor.update(
      () => {
        const firstText = firstTextNode();
        firstText.select(1, 3);
        captured = getCurrentTextNodeSelection();
      },
      { discrete: true },
    );
    expect(captured).toBeNull();
  });
});

describe("$getAtomicPromptSelection", () => {
  it("expands a partial mention selection to the whole token", () => {
    const editor = buildEditor();
    const offsets = { anchor: -1, focus: -1 };
    editor.update(
      () => {
        const mention = mentionNode();
        const atomic = $getAtomicPromptSelection(mention.select(1, 2));
        offsets.anchor = atomic.anchor.offset;
        offsets.focus = atomic.focus.offset;
        expect(offsets.focus).toBe(mention.getTextContentSize());
      },
      { discrete: true },
    );
    expect(offsets.anchor).toBe(0);
  });

  it("does not expand a boundary merely touched at offset 0", () => {
    const editor = buildEditor();
    const offsets = { anchor: -1, focus: -1 };
    editor.update(
      () => {
        const paragraph = firstParagraph();
        const firstText = firstTextNode(paragraph);
        const mention = mentionNode();
        const selection = firstText.select(2, 4);
        selection.focus.set(mention.getKey(), 0, "text");
        const atomic = $getAtomicPromptSelection(selection);
        offsets.anchor = atomic.anchor.offset;
        offsets.focus = atomic.focus.offset;
      },
      { discrete: true },
    );
    expect(offsets).toEqual({ anchor: 2, focus: 0 });
  });

  it("collapsed selections pass through as a clone", () => {
    const editor = buildEditor();
    let captured: RangeSelection | undefined;
    let original: RangeSelection | undefined;
    editor.update(
      () => {
        const selection = mentionNode().select(1, 1);
        original = selection;
        captured = $getAtomicPromptSelection(selection);
      },
      { discrete: true },
    );
    expect(captured).not.toBe(original);
    expect(captured?.anchor.offset).toBe(1);
    expect(captured?.isCollapsed()).toBe(true);
  });
});
