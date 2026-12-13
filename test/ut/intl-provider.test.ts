import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ZCodeIntlProvider, useZCodeIntl } from "../../packages/ui/src/i18n/IntlProvider.js";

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
