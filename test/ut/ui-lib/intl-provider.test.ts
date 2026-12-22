import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "bun:test";
import { ZCodeIntlProvider, useZCodeIntl } from "../../../packages/ui/src/i18n/IntlProvider.js";

it("keeps dollar replacement syntax literal in a tool search label", () => {
  function SearchLabel() {
    const { intl } = useZCodeIntl();
    return intl.formatMessage(
      { id: "chat.toolCall.search.findWithQuery" },
      { query: "a $& $` $' $$ b" },
    );
  }
  expect(
    renderToStaticMarkup(createElement(ZCodeIntlProvider, null, createElement(SearchLabel))),
  ).toBe("查找 a $&amp; $` $&#x27; $$ b");
});

it("does not expand placeholder-shaped text inside a parameter value", () => {
  function AheadBehind() {
    const { intl } = useZCodeIntl();
    return intl.formatMessage(
      { id: "git.actionMenu.pushDialog.aheadBehindValue" },
      { ahead: "{behind}", behind: "2" },
    );
  }
  expect(
    renderToStaticMarkup(createElement(ZCodeIntlProvider, null, createElement(AheadBehind))),
  ).toBe("领先 {behind} / 落后 2");
});
