import { act } from "react";
import { onTestFinished } from "bun:test";
import { AIReqShell } from "../../../packages/ui/src/aireq/shell/AIReqShell.js";
import { writeLastSettingsSectionPreference } from "../../../packages/ui/src/lib/settingsNavigation.js";
import { createZCodeStore } from "../../../packages/ui/src/store/index.js";
import { initEmployee, mount, type FakeSource } from "../ui-projects/helpers.js";

export function initProjectFlow() {
  initEmployee();
  window.history.replaceState(null, "", "/");
  onTestFinished(() => window.history.replaceState(null, "", "/"));
}

export function mountShell(source: FakeSource) {
  const store = createZCodeStore({
    onMessage: () => ({ dispose: () => {} }),
    send: async () => {},
  });
  writeLastSettingsSectionPreference("projects");
  onTestFinished(() => writeLastSettingsSectionPreference("projects"));
  return mount(source, <AIReqShell onLogout={() => {}} />, { store });
}

export function pressEscape(target: Element) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

export function visibleDialog(title: string) {
  const dialog = [...document.body.querySelectorAll<HTMLElement>("[role='dialog']")].find(
    (element) => element.querySelector("h2")?.textContent === title,
  );
  if (!dialog) throw new Error(`Dialog not found: ${title}`);
  return dialog;
}
