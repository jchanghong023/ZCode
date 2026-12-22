import { describe, expect, it } from "bun:test";
import { cn } from "../../../packages/ui/src/components/lib/utils.js";
import { AIREQ_PAGE_TITLE_CLASSNAME } from "../../../packages/ui/src/aireq/shell/pageLayout.js";

describe("UI class merging", () => {
  it("keeps the project title size and ink when overriding the select trigger's defaults", () => {
    // 直接以页面标题常量作输入，常量改名/增删类时该用例随真实标题一起校验。
    expect(cn("text-ui-base/relaxed text-foreground-subtle", AIREQ_PAGE_TITLE_CLASSNAME)).toBe(
      AIREQ_PAGE_TITLE_CLASSNAME,
    );
  });

  it("allows independent compact font size and color overrides at the same breakpoint", () => {
    expect(
      cn(
        "lg:text-ui-settings-title lg:text-foreground-subtle text-ui-xs",
        "lg:text-ui-settings-title-lg lg:text-foreground text-foreground-subtle text-ui-2xs",
      ),
    ).toBe("lg:text-ui-settings-title-lg lg:text-foreground text-foreground-subtle text-ui-2xs");
  });
});
