import { isIP } from "node:net";
import { describe, expect, it } from "bun:test";
import type { AIReqPresenceSnapshot } from "@zcode/services/aireq";
import { stPresenceAccounts } from "../anonymous-allowlist.js";
import { connectST, type STClient } from "./client.js";
import { config } from "./config.js";

describe("online people through real connection lifecycle", () => {
  it("pushes unique employees and source IPs, retaining other tabs when one closes", async () => {
    const observer = await connectST();
    const clients: STClient[] = [];
    const events: AIReqPresenceSnapshot[] = [];
    const subscription = observer.services.aiReqService.onDidChange((event) => {
      if (event.type === "presence") events.push(event.snapshot);
    });
    const [firstId, secondId] = stPresenceAccounts;
    try {
      expect(await observer.call("readPresence", [])).not.toHaveProperty("employeeCount");
      const first = await connectST(firstId);
      clients.push(first);
      await expect
        .poll(() => events.at(-1)?.rows.some((row) => row.employeeId === firstId), {
          timeout: config.timeoutMs,
        })
        .toBe(true);
      const firstSnapshot = await observer.call("readPresence", []);
      const firstRows = firstSnapshot.rows.filter((row) => row.employeeId === firstId);
      expect(firstRows).toHaveLength(1);
      expect(isIP(firstRows[0]!.ip ?? "")).toBeGreaterThan(0);

      const duplicate = await connectST(firstId);
      clients.push(duplicate);
      const duplicateSnapshot = await observer.call("readPresence", []);
      expect(duplicateSnapshot.rows.filter((row) => row.employeeId === firstId)).toEqual(firstRows);

      const second = await connectST(secondId);
      clients.push(second);
      await expect
        .poll(() => events.at(-1)?.rows.map((row) => row.employeeId), {
          timeout: config.timeoutMs,
        })
        .toEqual(expect.arrayContaining([firstId, secondId]));
      await first.close();
      expect(
        (await observer.call("readPresence", [])).rows.filter((row) => row.employeeId === firstId),
      ).toEqual(firstRows);
      await duplicate.close();
      await expect
        .poll(
          async () =>
            (await observer.call("readPresence", [])).rows.some(
              (row) => row.employeeId === firstId,
            ),
          { timeout: config.timeoutMs },
        )
        .toBe(false);
      await second.close();
      await expect
        .poll(
          () =>
            events
              .at(-1)
              ?.rows.some((row) => row.employeeId === firstId || row.employeeId === secondId),
          { timeout: config.timeoutMs },
        )
        .toBe(false);
      expect(
        events.every((event, index) => index === 0 || event.revision > events[index - 1]!.revision),
      ).toBe(true);
    } finally {
      subscription.dispose();
      await Promise.allSettled(clients.map((client) => client.close()));
      await observer.close();
    }
  });
});
