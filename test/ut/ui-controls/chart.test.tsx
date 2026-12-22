// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import {
  ChartContainer,
  ChartLegendContent,
  ChartStyle,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart.js";

const config: ChartConfig = {
  revenue: { label: "营收", color: "#2563eb" },
  cost: { label: "成本", theme: { light: "#111111", dark: "#eeeeee" } },
  plain: { label: "无色系列" },
};

function TooltipHost(props: React.ComponentProps<typeof ChartTooltipContent>) {
  return (
    <ChartContainer config={config} id="tooltip-host">
      <ChartTooltipContent {...props} />
    </ChartContainer>
  );
}

describe("ChartStyle", () => {
  it("emits CSS vars for light and dark from theme, color fallback, skips uncolored", () => {
    const { container } = render(<ChartStyle id="chart-x" config={config} />);
    const css = container.querySelector("style")?.textContent ?? "";
    expect(css).toContain("[data-chart=chart-x]");
    expect(css).toContain("--color-revenue: #2563eb;");
    expect(css).toContain("--color-cost: #111111;");
    expect(css).toContain("--color-cost: #eeeeee;");
    expect(css).toContain(".dark [data-chart=chart-x]");
    expect(css).not.toContain("--color-plain");
  });

  it("renders nothing when no entry has color/theme", () => {
    const { container } = render(<ChartStyle id="chart-y" config={{ a: { label: "A" }, b: {} }} />);
    expect(container.querySelector("style")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("theme entry without matching theme key falls back to undefined omission", () => {
    const partial = {
      only: { theme: { light: "#abcabc" } } as unknown as ChartConfig[string],
    };
    const { container } = render(<ChartStyle id="chart-z" config={partial} />);
    const css = container.querySelector("style")?.textContent ?? "";
    expect(css).toContain("--color-only: #abcabc;");
    // dark has no color -> no var line for dark block besides selector
    const darkBlock = css.split(".dark")[1] ?? "";
    expect(darkBlock).not.toContain("--color-only");
  });
});

describe("ChartContainer", () => {
  it("renders slot with generated/explicit id, children area, and applies className", () => {
    const a = render(
      <ChartContainer config={config} className="my-chart">
        <div>图表内容</div>
      </ChartContainer>,
    );
    const slot = a.container.querySelector('[data-slot="chart"]');
    expect(slot).not.toBeNull();
    expect(slot?.getAttribute("data-chart")).toMatch(/^chart-/);
    expect(slot?.className).toContain("my-chart");
    a.unmount();
    const b = render(
      <ChartContainer config={config} id="sales">
        <div>图表内容</div>
      </ChartContainer>,
    );
    expect(b.container.querySelector('[data-chart="chart-sales"]')).not.toBeNull();
    expect(b.container.querySelector("style")?.textContent).toContain("[data-chart=chart-sales]");
  });
});

describe("ChartTooltipContent", () => {
  const payload = [
    {
      name: "revenue",
      value: 1234567,
      dataKey: "revenue",
      color: "#2563eb",
      payload: { fill: "#2563eb" },
    },
    { name: "cost", value: 42, dataKey: "cost", color: "#111111" },
  ] as never[];

  it("renders nothing when inactive or payload empty/missing", () => {
    const a = render(<TooltipHost active={false} payload={payload} label="一月" />);
    // container only, tooltip content absent
    expect(a.container.textContent).not.toContain("营收");
    a.unmount();
    const b = render(<TooltipHost active payload={[]} label="一月" />);
    expect(b.container.textContent).not.toContain("营收");
    b.unmount();
    const c = render(<TooltipHost active payload={undefined} label="一月" />);
    expect(c.container.textContent).not.toContain("营收");
  });

  it("shows config label for axis label and series labels, formats numbers with locale", () => {
    const { container } = render(<TooltipHost active payload={payload} label="revenue" />);
    expect(container.textContent).toContain("营收");
    expect(container.textContent).toContain("成本");
    expect(container.textContent).toContain("1,234,567");
    expect(container.textContent).toContain("42");
  });

  it("falls back to raw label string when label not a config key", () => {
    const { container } = render(<TooltipHost active payload={payload} label="2026年一月" />);
    expect(container.textContent).toContain("2026年一月");
  });

  it("hideLabel suppresses label; labelFormatter transforms value", () => {
    const a = render(<TooltipHost active payload={payload} label="2026年一月" hideLabel />);
    expect(a.container.textContent).not.toContain("2026年一月");
    a.unmount();
    const fmt = vi.fn((value: unknown) => `周期:${String(value)}`);
    const b = render(
      <TooltipHost active payload={payload} label="2026年一月" labelFormatter={fmt} />,
    );
    expect(b.container.textContent).toContain("周期:2026年一月");
    expect(fmt).toHaveBeenCalled();
  });

  it("custom formatter replaces row rendering and receives value/name/payload/index", () => {
    const formatter = vi.fn(
      (value: unknown, name: unknown) => `自定义 ${String(name)}=${String(value)}`,
    );
    const { container } = render(
      <TooltipHost active payload={payload} label="一月" formatter={formatter as never} />,
    );
    expect(container.textContent).toContain("自定义 revenue=1234567");
    expect(container.textContent).toContain("自定义 cost=42");
    expect(formatter).toHaveBeenCalledTimes(2);
  });

  it("filters type=none entries, skips null values display", () => {
    const mixed = [
      { name: "revenue", value: 10, dataKey: "revenue", color: "#000" },
      { name: "ghost", value: 999, dataKey: "ghost", type: "none" },
      { name: "cost", value: null, dataKey: "cost", color: "#111" },
    ] as never[];
    const { container } = render(<TooltipHost active payload={mixed} label="一月" />);
    expect(container.textContent).not.toContain("999");
    expect(container.textContent).toContain("成本");
    expect(container.textContent).not.toContain("null");
  });

  it("hideIndicator removes dot indicator; line/dashed indicators nest single-payload label", () => {
    const single = [{ name: "revenue", value: 5, dataKey: "revenue", color: "#2563eb" }] as never[];
    const dotted = render(<TooltipHost active payload={single} label="一月" indicator="dot" />);
    expect(dotted.container.textContent).toContain("一月");
    dotted.unmount();
    const lined = render(<TooltipHost active payload={single} label="一月" indicator="line" />);
    expect(lined.container.textContent).toContain("营收");
    expect(lined.container.textContent).toContain("5");
    lined.unmount();
    const dashed = render(<TooltipHost active payload={single} label="一月" indicator="dashed" />);
    expect(dashed.container.textContent).toContain("营收");
    dashed.unmount();
    const hidden = render(<TooltipHost active payload={single} label="一月" hideIndicator />);
    expect(hidden.container.textContent).toContain("营收");
  });

  it("nameKey/labelKey resolve config via payload fields", () => {
    const custom = [
      {
        name: "内部名",
        value: 7,
        dataKey: "revenue",
        color: "#000",
        series: "cost",
        axis: "cost",
      },
    ] as never[];
    const { container } = render(
      <TooltipHost active payload={custom} label="x" nameKey="series" labelKey="axis" />,
    );
    // labelKey=axis -> payload.axis = "cost" -> config.cost label 成本
    expect(container.textContent).toContain("成本");
  });

  it("string values render as-is; zero renders", () => {
    const p = [
      { name: "revenue", value: "abc", dataKey: "revenue" },
      { name: "cost", value: 0, dataKey: "cost" },
    ] as never[];
    const { container } = render(<TooltipHost active payload={p} label="一月" />);
    expect(container.textContent).toContain("abc");
    expect(container.textContent).toContain("0");
  });

  it("throws outside ChartContainer", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      render(<ChartTooltipContent active payload={payload as never} label="x" />),
    ).toThrow(/ChartContainer/);
    spy.mockRestore();
  });
});

describe("ChartLegendContent", () => {
  const legendPayload = [
    { value: "revenue", dataKey: "revenue", color: "#2563eb" },
    { value: "cost", dataKey: "cost", color: "#111111" },
    { value: "ghost", dataKey: "ghost", type: "none", color: "#999" },
  ] as never[];

  it("renders config labels, filters none, hides icon when requested, top vs bottom padding", () => {
    const { container, rerender } = render(
      <ChartContainer config={config}>
        <ChartLegendContent payload={legendPayload} />
      </ChartContainer>,
    );
    expect(container.textContent).toContain("营收");
    expect(container.textContent).toContain("成本");
    expect(container.textContent).not.toContain("ghost");
    rerender(
      <ChartContainer config={config}>
        <ChartLegendContent payload={legendPayload} verticalAlign="top" className="leg-x" />
      </ChartContainer>,
    );
    expect(container.querySelector(".leg-x")?.className).toContain("pb-3");
    expect(container.textContent).toContain("营收");
  });

  it("renders nothing for empty payload; icon from config replaces color box unless hideIcon", () => {
    const iconConfig: ChartConfig = {
      revenue: {
        label: "营收",
        color: "#2563eb",
        icon: () => <span data-testid="cfg-icon">★</span>,
      },
    };
    const p = [{ value: "revenue", dataKey: "revenue", color: "#2563eb" }] as never[];
    const a = render(
      <ChartContainer config={iconConfig}>
        <ChartLegendContent payload={p} />
      </ChartContainer>,
    );
    expect(a.container.textContent).toContain("★");
    a.unmount();
    const b = render(
      <ChartContainer config={iconConfig}>
        <ChartLegendContent payload={p} hideIcon />
      </ChartContainer>,
    );
    expect(b.container.textContent).not.toContain("★");
    expect(b.container.textContent).toContain("营收");
    b.unmount();
    const c = render(
      <ChartContainer config={config}>
        <ChartLegendContent payload={[]} />
      </ChartContainer>,
    );
    expect(c.container.textContent).not.toContain("营收");
    expect(c.container.querySelector('[data-slot="chart"]')?.textContent).not.toContain("营收");
  });

  it("nameKey picks alternate payload field for config lookup", () => {
    const p = [{ value: "v", dataKey: "ignored", color: "#000", series: "cost" }] as never[];
    const { container } = render(
      <ChartContainer config={config}>
        <ChartLegendContent payload={p} nameKey="series" />
      </ChartContainer>,
    );
    expect(container.textContent).toContain("成本");
  });
});
