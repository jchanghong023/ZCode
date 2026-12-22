// @vitest-environment jsdom
import { REQUEST_VERIFICATION_CONFIG_NETWORK, type ZCodeApiRetryStatus } from "@zcode/shared";
import { act } from "react";
import type { IntlInstance } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { ChatApiRetryStatus } from "../../../packages/ui/src/chat-input-toolbar/display.js";
import { ComposerEffortHeading } from "../../../packages/ui/src/chat-input-toolbar/ComposerEffortHeading.js";
import { ComposerTriggerTransition } from "../../../packages/ui/src/chat-input-toolbar/ComposerTriggerTransition.js";
import { RollingToolbarLabel } from "../../../packages/ui/src/chat-input-toolbar/RollingToolbarLabel.js";
import { render } from "../support/render.js";

// Motion keeps a single subscription to the OS preference for the life of the page.
const systemMotion = Object.assign(new EventTarget(), { matches: false });
function stubMatchMedia(reduced: boolean) {
  systemMotion.matches = reduced;
  systemMotion.dispatchEvent(new Event("change"));
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) =>
      query === "(prefers-reduced-motion)"
        ? systemMotion
        : {
            matches: reduced,
            media: query,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
          },
    ),
  );
}

const intl: IntlInstance = {
  formatMessage: ({ id }, values) => (values ? `${id}:${values.attempt}/${values.maxRetries}` : id),
};

const retry: ZCodeApiRetryStatus = {
  kind: "api_retry",
  attempt: 2,
  maxRetries: 5,
  retryDelayMs: 1200,
  errorStatus: null,
  error: "Connection timed out",
};

beforeEach(() => {
  stubMatchMedia(false);
});

describe("RollingToolbarLabel", () => {
  it("renders the label as an animated motion span with a title", () => {
    const { container } = render(<RollingToolbarLabel label="GPT-5" />);
    expect(container.textContent).toContain("GPT-5");
    expect(container.querySelector("span")?.getAttribute("title")).toBe("GPT-5");
  });

  it("updates to the new label on rerender", () => {
    const view = render(<RollingToolbarLabel label="High" />);
    view.rerender(<RollingToolbarLabel label="Low" />);
    expect(view.container.textContent).toContain("Low");
  });

  it("updates a label immediately under reduced motion, including with a legacy preference listener", () => {
    const addListener = vi.fn<(listener: () => void) => void>();
    const removeListener = vi.fn<(listener: () => void) => void>();
    const media = { matches: false, addListener, removeListener };
    vi.stubGlobal("matchMedia", () => media);
    const view = render(<RollingToolbarLabel label="Low" />);
    const preferenceChanged = addListener.mock.lastCall?.[0];
    if (!preferenceChanged) throw new Error("legacy motion preference listener not registered");
    act(() => {
      media.matches = true;
      preferenceChanged();
    });
    view.rerender(<RollingToolbarLabel label="Medium" />);
    expect(view.container.textContent).toBe("Medium");
    expect(view.container.querySelector('[title="Medium"] > span')?.textContent).toBe("Medium");
    view.unmount();
    expect(removeListener).toHaveBeenCalledWith(preferenceChanged);
  });

  it("still updates the chosen label in a browser without a media query API", () => {
    vi.stubGlobal("matchMedia", undefined);
    const view = render(<RollingToolbarLabel label="Original" />);
    view.rerender(<RollingToolbarLabel label="Changed" />);
    expect(view.container.querySelector('[title="Changed"]')?.textContent).toContain("Changed");
  });
});

describe("ComposerTriggerTransition", () => {
  it("marks the closed frame and renders children", () => {
    const { container } = render(
      <ComposerTriggerTransition open={false}>
        <span>model-name</span>
      </ComposerTriggerTransition>,
    );
    expect(container.textContent).toContain("model-name");
    expect(container.querySelector('[data-composer-trigger-frame="closed"]')).toBeTruthy();
  });

  it("switches to the open frame when open flips", () => {
    const view = render(
      <ComposerTriggerTransition open={false}>
        <span>closed-content</span>
      </ComposerTriggerTransition>,
    );
    view.rerender(
      <ComposerTriggerTransition open>
        <span>open-content</span>
      </ComposerTriggerTransition>,
    );
    expect(view.container.querySelector('[data-composer-trigger-frame="open"]')).toBeTruthy();
    expect(view.container.textContent).toContain("open-content");
  });
});

it("opening with reduced motion keeps the new trigger label opaque during the transition", () => {
  stubMatchMedia(true);
  const view = render(
    <ComposerTriggerTransition open={false}>
      <span>Closed model</span>
    </ComposerTriggerTransition>,
  );
  view.rerender(
    <ComposerTriggerTransition open>
      <span>Choose a model</span>
    </ComposerTriggerTransition>,
  );
  const frame = view.container.querySelector<HTMLElement>('[data-composer-trigger-frame="open"]');
  expect(frame?.textContent).toBe("Choose a model");
  expect(frame?.style.opacity).toBe("1");
});

describe("ComposerEffortHeading", () => {
  it("renders label, current value and optional shortcut badge", () => {
    const { container } = render(
      <ComposerEffortHeading label="Effort" value="High" shortcut="Ctrl+T" />,
    );
    expect(container.textContent).toContain("Effort");
    expect(container.textContent).toContain("High");
    expect(
      container.querySelector('[data-testid="composer-effort-shortcut"]')?.textContent,
    ).toContain("Ctrl+T");
    expect(
      container.querySelector('[data-testid="composer-thought-value"]')?.textContent,
    ).toContain("High");
  });

  it("omits the shortcut badge when none is given", () => {
    const { container } = render(<ComposerEffortHeading label="Effort" value="—" />);
    expect(container.querySelector('[data-testid="composer-effort-shortcut"]')).toBeNull();
  });
});

describe("ChatApiRetryStatus", () => {
  it("renders nothing when there is no retry state", () => {
    const { container } = render(<ChatApiRetryStatus apiRetry={null} intl={intl} locale="en-US" />);
    expect(container.textContent).toBe("");
  });

  it("renders attempt/maxRetries in the title and body", () => {
    const { container } = render(
      <ChatApiRetryStatus apiRetry={retry} intl={intl} locale="en-US" />,
    );
    expect(container.textContent).toContain("chat.apiRetryStatus:2/5");
    expect(container.querySelector("span")?.getAttribute("title")).toBe("chat.apiRetryStatus:2/5");
  });

  it("appends the HTTP status to the title when present", () => {
    const { container } = render(
      <ChatApiRetryStatus
        apiRetry={{ ...retry, attempt: 1, maxRetries: 3, errorStatus: 503 }}
        intl={intl}
        locale="en-US"
      />,
    );
    expect(container.querySelector("span")?.getAttribute("title")).toBe(
      "chat.apiRetryStatus:1/3 · HTTP 503",
    );
  });

  it("uses the config-read retry copy for the network verification error", () => {
    const { container } = render(
      <ChatApiRetryStatus
        apiRetry={{
          ...retry,
          attempt: 3,
          maxRetries: 4,
          error: REQUEST_VERIFICATION_CONFIG_NETWORK,
        }}
        intl={intl}
        locale="en-US"
      />,
    );
    expect(container.textContent).toContain("chat.configReadRetryStatus:3/4");
  });
});
