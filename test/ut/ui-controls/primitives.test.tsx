// @vitest-environment jsdom
import { act, useState } from "react";
import { describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert.js";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from "@/components/ui/avatar.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import {
  ButtonGroup,
  ButtonGroupSeparator,
  ButtonGroupText,
} from "@/components/ui/button-group.js";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { Progress } from "@/components/ui/progress.js";
import { Separator } from "@/components/ui/separator.js";
import { Spinner } from "@/components/ui/spinner.js";
import { Switch } from "@/components/ui/switch.js";
import { Textarea } from "@/components/ui/textarea.js";
import { FlipMetricValue } from "@/components/ui/flip-metric-value.js";
import { GlmMonochromeIcon } from "@/components/ui/GlmMonochromeIcon.js";
import { ZCodeAboutLogo, ZCodeWordmarkLogo } from "@/components/ui/ZCodeAboutLogo.js";
import {
  DevicePlatformIcon,
  getDevicePlatformLabel,
} from "@/components/mobile-ui/DevicePlatformIcon.js";
import { ZCodeAppLogo } from "@/components/mobile-ui/ZCodeAppLogo.js";

const glmTheme = vi.hoisted(() => ({ theme: "light" as "light" | "dark" }));
vi.mock("@/store/StoreProvider.js", () => ({
  useZCodeStore: (selector: (s: { theme: string }) => unknown) =>
    selector({ theme: glmTheme.theme }),
  useZCodeStoreWithDefault: (
    selector: (s: { performanceMode: boolean }) => unknown,
    fallback: unknown,
  ) => {
    try {
      return selector({ performanceMode: false });
    } catch {
      return fallback;
    }
  },
  StoreProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function click(el: Element | null | undefined) {
  if (!el) throw new Error("missing click target");
  act(() => {
    (el as HTMLElement).click();
  });
}
function intl(node: React.ReactNode) {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

describe("Button", () => {
  it("fires click, exposes variant/size, disabled blocks click", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <Button variant="destructive" size="lg" onClick={onClick}>
        删除
      </Button>,
    );
    const btn = container.querySelector("button")!;
    expect(btn.dataset.variant).toBe("destructive");
    expect(btn.dataset.size).toBe("lg");
    expect(btn.textContent).toContain("删除");
    click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(
      <Button disabled onClick={onClick}>
        禁用
      </Button>,
    );
    const disabled = container.querySelector("button")!;
    expect(disabled.hasAttribute("disabled")).toBe(true);
    click(disabled);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("asChild renders child anchor with button classes and forwards click/href", () => {
    const onClick = vi.fn();
    const { container } = render(
      <Button asChild variant="link" onClick={onClick}>
        <a href="https://example.com/docs">文档</a>
      </Button>,
    );
    const a = container.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://example.com/docs");
    expect(a.dataset.slot).toBe("button");
    expect(container.querySelector("button")).toBeNull();
    click(a);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("defaults variant/size and type=submit passthrough", () => {
    const { container } = render(<Button type="submit">提交</Button>);
    const btn = container.querySelector("button")!;
    expect(btn.dataset.variant).toBe("default");
    expect(btn.dataset.size).toBe("default");
    expect(btn.type).toBe("submit");
  });
});

describe("Badge / ButtonGroup / Card / Alert / Separator", () => {
  it("Badge variants and asChild anchor", () => {
    const { container, rerender } = render(<Badge variant="destructive">失败</Badge>);
    expect(container.querySelector<HTMLElement>('[data-slot="badge"]')?.dataset.variant).toBe(
      "destructive",
    );
    expect(container.textContent).toContain("失败");
    rerender(
      <Badge asChild variant="outline">
        <a href="/x">链接徽章</a>
      </Badge>,
    );
    const a = container.querySelector("a")!;
    expect(a.dataset.slot).toBe("badge");
    expect(a.dataset.variant).toBe("outline");
  });

  it("ButtonGroup orientation, text asChild, separator orientation", () => {
    const { container } = render(
      <ButtonGroup orientation="vertical" aria-label="操作组">
        <Button>甲</Button>
        <ButtonGroupSeparator orientation="horizontal" />
        <ButtonGroupText>分组文字</ButtonGroupText>
        <ButtonGroupText asChild>
          <span>丙</span>
        </ButtonGroupText>
      </ButtonGroup>,
    );
    const group = container.querySelector<HTMLElement>('[data-slot="button-group"]')!;
    expect(group.dataset.orientation).toBe("vertical");
    expect(group.getAttribute("role")).toBe("group");
    expect(container.textContent).toContain("分组文字");
    expect(container.querySelector('[data-slot="button-group-separator"]')).not.toBeNull();
    expect(container.textContent).toContain("丙");
  });

  it("Card composition renders header/title/desc/action/content/footer and small size", () => {
    const { container } = render(
      <Card size="sm">
        <CardHeader>
          <CardTitle>标题</CardTitle>
          <CardDescription>描述</CardDescription>
          <CardAction>
            <Button size="xs">操作</Button>
          </CardAction>
        </CardHeader>
        <CardContent>正文</CardContent>
        <CardFooter>页脚</CardFooter>
      </Card>,
    );
    expect(container.querySelector<HTMLElement>('[data-slot="card"]')?.dataset.size).toBe("sm");
    for (const slot of [
      "card-header",
      "card-title",
      "card-description",
      "card-action",
      "card-content",
      "card-footer",
    ]) {
      expect(container.querySelector(`[data-slot="${slot}"]`), slot).not.toBeNull();
    }
    expect(container.textContent).toContain("正文");
    expect(container.textContent).toContain("页脚");
  });

  it("Alert variants expose role=alert and action slot; click inside action works", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <Alert variant="warning">
        <AlertTitle>注意</AlertTitle>
        <AlertDescription>请检查配置</AlertDescription>
        <AlertAction>
          <button type="button" onClick={onClick}>
            去处理
          </button>
        </AlertAction>
      </Alert>,
    );
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).toContain("注意");
    click([...container.querySelectorAll("button")].find((b) => b.textContent === "去处理"));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(
      <Alert variant="destructive">
        <AlertTitle>错误</AlertTitle>
      </Alert>,
    );
    expect(container.textContent).toContain("错误");
    expect(container.querySelector('[data-slot="alert"]')?.className).toContain("destructive");
  });

  it("Separator decorative hides from AT, non-decorative exposes orientation", () => {
    const { container, rerender } = render(<Separator orientation="vertical" />);
    const sep = container.querySelector('[data-slot="separator"]')!;
    // Radix decorative separator carries no separator role for AT
    expect(sep.getAttribute("role")).toBe("none");
    expect(sep.getAttribute("data-orientation")).toBe("vertical");
    rerender(<Separator decorative={false} />);
    const sep2 = container.querySelector('[data-slot="separator"]')!;
    expect(sep2.getAttribute("aria-hidden")).toBeNull();
    expect(sep2.getAttribute("role")).toBe("separator");
  });
});

describe("Avatar", () => {
  it("shows fallback initials when no image, badge and group count render", () => {
    const { container } = render(
      <AvatarGroup>
        <Avatar size="lg">
          <AvatarFallback>阿明</AvatarFallback>
          <AvatarBadge>3</AvatarBadge>
        </Avatar>
        <Avatar size="sm">
          <AvatarFallback>Bob</AvatarFallback>
        </Avatar>
        <AvatarGroupCount>+9</AvatarGroupCount>
      </AvatarGroup>,
    );
    expect(container.textContent).toContain("阿明");
    expect(container.textContent).toContain("+9");
    expect(container.querySelector('[data-slot="avatar-badge"]')?.textContent).toBe("3");
    expect(container.querySelector('[data-size="lg"]')).not.toBeNull();
    expect(container.querySelector('[data-size="sm"]')).not.toBeNull();
  });

  it("image avatar: fallback shown until load, image present with alt/src", async () => {
    // Radix probes loading with a detached Image; jsdom never loads it, so stub load success.
    const OriginalImage = window.Image;
    class MockImage extends EventTarget {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      set src(value: string) {
        this._src = value;
        queueMicrotask(() => {
          this.onload?.();
          this.dispatchEvent(new Event("load"));
        });
      }
      get src() {
        return this._src;
      }
    }
    vi.stubGlobal("Image", MockImage);
    try {
      const { container } = render(
        <Avatar>
          <AvatarImage src="https://example.com/a.png" alt="阿明头像" />
          <AvatarFallback>阿</AvatarFallback>
        </Avatar>,
      );
      // fallback visible while probe pending, then image replaces it
      await act(async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 10);
        await promise;
      });
      const img = container.querySelector("img");
      expect(img?.getAttribute("alt")).toBe("阿明头像");
      expect(img?.getAttribute("src")).toBe("https://example.com/a.png");
      expect(container.querySelector('[data-slot="avatar"]')).not.toBeNull();
    } finally {
      vi.stubGlobal("Image", OriginalImage);
    }
  });
});

describe("Input / Textarea / Label", () => {
  function ControlledInput() {
    const [v, setV] = useState("");
    return (
      <div>
        <Label htmlFor="name-input">名称</Label>
        <Input
          id="name-input"
          value={v}
          onChange={(e) => setV(e.currentTarget.value)}
          placeholder="输入名称"
          htmlSize={7}
        />
        <span data-testid="echo">{v || "空"}</span>
      </div>
    );
  }

  it("typing updates controlled value; label htmlFor associates; htmlSize maps to size attr", () => {
    const { container } = render(<ControlledInput />);
    const input = container.querySelector("input") as HTMLInputElement;
    expect(input.getAttribute("size")).toBe("7");
    const label = container.querySelector("label")!;
    expect(label.htmlFor).toBe("name-input");
    // jsdom does not implement label activation; association is via htmlFor pointing at the input
    expect(input.id).toBe(label.htmlFor);
    act(() => input.focus());
    expect(document.activeElement).toBe(input);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "你好世界");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="echo"]')?.textContent).toBe("你好世界");
    expect(input.value).toBe("你好世界");
  });

  it("Input sizes/type/disabled passthrough, Textarea editing", () => {
    function Harness() {
      const [t, setT] = useState("初始");
      return (
        <div>
          <Input data-testid="pw" type="password" size="lg" disabled aria-invalid />
          <Textarea
            aria-label="备注"
            value={t}
            onChange={(e) => setT(e.currentTarget.value)}
            rows={2}
          />
          <span data-testid="t-echo">{t}</span>
        </div>
      );
    }
    const { container } = render(<Harness />);
    const pw = container.querySelector('[data-testid="pw"]') as HTMLInputElement;
    expect(pw.type).toBe("password");
    expect(pw.disabled).toBe(true);
    expect(pw.getAttribute("aria-invalid")).toBe("true");
    const ta = container.querySelector("textarea") as HTMLTextAreaElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(ta, "多行\n备注");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="t-echo"]')?.textContent).toBe("多行\n备注");
  });
});

describe("Checkbox / Switch", () => {
  it("Checkbox toggles checked state and reports changes; indeterminate renders minus", () => {
    const onChange = vi.fn();
    function Harness() {
      const [v, setV] = useState<boolean | "indeterminate">(false);
      return (
        <div>
          <Checkbox
            aria-label="全选"
            checked={v}
            onCheckedChange={(next) => {
              setV(next);
              onChange(next);
            }}
          />
          <span data-testid="state">{String(v)}</span>
        </div>
      );
    }
    const { container, rerender } = render(<Harness />);
    const box = container.querySelector('[data-slot="checkbox"]')!;
    expect(box.getAttribute("data-state")).toBe("unchecked");
    click(box);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(container.querySelector('[data-testid="state"]')?.textContent).toBe("true");
    expect(container.querySelector('[data-slot="checkbox"]')?.getAttribute("data-state")).toBe(
      "checked",
    );
    rerender(<Checkbox aria-label="部分" checked="indeterminate" disabled />);
    const ind = container.querySelector('[data-slot="checkbox"]')!;
    expect(ind.getAttribute("data-state")).toBe("indeterminate");
    expect((ind as HTMLButtonElement).disabled).toBe(true);
  });

  it("Switch toggles, reports, disabled blocks, sm size attr", () => {
    const onChange = vi.fn();
    function Harness() {
      const [on, setOn] = useState(false);
      return (
        <Switch
          aria-label="深色模式"
          size="sm"
          checked={on}
          onCheckedChange={(next) => {
            setOn(next);
            onChange(next);
          }}
        />
      );
    }
    const { container, rerender } = render(<Harness />);
    const sw = container.querySelector<HTMLElement>('[data-slot="switch"]')!;
    expect(sw.dataset.size).toBe("sm");
    expect(sw.getAttribute("data-state")).toBe("unchecked");
    click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(container.querySelector('[data-slot="switch"]')?.getAttribute("data-state")).toBe(
      "checked",
    );
    expect(sw.getAttribute("aria-checked")).toBe("true");
    rerender(<Switch aria-label="禁用开关" disabled defaultChecked={false} />);
    const disabled = container.querySelector('[data-slot="switch"]')!;
    click(disabled);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("Checkbox checkIconStrokeWidth applies non-scaling class", () => {
    const { container } = render(<Checkbox checked checkIconStrokeWidth={3} aria-label="x" />);
    const icon = container.querySelector('[data-slot="checkbox-checked-icon"]');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("class")).toContain("vector-effect");
  });
});

describe("Progress", () => {
  it("clamps value, indeterminate when null, segments filter/clamp/render", () => {
    const { container, rerender } = render(<Progress value={150} aria-label="上传" />);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "100",
    );
    rerender(<Progress value={-20} />);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "0",
    );
    rerender(<Progress value={null} />);
    expect(
      container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"),
    ).toBeNull();
    rerender(
      <Progress
        value={80}
        segments={[
          { id: "a", percent: 0.5, className: "bg-red-500" },
          { id: "b", percent: 0, className: "bg-green-500" },
          { id: "c", percent: 2, className: "bg-blue-500" },
          { id: "d", percent: -1 },
        ]}
      />,
    );
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "80",
    );
    const spans = [...container.querySelectorAll('[data-slot="progress-indicator"] span')];
    expect(spans).toHaveLength(2);
    expect(spans[0]?.getAttribute("style")).toContain("flex-basis: 50%");
    expect(spans[1]?.getAttribute("style")).toContain("flex-basis: 100%");
  });

  it("indicatorClassName only when value > 0 with segments absent", () => {
    const { container, rerender } = render(<Progress value={0} indicatorClassName="bg-danger" />);
    expect(container.querySelector('[data-slot="progress-indicator"]')?.className).not.toContain(
      "bg-danger",
    );
    rerender(<Progress value={33} indicatorClassName="bg-danger" />);
    expect(container.querySelector('[data-slot="progress-indicator"]')?.className).toContain(
      "bg-danger",
    );
    expect(
      container.querySelector('[data-slot="progress-indicator"]')?.getAttribute("style"),
    ).toContain("width: 33%");
  });
});

describe("Spinner / FlipMetricValue / logos", () => {
  it("Spinner exposes status role with loading label from intl", () => {
    const { container } = render(intl(<Spinner className="spin-x" />));
    const el = container.querySelector('[role="status"]')!;
    expect(el).not.toBeNull();
    expect(el.getAttribute("aria-label")).toBeTruthy();
    expect(el.getAttribute("class")).toContain("spin-x");
  });

  it("FlipMetricValue exposes full value to AT/title and renders each char; animateInitial attr", () => {
    const { container, rerender } = render(
      <FlipMetricValue value="12:30.5K" animateInitial className="metric-x" />,
    );
    const root = container.querySelector<HTMLElement>('[role="text"]')!;
    expect(root.getAttribute("aria-label")).toBe("12:30.5K");
    expect(root.getAttribute("title")).toBe("12:30.5K");
    expect(root.dataset.animateInitial).toBe("true");
    expect(root.className).toContain("metric-x");
    expect(container.textContent).toContain("12:30.5K");
    rerender(<FlipMetricValue value="" />);
    const empty = container.querySelector('[role="text"]')!;
    expect(empty.getAttribute("aria-label")).toBe("");
    rerender(<FlipMetricValue value="abc" />);
    expect(container.textContent).toContain("abc");
  });

  it("About/Wordmark logos are decorative svgs with merged class", () => {
    const { container, rerender } = render(<ZCodeAboutLogo className="logo-x" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("class")).toContain("logo-x");
    expect(svg.querySelectorAll("path")).toHaveLength(3);
    rerender(<ZCodeWordmarkLogo />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelectorAll("path").length).toBeGreaterThanOrEqual(4);
  });

  it("ZCodeAppLogo img is decorative, non-draggable, stable hook", () => {
    const { container } = render(<ZCodeAppLogo className="app-logo-x" />);
    const img = container.querySelector("img")!;
    expect(img.dataset.appLogo).toBe("zcode");
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("aria-hidden")).toBe("true");
    expect(img.draggable).toBe(false);
    expect(img.className).toContain("app-logo-x");
  });

  it("GlmMonochromeIcon picks dark/light asset and filter by store theme", () => {
    glmTheme.theme = "light";
    const { container, rerender } = render(<GlmMonochromeIcon alt="GLM" className="glm-x" />);
    const img = container.querySelector("img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("alt")).toBe("GLM");
    expect(img.getAttribute("aria-hidden")).toBeNull();
    expect(img.className).toContain("glm-x");
    expect(img.style.filter).toContain("grayscale(1)");
    expect(img.style.filter).toContain("brightness(0.74)");
    const lightSrc = img.getAttribute("src");
    glmTheme.theme = "dark";
    rerender(<GlmMonochromeIcon alt="GLM" className="glm-x" />);
    const darkImg = container.querySelector("img")!;
    expect(darkImg.getAttribute("src")).not.toBe(lightSrc);
    expect(darkImg.style.filter).toContain("brightness(1.9)");
    glmTheme.theme = "light";
  });

  it("GlmMonochromeIcon without alt is aria-hidden decorative", () => {
    const { container } = render(<GlmMonochromeIcon />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("aria-hidden")).toBe("true");
    expect(img.getAttribute("alt")).toBe("");
  });
});

describe("DevicePlatformIcon", () => {
  it("known platforms render brand svg with platform hook; unknown falls back to laptop", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const { container, unmount } = render(
        <DevicePlatformIcon platform={platform} className="plat-x" />,
      );
      const el = container.querySelector(`[data-device-platform-icon="${platform}"]`)!;
      expect(el, platform).not.toBeNull();
      expect(el.tagName.toLowerCase()).toBe("svg");
      expect(el.getAttribute("class")).toContain("plat-x");
      expect(el.querySelector("path")).not.toBeNull();
      unmount();
    }
    for (const platform of [undefined, "freebsd", "", "Darwin"] as const) {
      const { container, unmount } = render(<DevicePlatformIcon platform={platform} />);
      expect(
        container.querySelector('[data-device-platform-icon="unknown"]'),
        String(platform),
      ).not.toBeNull();
      unmount();
    }
  });

  it("getDevicePlatformLabel maps known platforms only", () => {
    expect(getDevicePlatformLabel("darwin")).toBe("macOS");
    expect(getDevicePlatformLabel("win32")).toBe("Windows");
    expect(getDevicePlatformLabel("linux")).toBe("Linux");
    expect(getDevicePlatformLabel("freebsd")).toBeUndefined();
    expect(getDevicePlatformLabel(undefined)).toBeUndefined();
    expect(getDevicePlatformLabel("")).toBeUndefined();
  });
});
