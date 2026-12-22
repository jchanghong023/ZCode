import { describe, expect, it } from "bun:test";
import type { ZCodeAutomationScheduleRule } from "@zcode/shared";
import {
  buildCronExpr,
  describeCron,
  describeCronBuilder,
  parseCronToBuilder,
  type CronBuilderState,
  type IntlLike,
} from "../../../packages/ui/src/settings/automationFormat.js";
import { describeAutomationCardSchedule } from "../../../packages/ui/src/settings/automationCardSchedule.js";

/** Deterministic intl double: echoes the message id and every value verbatim. */
const intl: IntlLike = {
  formatMessage: (descriptor, values) =>
    values
      ? `${descriptor.id}|${Object.entries(values)
          .map(([key, value]) => `${key}=${value}`)
          .join(",")}`
      : descriptor.id,
};

function builder(overrides: Partial<CronBuilderState> = {}): CronBuilderState {
  return {
    frequency: "daily",
    hour: 9,
    minute: 0,
    weekdays: [1],
    dayOfMonth: 1,
    rawExpr: "",
    customInterval: 1,
    customUnit: "daily",
    customWeekdays: [1],
    customMonthDays: [1],
    customMonth: 1,
    customMonthlyMode: "date",
    ...overrides,
  };
}

describe("buildCronExpr", () => {
  it.each([
    ["hourly", builder({ frequency: "hourly", minute: 15 }), "15 * * * *"],
    ["daily", builder({ minute: 5 }), "5 9 * * *"],
    ["weekdays", builder({ frequency: "weekdays", minute: 5 }), "5 9 * * 1-5"],
    ["monthly", builder({ frequency: "monthly", minute: 5, dayOfMonth: 15 }), "5 9 15 * *"],
  ])("builds the %s frequency", (_label, state, expected) => {
    expect(buildCronExpr(state)).toBe(expected);
  });

  it("sorts weekly days ascending and falls back to '*' for an empty selection", () => {
    expect(buildCronExpr(builder({ frequency: "weekly", weekdays: [5, 1, 3] }))).toBe(
      "0 9 * * 1,3,5",
    );
    expect(buildCronExpr(builder({ frequency: "weekly", weekdays: [] }))).toBe("0 9 * * *");
  });

  it("clamps custom intervals to cron-expressible steps instead of emitting invalid steps", () => {
    expect(
      buildCronExpr(builder({ frequency: "custom", customUnit: "minute", customInterval: 4 })),
    ).toBe("*/4 * * * *");
    expect(
      buildCronExpr(builder({ frequency: "custom", customUnit: "minute", customInterval: 61 })),
    ).toBe("* * * * *");
    expect(
      buildCronExpr(builder({ frequency: "custom", customUnit: "minute", customInterval: 0 })),
    ).toBe("*/1 * * * *");
    expect(
      buildCronExpr(builder({ frequency: "custom", customUnit: "minute", customInterval: 2.9 })),
    ).toBe("*/2 * * * *");
    expect(
      buildCronExpr(
        builder({ frequency: "custom", customUnit: "hourly", minute: 7, customInterval: 31 }),
      ),
    ).toBe("7 * * * *");
    expect(
      buildCronExpr(
        builder({ frequency: "custom", customUnit: "hourly", minute: 7, customInterval: 24 }),
      ),
    ).toBe("7 */24 * * *");
    expect(
      buildCronExpr(
        builder({ frequency: "custom", customUnit: "daily", minute: 7, customInterval: 32 }),
      ),
    ).toBe("7 9 * * *");
    expect(
      buildCronExpr(
        builder({ frequency: "custom", customUnit: "daily", minute: 7, customInterval: 31 }),
      ),
    ).toBe("7 9 */31 * *");
  });

  it("builds custom weekly/monthly/yearly selections, clamping the yearly month into 1-12", () => {
    expect(
      buildCronExpr(builder({ frequency: "custom", customUnit: "weekly", customWeekdays: [3, 1] })),
    ).toBe("0 9 * * 3,1");
    expect(
      buildCronExpr(builder({ frequency: "custom", customUnit: "weekly", customWeekdays: [] })),
    ).toBe("0 9 * * 1");
    expect(
      buildCronExpr(
        builder({
          frequency: "custom",
          customUnit: "monthly",
          customMonthDays: [1, 15],
        }),
      ),
    ).toBe("0 9 1,15 * *");
    expect(
      buildCronExpr(
        builder({
          frequency: "custom",
          customUnit: "monthly",
          customMonthlyMode: "weekday",
          customWeekdays: [2],
        }),
      ),
    ).toBe("0 9 * * 2#1");
    expect(
      buildCronExpr(
        builder({
          frequency: "custom",
          customUnit: "yearly",
          customMonth: 13,
          customMonthDays: [20],
        }),
      ),
    ).toBe("0 9 20 12 *");
    expect(
      buildCronExpr(
        builder({
          frequency: "custom",
          customUnit: "yearly",
          customMonth: 0,
          customMonthDays: [20],
        }),
      ),
    ).toBe("0 9 20 1 *");
  });

  it("returns the trimmed raw expression for an unknown frequency", () => {
    expect(buildCronExpr(builder({ frequency: "bogus" as never, rawExpr: "  1 2 3 4 5 " }))).toBe(
      "1 2 3 4 5",
    );
  });
});

describe("parseCronToBuilder", () => {
  it("recognizes the supported frequencies and custom step patterns", () => {
    expect(parseCronToBuilder("5 * * * *")).toMatchObject({ frequency: "hourly", minute: 5 });
    expect(parseCronToBuilder("5 9 * * *")).toMatchObject({
      frequency: "daily",
      hour: 9,
      minute: 5,
    });
    expect(parseCronToBuilder("5 9 * * 1-5")).toMatchObject({ frequency: "weekdays" });
    expect(parseCronToBuilder("5 9 * * 1,3,5")).toMatchObject({
      frequency: "weekly",
      weekdays: [1, 3, 5],
    });
    expect(parseCronToBuilder("5 9 * * 7,1,x,3")).toMatchObject({ weekdays: [1, 3] });
    expect(parseCronToBuilder("5 9 15 * *")).toMatchObject({
      frequency: "monthly",
      dayOfMonth: 15,
    });
    expect(parseCronToBuilder("5 9 15 6 *")).toMatchObject({
      frequency: "custom",
      customUnit: "yearly",
      customMonth: 6,
      customMonthDays: [15],
      hour: 9,
      minute: 5,
    });
    expect(parseCronToBuilder("*/10 * * * *")).toMatchObject({
      frequency: "custom",
      customUnit: "minute",
      customInterval: 10,
    });
    expect(parseCronToBuilder("7 */3 * * *")).toMatchObject({
      frequency: "custom",
      customUnit: "hourly",
      customInterval: 3,
      minute: 7,
    });
    expect(parseCronToBuilder("7 9 */2 * *")).toMatchObject({
      frequency: "custom",
      customUnit: "daily",
      customInterval: 2,
      hour: 9,
      minute: 7,
    });
  });

  it("falls back to a raw custom builder for malformed or out-of-range expressions", () => {
    for (const expr of ["not cron", "5 9 * *", "5 9 15 13 *", ""]) {
      const parsed = parseCronToBuilder(expr);
      expect(parsed.frequency).toBe("custom");
      expect(parsed.rawExpr).toBe(expr);
      expect(parsed.hour).toBe(9);
      expect(parsed.minute).toBe(0);
    }
  });

  it("round-trips recognizable expressions through buildCronExpr", () => {
    for (const expr of [
      "0 * * * *",
      "5 9 * * *",
      "5 9 * * 1-5",
      "30 8 * * 2,4",
      "5 9 15 * *",
      "0 0 29 2 *",
      "*/10 * * * *",
      "7 */3 * * *",
      "7 9 */2 * *",
    ]) {
      expect(buildCronExpr(parseCronToBuilder(expr))).toBe(expr);
    }
  });
});

describe("describeCronBuilder", () => {
  it("pads times and describes each plain frequency", () => {
    expect(describeCronBuilder(builder({ frequency: "hourly", minute: 5 }), intl)).toBe(
      "automations.schedule.hourly|minute=05",
    );
    expect(describeCronBuilder(builder({ minute: 5 }), intl)).toBe(
      "automations.schedule.daily|time=09:05",
    );
    expect(describeCronBuilder(builder({ frequency: "weekdays", minute: 5 }), intl)).toBe(
      "automations.schedule.weekdays|time=09:05",
    );
    expect(
      describeCronBuilder(builder({ frequency: "monthly", minute: 5, dayOfMonth: 15 }), intl),
    ).toBe("automations.schedule.monthly|day=15,time=09:05");
  });

  it("orders weekly labels Monday-first with Sunday last regardless of input order", () => {
    expect(
      describeCronBuilder(builder({ frequency: "weekly", weekdays: [0, 5, 1], minute: 30 }), intl),
    ).toBe(
      "automations.schedule.weekly|days=automations.weekday.1、automations.weekday.5、automations.weekday.0,time=09:30",
    );
  });

  it("describes every custom unit with its own template (hourly has no fixed clock time)", () => {
    const custom = (overrides: Partial<CronBuilderState>) =>
      describeCronBuilder(builder({ frequency: "custom", ...overrides }), intl);
    expect(custom({ customUnit: "minute", customInterval: 4 })).toBe(
      "automations.schedule.customMinutes|interval=4",
    );
    expect(custom({ customUnit: "hourly", customInterval: 3, minute: 7 })).toBe(
      "automations.schedule.customHourly|interval=3,time=07",
    );
    expect(custom({ customUnit: "daily", customInterval: 2, minute: 5 })).toBe(
      "automations.schedule.custom|interval=2,unit=automations.customRepeat.unit.day,time=09:05",
    );
    expect(custom({ customUnit: "weekly", customInterval: 2, customWeekdays: [2, 4] })).toBe(
      "automations.schedule.customWeekly|interval=2,days=automations.weekday.2automations.weekday.separatorautomations.weekday.4,time=09:00",
    );
    expect(
      custom({
        customUnit: "monthly",
        customMonthlyMode: "weekday",
        customInterval: 2,
        customWeekdays: [2],
      }),
    ).toBe(
      "automations.schedule.customMonthlyWeekday|interval=2,day=automations.weekday.2,time=09:00",
    );
    expect(custom({ customUnit: "monthly", customInterval: 30, customMonthDays: [1, 15] })).toBe(
      "automations.schedule.customMonthlyDates|interval=30,days=1, 15,time=09:00",
    );
    expect(
      custom({ customUnit: "yearly", customInterval: 2, customMonth: 6, customMonthDays: [20] }),
    ).toBe("automations.schedule.customYearly|interval=2,month=6,day=20,time=09:00");
  });

  it("echoes the raw expression for an unknown frequency", () => {
    expect(
      describeCronBuilder(builder({ frequency: "bogus" as never, rawExpr: "raw !" }), intl),
    ).toBe("raw !");
  });
});

describe("describeCron", () => {
  it("normalizes whitespace and delegates recognizable expressions", () => {
    expect(describeCron("  5   9 * * *  ", intl)).toBe("automations.schedule.daily|time=09:05");
    expect(describeCron("10 8 * * 1,3", intl)).toBe(
      "automations.schedule.weekly|days=automations.weekday.1、automations.weekday.3,time=08:10",
    );
  });

  it("calls minute steps customMinutes but never guesses yearly or month-step semantics", () => {
    expect(describeCron("*/15 * * * *", intl)).toBe(
      "automations.schedule.customMinutes|interval=15",
    );
    expect(describeCron("5 9 15 6 *", intl)).toBe("automations.frequency.custom");
    expect(describeCron("0 0 29 2 *", intl)).toBe("automations.frequency.custom");
    expect(describeCron("5 9 * */6 *", intl)).toBe("automations.frequency.custom");
  });

  it("labels unrecognized expressions as custom instead of showing fallback defaults", () => {
    expect(describeCron("5 9 * * mon", intl)).toBe("automations.frequency.custom");
    expect(describeCron("garbage", intl)).toBe("automations.frequency.custom");
  });
});

describe("describeAutomationCardSchedule", () => {
  const rule = (
    overrides: Partial<ZCodeAutomationScheduleRule> = {},
  ): ZCodeAutomationScheduleRule => ({
    unit: "minute",
    interval: 4,
    hour: 9,
    minute: 5,
    anchorAt: new Date(2024, 0, 15, 9, 5).getTime(),
    ...overrides,
  });

  it("labels single-run tasks as custom even when a minute rule is stored for compatibility", () => {
    expect(
      describeAutomationCardSchedule(
        { cronExpr: "*/4 * * * *", scheduleRule: rule(), recurring: false },
        intl,
      ),
    ).toBe("automations.frequency.custom");
    expect(
      describeAutomationCardSchedule({ cronExpr: "5 9 * * *", recurring: false, maxRuns: 0 }, intl),
    ).toBe("automations.frequency.custom");
  });

  it("prefers the authoritative schedule rule (with its long interval) over the compat cron", () => {
    expect(
      describeAutomationCardSchedule(
        { cronExpr: "5 9 15 * *", scheduleRule: rule(), recurring: false, maxRuns: 2 },
        intl,
      ),
    ).toBe("automations.schedule.customMinutes|interval=4");
    expect(
      describeAutomationCardSchedule(
        {
          cronExpr: "5 9 15 * *",
          recurring: true,
          scheduleRule: rule({ unit: "monthly", interval: 30, monthDays: [15] }),
        },
        intl,
      ),
    ).toBe("automations.schedule.customMonthlyDates|interval=30,days=15,time=09:05");
    expect(
      describeAutomationCardSchedule(
        {
          cronExpr: "5 9 20 6 *",
          recurring: true,
          scheduleRule: rule({
            unit: "yearly",
            interval: 2,
            anchorAt: new Date(2024, 5, 15, 9, 5).getTime(),
            monthDays: [20],
          }),
        },
        intl,
      ),
    ).toBe("automations.schedule.customYearly|interval=2,month=6,day=20,time=09:05");
  });

  it("falls back to describing the cron expression when no rule is stored", () => {
    expect(describeAutomationCardSchedule({ cronExpr: "5 9 * * *", recurring: true }, intl)).toBe(
      "automations.schedule.daily|time=09:05",
    );
    expect(describeAutomationCardSchedule({ cronExpr: "garbage", recurring: true }, intl)).toBe(
      "automations.frequency.custom",
    );
  });
});
