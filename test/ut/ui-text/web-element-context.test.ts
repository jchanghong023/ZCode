import { describe, expect, it } from "bun:test";
import { parsePromptWebElementContexts } from "../../../packages/ui/src/lib/webElementContext.js";

const scope = { workspacePath: "/project", workspaceIdentity: "project-42" };

describe("restoring web element attachments from prompt history", () => {
  it("keeps valid items in order across incomplete entries and preserves inline versus attachment identity", () => {
    const body = "Compare zcode-element://edit-7 with the link.";
    const text = [
      `${body}  `,
      "",
      "# Web page elements:",
      "",
      "## Element 7",
      "URL: https://example.test/settings",
      "Title: Settings",
      "Tag: button",
      "Reference: zcode-element://edit-7",
      "Display: inline-flex",
      "## Element 8",
      "Tag: aside",
      "## Element 11",
      "URL: https://example.test/help",
      "Tag: a",
      "Reference: https://example.test/not-an-inline-id",
      "Text:",
      "```",
      "  Documentation  ",
      "```",
    ].join("\n");
    const result = parsePromptWebElementContexts(text, scope);
    expect(result.visibleContent).toBe(body);
    expect(result.webElementContexts).toEqual([
      expect.objectContaining({
        ...scope,
        ordinal: 7,
        id: "edit-7",
        inline: true,
        tagName: "button",
        pageUrl: "https://example.test/settings",
        pageTitle: "Settings",
        style: { display: "inline-flex" },
      }),
      expect.objectContaining({
        ...scope,
        ordinal: 11,
        id: "parsed-web-element-3-a",
        tagName: "a",
        pageUrl: "https://example.test/help",
        text: "Documentation",
        style: undefined,
        nearbyText: undefined,
        htmlExcerpt: undefined,
      }),
    ]);
    expect(result.webElementContexts[1]?.inline).toBeUndefined();
  });

  it("restores a context-only message without displaying the serialized attachment as chat text", () => {
    const text = "# Web page elements:\n\n## Element 2\nURL: https://example.test/\nTag: main";
    expect(parsePromptWebElementContexts(text, scope)).toEqual({
      visibleContent: "",
      webElementContexts: [
        expect.objectContaining({ ordinal: 2, pageUrl: "https://example.test/", tagName: "main" }),
      ],
    });
  });
});
