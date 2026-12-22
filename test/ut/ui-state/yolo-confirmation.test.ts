import { expect, it } from "bun:test";
import { useConfirmDialogStore } from "../../../packages/ui/src/store/confirmDialogStore.js";

it("leaving a confirmation target cancels that request without cancelling a later target", async () => {
  const firstTarget = new AbortController();
  const nextTarget = new AbortController();
  const { requestConfirmation, settleConfirmation } = useConfirmDialogStore.getState();
  try {
    const firstConfirmation = requestConfirmation(firstTarget.signal);
    firstTarget.abort();
    const nextConfirmation = requestConfirmation(nextTarget.signal);
    await expect(firstConfirmation).resolves.toBe(false);
    settleConfirmation(true);
    await expect(nextConfirmation).resolves.toBe(true);
  } finally {
    firstTarget.abort();
    nextTarget.abort();
  }
});

it("a settled target cannot cancel the next confirmation", async () => {
  const firstTarget = new AbortController();
  const nextTarget = new AbortController();
  const { requestConfirmation, settleConfirmation } = useConfirmDialogStore.getState();
  try {
    const firstConfirmation = requestConfirmation(firstTarget.signal);
    settleConfirmation(false);
    const nextConfirmation = requestConfirmation(nextTarget.signal);
    firstTarget.abort();
    settleConfirmation(true);
    await expect(firstConfirmation).resolves.toBe(false);
    await expect(nextConfirmation).resolves.toBe(true);
  } finally {
    firstTarget.abort();
    nextTarget.abort();
  }
});
