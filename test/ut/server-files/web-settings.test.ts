import { describe, expect, it, vi } from "bun:test";
import { createDefaultWebAppSettings, type WebAppSettings } from "@zcode/services";
import { WebSettings } from "../../../packages/server/src/web-settings.js";

function saved(patch: Partial<WebAppSettings>): WebAppSettings {
  return { ...createDefaultWebAppSettings(), ...patch };
}

type UpdateFn = (patch: unknown, ...extra: unknown[]) => Promise<void>;

function update(settings: WebSettings): UpdateFn {
  return settings.update.bind(settings) as UpdateFn;
}

describe("WebSettings defaults", () => {
  it("starts from defaults without leaking host-only fields", async () => {
    const settings = new WebSettings();
    const value = await settings.get();
    expect(value.theme).toBeDefined();
    for (const key of [
      "httpProxy",
      "recentProjects",
      "dataBaseDir",
      "sourceServers",
      "desktopZoomLevel",
      "keepAwakeWhileRunning",
    ]) {
      expect(Object.hasOwn(value, key), key).toBe(false);
    }
  });

  it("applies a valid saved patch over defaults", async () => {
    const settings = new WebSettings(saved({ theme: "dark", uiFontSizePx: 14 }));
    const value = await settings.get();
    expect(value.theme).toBe("dark");
    expect(value.uiFontSizePx).toBe(14);
  });

  it("rejects invalid or host-only saved settings at construction", () => {
    expect(() => new WebSettings({ theme: "no-such-theme" } as never)).toThrow();
    expect(() => new WebSettings({ httpProxy: "http://x" } as never)).toThrow();
    expect(() => new WebSettings({ unknownField: 1 } as never)).toThrow();
  });

  it("returns a deep clone that callers cannot use to mutate stored state", async () => {
    const settings = new WebSettings();
    await settings.update({ shortcutBindings: { save: ["ctrl+s"] } });
    const leaked = await settings.get();
    leaked.shortcutBindings?.["save"]?.push("ctrl+p");
    leaked.shortcutBindings = { replaced: ["x"] };
    const again = await settings.get();
    expect(again.shortcutBindings).toEqual({ save: ["ctrl+s"] });
  });
});

describe("WebSettings update", () => {
  it("merges a validated patch atomically and persists the merged settings", async () => {
    const persist = vi.fn();
    const settings = new WebSettings(saved({ theme: "light", locale: "en-US" }), persist);
    await settings.update({ theme: "dark" });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist.mock.calls[0]?.[0]).toMatchObject({ theme: "dark", locale: "en-US" });
    const value = await settings.get();
    expect(value.theme).toBe("dark");
    expect(value.locale).toBe("en-US");
  });

  it("rejects extra arguments before validating or persisting", async () => {
    const persist = vi.fn();
    const settings = new WebSettings(saved({ theme: "light" }), persist);
    await expect(update(settings)({ theme: "dark" }, { theme: "system" })).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      publicMessage: true,
    });
    expect(persist).not.toHaveBeenCalled();
    expect((await settings.get()).theme).toBe("light");
  });

  it("rejects invalid values and unknown/host-only keys without changing state", async () => {
    const persist = vi.fn();
    const settings = new WebSettings(saved({ theme: "light", uiFontSizePx: 13 }), persist);
    await expect(settings.update({ uiFontSizePx: 11 })).rejects.toThrow();
    await expect(settings.update({ uiFontSizePx: 21 })).rejects.toThrow();
    await expect(update(settings)({ httpProxy: "http://proxy" })).rejects.toThrow();
    await expect(update(settings)({ totallyUnknown: true })).rejects.toThrow();
    expect(persist).not.toHaveBeenCalled();
    const value = await settings.get();
    expect(value.theme).toBe("light");
    expect(value.uiFontSizePx).toBe(13);
  });

  it("keeps previous settings when persistence fails", async () => {
    const failure = new Error("disk full");
    const persist = vi.fn(() => {
      throw failure;
    });
    const settings = new WebSettings(saved({ theme: "light" }), persist);
    await expect(settings.update({ theme: "dark" })).rejects.toBe(failure);
    expect((await settings.get()).theme).toBe("light");
  });

  it("rejects provider-family domain fields as host-only web settings", async () => {
    const settings = new WebSettings();
    await expect(update(settings)({ providerFamilyDomain: "zai" })).rejects.toThrow();
    await expect(update(settings)({ providerFamilyDomainUpdatedAt: 1 })).rejects.toThrow();
    expect(
      ((await settings.get()) as unknown as Record<string, unknown>)["providerFamilyDomain"],
    ).toBeUndefined();
  });

  it("accepts an empty patch as a no-op merge that still persists current settings", async () => {
    const persist = vi.fn();
    const settings = new WebSettings(saved({ theme: "dark" }), persist);
    await settings.update({});
    expect(persist).toHaveBeenCalledTimes(1);
    expect((await settings.get()).theme).toBe("dark");
  });
});
