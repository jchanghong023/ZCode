import { describe, expect, it } from "vitest";
import { cn } from "../../packages/ui/src/components/lib/utils.js";

const projectTitle =
  "text-ui-settings-title font-semibold tracking-tight text-foreground lg:text-ui-settings-title-lg";

describe("UI class merging", () => {
  it("keeps the project title size and ink when overriding the select trigger's defaults", () => {
    expect(cn("text-ui-base/relaxed text-foreground-subtle", projectTitle)).toBe(projectTitle);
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
