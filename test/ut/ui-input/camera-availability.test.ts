import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  detectCameraAvailability,
  hasVideoInput,
} from "../../../packages/ui/src/lib/cameraAvailability.js";

function device(kind: string) {
  return { kind } as MediaDeviceInfo;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("camera availability", () => {
  it("recognizes a real video input but not audio-only or empty device lists", () => {
    expect(hasVideoInput([device("audioinput"), device("videoinput")])).toBe(true);
    expect(hasVideoInput([device("audioinput"), device("audiooutput")])).toBe(false);
    expect(hasVideoInput([])).toBe(false);
  });

  it("does not claim a camera when the browser has no media devices API", async () => {
    vi.stubGlobal("navigator", {});
    await expect(detectCameraAvailability()).resolves.toBe(false);
  });

  it("reports a video device without prompting for permission", async () => {
    const enumerateDevices = vi.fn().mockResolvedValue([device("videoinput")]);
    vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } });
    await expect(detectCameraAvailability()).resolves.toBe(true);
    expect(enumerateDevices).toHaveBeenCalledWith();
  });

  it("treats a failed enumeration as no camera", async () => {
    const enumerateDevices = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } });
    await expect(detectCameraAvailability()).resolves.toBe(false);
  });
});
