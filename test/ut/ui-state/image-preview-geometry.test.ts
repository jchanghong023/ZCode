import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  clampOffset,
  commitAnnotationDraft,
  redoHistory,
  undoHistory,
  updateHistory,
  zoomAtPoint,
  type Annotation,
  type History,
  type Point,
} from "../../../packages/ui/src/image-preview-editor/geometry.js";
import {
  captureImageComposerTarget,
  hasImageComposerTarget,
  registerImageComposerTarget,
  subscribeImageComposerTarget,
} from "../../../packages/ui/src/image-preview-editor/composerTarget.js";

function annotation(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: "a1",
    tool: "rectangle",
    points: [
      { x: 10, y: 10 },
      { x: 40, y: 50 },
    ],
    color: "#f00",
    width: 2,
    ...overrides,
  };
}

describe("clampOffset", () => {
  it("centers a smaller-than-viewport image at zero and clamps each axis independently", () => {
    expect(
      clampOffset({ x: 300, y: -300 }, 1, { width: 100, height: 80 }, { width: 400, height: 300 }),
    ).toEqual({ x: 0, y: 0 });
    // 放大后可 pan 的范围：x ∈ [-150, 150]，y ∈ [-50, 50]（各轴溢出量的一半）。
    expect(
      clampOffset({ x: 999, y: 50 }, 2, { width: 400, height: 200 }, { width: 500, height: 300 }),
    ).toEqual({ x: 150, y: 50 });
    expect(
      clampOffset(
        { x: -999, y: -999 },
        2,
        { width: 400, height: 200 },
        { width: 500, height: 300 },
      ),
    ).toEqual({ x: -150, y: -50 });
  });

  it("keeps in-range offsets untouched and treats an exact fit as locked", () => {
    expect(
      clampOffset({ x: 10, y: -20 }, 3, { width: 400, height: 200 }, { width: 500, height: 300 }),
    ).toEqual({ x: 10, y: -20 });
    expect(
      clampOffset({ x: 10, y: 10 }, 1, { width: 500, height: 300 }, { width: 500, height: 300 }),
    ).toEqual({ x: 0, y: 0 });
  });
});

describe("zoomAtPoint", () => {
  it("keeps the image point under the anchor fixed while changing scale", () => {
    const transform = { scale: 1, offset: { x: 20, y: 10 } };
    const anchor: Point = { x: 200, y: 150 };
    const zoomed = zoomAtPoint(transform, 2, anchor);
    expect(zoomed.scale).toBe(2);
    // (anchor - offset) / scale 是锚点下的图像坐标，缩放前后必须一致。
    expect((anchor.x - zoomed.offset.x) / zoomed.scale).toBeCloseTo(
      (anchor.x - transform.offset.x) / transform.scale,
    );
    expect((anchor.y - zoomed.offset.y) / zoomed.scale).toBeCloseTo(
      (anchor.y - transform.offset.y) / transform.scale,
    );
    expect(zoomed.offset).toEqual({ x: -160, y: -130 });
  });

  it("zooming to the same scale returns the same offset", () => {
    const transform = { scale: 1.5, offset: { x: -30, y: 40 } };
    expect(zoomAtPoint(transform, 1.5, { x: 123, y: 456 })).toEqual(transform);
  });
});

describe("annotation history", () => {
  it("updateHistory pushes the present and clears the redo future without mutating the old history", () => {
    const past0: string[] = [];
    const present0: string[] = ["one"];
    const history: History<string> = { past: [past0], present: present0, future: [["redo"]] };
    const next = updateHistory(history, ["two"]);
    expect(next).toEqual({ past: [past0, present0], present: ["two"], future: [] });
    expect(history).toEqual({ past: [past0], present: present0, future: [["redo"]] });
    expect(next.past).not.toBe(history.past);
  });

  it("undo/redo walk the stacks in order and restore the present", () => {
    const s0: string[] = [];
    const s1 = ["a"];
    const s2 = ["a", "b"];
    const s3 = ["a", "b", "c"];
    let history: History<string> = { past: [], present: s0, future: [] };
    history = updateHistory(history, s1);
    history = updateHistory(history, s2);
    history = updateHistory(history, s3);

    const undone = undoHistory(undoHistory(history));
    expect(undone.present).toBe(s1);
    expect(undone.past).toEqual([s0]);
    expect(undone.future).toEqual([s2, s3]);

    const redone = redoHistory(undone);
    expect(redone.present).toBe(s2);
    expect(redone.future).toEqual([s3]);
    expect(redoHistory(redone).present).toBe(s3);
  });

  it("undo on an empty past and redo on an empty future return the same history reference", () => {
    const empty: History<string> = { past: [], present: ["x"], future: [] };
    expect(undoHistory(empty)).toBe(empty);
    expect(redoHistory(empty)).toBe(empty);
  });

  it("committing after an undo clears the redo future", () => {
    const s0: string[] = [];
    const s1 = ["a"];
    const s2 = ["a", "b"];
    let history: History<string> = { past: [], present: s0, future: [] };
    history = updateHistory(history, s1);
    history = updateHistory(history, s2);
    const undone = undoHistory(history);
    const branched = updateHistory(undone, ["branch"]);
    expect(branched.present).toEqual(["branch"]);
    expect(branched.future).toEqual([]);
    expect(redoHistory(branched)).toBe(branched);
  });
});

describe("commitAnnotationDraft beyond the click-without-drag case", () => {
  it("appends a multi-point pen stroke and a visible text mark without copying the present array", () => {
    const existing = annotation();
    const present = [existing];
    const stroke = annotation({
      id: "pen1",
      tool: "pen",
      points: [
        { x: 1, y: 1 },
        { x: 2, y: 3 },
        { x: 4, y: 3 },
      ],
    });
    const next = commitAnnotationDraft(present, stroke, false);
    expect(next).toEqual([existing, stroke]);
    expect(next).not.toBe(present);

    const text = annotation({ id: "t1", tool: "text", points: [{ x: 5, y: 5 }], text: "看这里" });
    // text 工具的起止点相同（只有一个点）同样视为零尺寸：不应产生历史。
    expect(commitAnnotationDraft([], text, false)).toBeNull();
  });

  it("rejects zero-size shapes by comparing first and last points, even with intermediate points", () => {
    const loop = annotation({
      tool: "ellipse",
      points: [
        { x: 10, y: 10 },
        { x: 30, y: 10 },
        { x: 10, y: 10 },
      ],
    });
    expect(commitAnnotationDraft([], loop, false)).toBeNull();
  });

  it("moving a missing annotation, or one whose point count changed, produces no history", () => {
    const existing = annotation();
    expect(commitAnnotationDraft([existing], annotation({ id: "ghost" }), true)).toBeNull();
    expect(
      commitAnnotationDraft([existing], annotation({ points: [{ x: 99, y: 99 }] }), true),
    ).toBeNull();
  });

  it("a real move replaces only that annotation, preserving order and siblings", () => {
    const first = annotation({ id: "a1" });
    const second = annotation({ id: "a2" });
    const moved = annotation({
      id: "a2",
      points: [
        { x: 15, y: 10 },
        { x: 40, y: 50 },
      ],
    });
    const next = commitAnnotationDraft([first, second], moved, true);
    expect(next).toEqual([first, moved]);
    expect(next?.[0]).toBe(first);
    expect(next?.[1]).toBe(moved);
  });
});

describe("image composer target bus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function bus() {
    const events = new EventTarget();
    return events;
  }

  it("captures nothing before registration and forwards appends after it", () => {
    const events = bus();
    expect(captureImageComposerTarget(events)).toBeNull();

    const received: File[] = [];
    const unregister = registerImageComposerTarget(
      {
        append: (file) => {
          received.push(file);
          return true;
        },
      },
      events,
    );
    const target = captureImageComposerTarget(events);
    expect(target).not.toBeNull();
    const file = new File(["x"], "x.png", { type: "image/png" });
    expect(target!.append(file)).toBe(true);
    expect(received).toEqual([file]);
    unregister();
    expect(captureImageComposerTarget(events)).toBeNull();
  });

  it("the first registered target wins until it unregisters; then the next takes over", () => {
    const events = bus();
    const calls: string[] = [];
    const unregisterFirst = registerImageComposerTarget(
      {
        append: () => {
          calls.push("first");
          return false;
        },
      },
      events,
    );
    const unregisterSecond = registerImageComposerTarget(
      {
        append: () => {
          calls.push("second");
          return true;
        },
      },
      events,
    );

    expect(captureImageComposerTarget(events)!.append(new File([""], "a.png"))).toBe(false);
    unregisterFirst();
    expect(captureImageComposerTarget(events)!.append(new File([""], "b.png"))).toBe(true);
    expect(calls).toEqual(["first", "second"]);
    unregisterSecond();
    expect(captureImageComposerTarget(events)).toBeNull();
  });

  it("a captured target stops forwarding after its registration is revoked (async export safety)", () => {
    const events = bus();
    let forwards = 0;
    const unregister = registerImageComposerTarget(
      {
        append: () => {
          forwards += 1;
          return true;
        },
      },
      events,
    );
    const captured = captureImageComposerTarget(events)!;
    unregister();
    expect(captured.append(new File([""], "late.png"))).toBe(false);
    expect(forwards).toBe(0);
    // 重复注销幂等，不影响之后注册的新接收方。
    unregister();
    const again = registerImageComposerTarget({ append: () => true }, events);
    expect(captureImageComposerTarget(events)).not.toBeNull();
    again();
  });

  it("notifies subscribers on register/unregister through the window default bus", () => {
    const events = bus();
    vi.stubGlobal("window", events);
    let notifications = 0;
    const unsubscribe = subscribeImageComposerTarget(() => {
      notifications += 1;
    });
    expect(hasImageComposerTarget()).toBe(false);
    const unregister = registerImageComposerTarget({ append: () => true });
    expect(hasImageComposerTarget()).toBe(true);
    expect(notifications).toBe(1);
    unregister();
    expect(notifications).toBe(2);
    expect(hasImageComposerTarget()).toBe(false);

    unsubscribe();
    const again = registerImageComposerTarget({ append: () => true });
    expect(notifications).toBe(2);
    again();
  });
});
