// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  RemoteConversationAvailability,
  useRemoteConversationAvailable,
} from "../../../packages/ui/src/v4/RemoteConversationAvailability.js";
import { render } from "../support/render.js";
import { installDomStubs } from "./fakeTransport.js";

installDomStubs();

function Consumer() {
  const available = useRemoteConversationAvailable();
  return <span data-available={String(available)}>{String(available)}</span>;
}

describe("RemoteConversationAvailability", () => {
  it("无 Provider 时缺省可用（本地工作区不误报断连）", () => {
    const { container } = render(<Consumer />);
    expect(container.querySelector("[data-available]")?.textContent).toBe("true");
  });

  it("available 时子内容完整渲染且不加降透明", () => {
    const { container } = render(
      <RemoteConversationAvailability available>
        <Consumer />
        <p>历史消息正文</p>
      </RemoteConversationAvailability>,
    );
    expect(container.textContent).toContain("历史消息正文");
    expect(container.querySelector("[data-available]")?.textContent).toBe("true");
    expect(container.innerHTML).not.toContain("opacity-60");
  });

  it("断连时子内容仍在 DOM 可读（仅降透明，不 inert 整棵子树）", () => {
    const { container } = render(
      <RemoteConversationAvailability available={false}>
        <Consumer />
        <p>断连前已读消息</p>
      </RemoteConversationAvailability>,
    );
    expect(container.querySelector("[data-available]")?.textContent).toBe("false");
    // 保留已读历史：文本仍在、无 inert 属性（否则无法滚动/选中已读内容）。
    expect(container.textContent).toContain("断连前已读消息");
    expect(container.querySelector("[inert]")).toBeNull();
    expect(container.innerHTML).toContain("opacity-60");
  });

  it("可用性切换时消费者同步更新", async () => {
    const { container, rerender } = render(
      <RemoteConversationAvailability available={false}>
        <Consumer />
      </RemoteConversationAvailability>,
    );
    expect(container.querySelector("[data-available]")?.textContent).toBe("false");
    rerender(
      <RemoteConversationAvailability available>
        <Consumer />
      </RemoteConversationAvailability>,
    );
    expect(container.querySelector("[data-available]")?.textContent).toBe("true");
  });
});
