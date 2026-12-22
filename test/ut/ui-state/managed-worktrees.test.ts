import { describe, expect, it, vi } from "bun:test";
import { formatWorktreeLabel } from "../../../packages/ui/src/managed-worktrees/worktreeLabel.js";
import { formatManagedWorktreeError } from "../../../packages/ui/src/managed-worktrees/managedWorktreeErrors.js";
import type { useZCodeIntl } from "../../../packages/ui/src/i18n/IntlProvider.js";

type Intl = ReturnType<typeof useZCodeIntl>["intl"];

/** Intl double that echoes the message id and its values, so label composition is observable. */
function intlDouble() {
  const formatMessage = vi.fn((descriptor: { id: string }, values?: Record<string, string>) =>
    values
      ? `${descriptor.id}|${Object.entries(values)
          .map(([key, value]) => `${key}=${value}`)
          .join(",")}`
      : descriptor.id,
  );
  const intl = { formatMessage } as unknown as Intl;
  return { intl, formatMessage };
}

describe("formatWorktreeLabel", () => {
  it("derives '<repo> · <bucket>' from the last two segments of Windows, POSIX and mixed roots", () => {
    const { intl, formatMessage } = intlDouble();
    expect(formatWorktreeLabel(intl, "C:\\worktrees\\bucket-a\\my-repo")).toBe(
      "git.managedWorktree.name|repo=my-repo,bucket=bucket-a",
    );
    expect(formatWorktreeLabel(intl, "/home/u/.zcode/worktrees/bucket-b/repo-two")).toBe(
      "git.managedWorktree.name|repo=repo-two,bucket=bucket-b",
    );
    expect(formatWorktreeLabel(intl, "C:/mixed\\seps//bucket-c\\\\repo-three/")).toBe(
      "git.managedWorktree.name|repo=repo-three,bucket=bucket-c",
    );
    expect(formatMessage).toHaveBeenCalledTimes(3);
  });

  it("accepts a minimal two-segment root and ignores trailing/repeated separators", () => {
    const { intl } = intlDouble();
    expect(formatWorktreeLabel(intl, "bucket/repo//")).toBe(
      "git.managedWorktree.name|repo=repo,bucket=bucket",
    );
  });

  it("returns null without localizing when the root is missing or has fewer than two segments", () => {
    const { intl, formatMessage } = intlDouble();
    expect(formatWorktreeLabel(intl, undefined)).toBeNull();
    expect(formatWorktreeLabel(intl, "")).toBeNull();
    expect(formatWorktreeLabel(intl, "single-segment")).toBeNull();
    expect(formatWorktreeLabel(intl, "///")).toBeNull();
    expect(formatMessage).not.toHaveBeenCalled();
  });
});

describe("formatManagedWorktreeError", () => {
  it("maps both host prefixes onto the same structured code", () => {
    const { intl } = intlDouble();
    expect(formatManagedWorktreeError(intl, new Error("project.worktree-worktree-dirty"))).toBe(
      "git.managedWorktree.error.worktree-dirty",
    );
    expect(formatManagedWorktreeError(intl, new Error("worktree.worktree-dirty"))).toBe(
      "git.managedWorktree.error.worktree-dirty",
    );
    expect(formatManagedWorktreeError(intl, "project.worktree-bucket-exhausted")).toBe(
      "git.managedWorktree.error.bucket-exhausted",
    );
  });

  it.each([
    "not-repository",
    "invalid-start-ref",
    "start-ref-missing-subdir",
    "bucket-exhausted",
    "worktree-dirty",
    "worktree-in-use",
    "not-managed",
    "local-only",
    "git-failed",
    "task-immovable",
    "unsupported-agent",
    "copy-failed",
    "session-failed",
    "carry-failed",
    "session-close-failed",
    "command-unconfirmed",
    "removing",
  ])("maps known code %s to its own message", (code) => {
    const { intl } = intlDouble();
    expect(formatManagedWorktreeError(intl, new Error(`worktree.${code}`))).toBe(
      `git.managedWorktree.error.${code}`,
    );
  });

  it("accepts a bare known code as a plain string", () => {
    const { intl } = intlDouble();
    expect(formatManagedWorktreeError(intl, "removing")).toBe("git.managedWorktree.error.removing");
  });

  it("never parses raw git text: suffixed or unknown codes fall back to the generic message", () => {
    const { intl } = intlDouble();
    const generic = "git.managedWorktree.error.generic";
    expect(formatManagedWorktreeError(intl, new Error("worktree.git-failed: exit 128"))).toBe(
      generic,
    );
    expect(formatManagedWorktreeError(intl, new Error("worktree.some-future-code"))).toBe(generic);
    expect(formatManagedWorktreeError(intl, new Error("fatal: not a git repository"))).toBe(
      generic,
    );
    expect(formatManagedWorktreeError(intl, new Error(""))).toBe(generic);
    // Prefix lookalikes do not smuggle a known code through.
    expect(formatManagedWorktreeError(intl, new Error("project.worktree-"))).toBe(generic);
    expect(formatManagedWorktreeError(intl, new Error("xworktree.worktree-dirty"))).toBe(generic);
  });

  it("recovers to the generic message for non-error throws instead of leaking values", () => {
    const { intl } = intlDouble();
    const generic = "git.managedWorktree.error.generic";
    for (const thrown of [
      null,
      undefined,
      42,
      { message: "worktree.worktree-dirty" },
      ["worktree.worktree-dirty"],
    ]) {
      expect(formatManagedWorktreeError(intl, thrown)).toBe(generic);
    }
  });
});
