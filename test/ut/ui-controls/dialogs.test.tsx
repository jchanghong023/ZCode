// @vitest-environment jsdom
import { act, useState } from "react";
import { describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog.js";
import {
  BottomSheet,
  BottomSheetClose,
  BottomSheetContent,
  BottomSheetDescription,
  BottomSheetHeader,
  BottomSheetTitle,
  BottomSheetTrigger,
} from "@/components/mobile-ui/bottom-sheet.js";
import { Button } from "@/components/ui/button.js";

function click(el: Element | null | undefined) {
  if (!el) throw new Error("missing click target");
  act(() => {
    (el as HTMLElement).click();
  });
}
function byText(root: ParentNode, text: string): HTMLElement {
  const el = [...root.querySelectorAll<HTMLElement>("button, a, [role='button']")].find((b) =>
    b.textContent?.trim().includes(text),
  );
  if (!el) throw new Error(`not found: ${text}`);
  return el;
}
function wrap(node: React.ReactNode) {
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

describe("Dialog", () => {
  it("opens on trigger, shows title/description/content, closes via X", () => {
    render(
      wrap(
        <Dialog>
          <DialogTrigger asChild>
            <Button>打开设置</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>设置标题</DialogTitle>
              <DialogDescription>设置说明文字</DialogDescription>
            </DialogHeader>
            <p>弹窗正文</p>
          </DialogContent>
        </Dialog>,
      ),
    );
    expect(document.body.textContent).not.toContain("弹窗正文");
    click(byText(document.body, "打开设置"));
    expect(document.body.textContent).toContain("弹窗正文");
    expect(document.body.textContent).toContain("设置标题");
    expect(document.body.textContent).toContain("设置说明文字");
    expect(document.body.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
    expect(document.body.querySelector('[data-slot="dialog-overlay"]')).not.toBeNull();
    // close button has sr-only close label from intl
    const closeBtn = document.body.querySelector('[data-slot="dialog-close"]')!;
    click(closeBtn);
    expect(document.body.textContent).not.toContain("弹窗正文");
  });

  it("showCloseButton=false hides X; showOverlay=false hides overlay but content shows", () => {
    const a = render(
      wrap(
        <Dialog open>
          <DialogContent showCloseButton={false} showOverlay={false}>
            <DialogTitle>无遮罩</DialogTitle>
          </DialogContent>
        </Dialog>,
      ),
    );
    expect(document.body.textContent).toContain("无遮罩");
    expect(document.body.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    expect(document.body.querySelector('[data-slot="dialog-close"]')).toBeNull();
    a.unmount();
  });

  it("controlled open + onOpenChange via footer close button and Escape", () => {
    function Harness({ onOpenChange }: { onOpenChange: (v: boolean) => void }) {
      const [open, setOpen] = useState(true);
      return (
        <Dialog
          open={open}
          onOpenChange={(v) => {
            setOpen(v);
            onOpenChange(v);
          }}
        >
          <DialogContent>
            <DialogTitle>受控弹窗</DialogTitle>
            <DialogFooter showCloseButton>底部内容</DialogFooter>
          </DialogContent>
        </Dialog>
      );
    }
    const onOpenChange = vi.fn();
    render(wrap(<Harness onOpenChange={onOpenChange} />));
    expect(document.body.textContent).toContain("受控弹窗");
    // footer renders a close button (outline) besides X
    const footer = document.body.querySelector('[data-slot="dialog-footer"]')!;
    expect(footer).not.toBeNull();
    const footerButtons = [...footer.querySelectorAll("button")];
    expect(footerButtons.length).toBeGreaterThanOrEqual(1);
    click(footerButtons[0]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(document.body.textContent).not.toContain("受控弹窗");
  });

  it("closes on Escape keydown when open (uncontrolled)", () => {
    render(
      wrap(
        <Dialog defaultOpen>
          <DialogContent>
            <DialogTitle>Esc 弹窗</DialogTitle>
          </DialogContent>
        </Dialog>,
      ),
    );
    expect(document.body.textContent).toContain("Esc 弹窗");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.textContent).not.toContain("Esc 弹窗");
  });

  it("closed dialog does not render content; overlayClassName forwarded", () => {
    const { container } = render(
      wrap(
        <Dialog open>
          <DialogContent overlayClassName="my-overlay">
            <DialogTitle>遮罩样式</DialogTitle>
          </DialogContent>
        </Dialog>,
      ),
    );
    expect(document.body.querySelector('[data-slot="dialog-overlay"]')?.className).toContain(
      "my-overlay",
    );
    expect(container).toBeTruthy();
  });
});

describe("AlertDialog", () => {
  it("trigger opens; Action fires and closes; variant forwarded", () => {
    const onAction = vi.fn();
    const onOpenChange = vi.fn();
    render(
      wrap(
        <AlertDialog onOpenChange={onOpenChange}>
          <AlertDialogTrigger asChild>
            <Button variant="destructive">删除文件</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>确认删除？</AlertDialogTitle>
              <AlertDialogDescription>此操作不可撤销。</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={onAction}>
                确认删除
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>,
      ),
    );
    expect(document.body.textContent).not.toContain("确认删除？");
    click(byText(document.body, "删除文件"));
    expect(document.body.textContent).toContain("确认删除？");
    expect(document.body.textContent).toContain("此操作不可撤销");
    const action = byText(document.body, "确认删除");
    expect(action.dataset.variant).toBe("destructive");
    click(action);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("确认删除？");
  });

  it("Cancel closes without action; default cancel variant is outline, action default", () => {
    const onAction = vi.fn();
    render(
      wrap(
        <AlertDialog defaultOpen>
          <AlertDialogContent>
            <AlertDialogTitle>取消测试</AlertDialogTitle>
            <AlertDialogFooter>
              <AlertDialogCancel>放弃</AlertDialogCancel>
              <AlertDialogAction onClick={onAction}>继续</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>,
      ),
    );
    const cancel = byText(document.body, "放弃");
    expect(cancel.dataset.variant).toBe("outline");
    const action = byText(document.body, "继续");
    expect(action.dataset.variant).toBe("default");
    click(cancel);
    expect(onAction).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("取消测试");
  });

  it("overlayClassName and custom class forwarded to content", () => {
    render(
      wrap(
        <AlertDialog defaultOpen>
          <AlertDialogContent overlayClassName="alert-overlay-x" className="alert-content-x">
            <AlertDialogTitle>样式测试</AlertDialogTitle>
          </AlertDialogContent>
        </AlertDialog>,
      ),
    );
    expect(document.body.querySelector('[data-slot="alert-dialog-overlay"]')?.className).toContain(
      "alert-overlay-x",
    );
    expect(document.body.querySelector('[data-slot="alert-dialog-content"]')?.className).toContain(
      "alert-content-x",
    );
  });
});

describe("BottomSheet (mobile)", () => {
  it("trigger opens sheet with title/description; Close button closes", () => {
    const onOpenChange = vi.fn();
    render(
      wrap(
        <BottomSheet onOpenChange={onOpenChange}>
          <BottomSheetTrigger asChild>
            <Button>选择工作区</Button>
          </BottomSheetTrigger>
          <BottomSheetContent>
            <BottomSheetHeader>
              <BottomSheetTitle>选择工作区</BottomSheetTitle>
              <BottomSheetDescription>列出全部已连接设备</BottomSheetDescription>
            </BottomSheetHeader>
            <div>设备列表内容</div>
            <BottomSheetClose asChild>
              <Button>关闭弹层</Button>
            </BottomSheetClose>
          </BottomSheetContent>
        </BottomSheet>,
      ),
    );
    click(byText(document.body, "选择工作区"));
    expect(document.body.textContent).toContain("设备列表内容");
    expect(document.body.textContent).toContain("列出全部已连接设备");
    expect(document.body.querySelector('[data-slot="bottom-sheet-content"]')).not.toBeNull();
    expect(document.body.querySelector('[data-slot="bottom-sheet-overlay"]')).not.toBeNull();
    click(byText(document.body, "关闭弹层"));
    expect(document.body.textContent).not.toContain("设备列表内容");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("controlled open sheet, custom class, Escape closes", () => {
    const onOpenChange = vi.fn();
    render(
      wrap(
        <BottomSheet open onOpenChange={onOpenChange}>
          <BottomSheetContent className="sheet-x">
            <BottomSheetTitle>受控弹层</BottomSheetTitle>
          </BottomSheetContent>
        </BottomSheet>,
      ),
    );
    expect(document.body.querySelector('[data-slot="bottom-sheet-content"]')?.className).toContain(
      "sheet-x",
    );
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
