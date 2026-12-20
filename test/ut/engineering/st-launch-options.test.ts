import { expect, it } from "vitest";
import { selectStLaunchMode } from "../../st/launch-options.js";

it.each([{}, { ST_BASE_URL: "", ST_RED_BASE_URL: "" }])(
  "selects managed mode without configured origins (%j)",
  (env) => {
    expect(selectStLaunchMode(env)).toBe("managed");
  },
);

it.each([undefined, "", "http://[::1]:9401/"])(
  "selects external mode for an explicit base with red origin %s",
  (red) => {
    const env = { ST_BASE_URL: "https://yellow.example:443/", ST_RED_BASE_URL: red };
    expect(selectStLaunchMode(env)).toBe("external");
  },
);

it.each([undefined, ""])("rejects a red-only configuration with base %s", (base) => {
  expect(() =>
    selectStLaunchMode({ ST_BASE_URL: base, ST_RED_BASE_URL: "http://localhost:9401" }),
  ).toThrow(/ST_RED_BASE_URL.*ST_BASE_URL/);
});

it.each([
  " ",
  "localhost:9400",
  "ftp://localhost:9400",
  "http://localhost",
  "http://localhost:0",
  "http://localhost:65536",
  "http://[broken]:9400",
  "http://user@localhost:9400",
  "http://localhost:9400/path",
  "http://localhost:9400?query",
  "http://localhost:9400#fragment",
])("rejects unusable base origin %j instead of selecting managed mode", (base) => {
  expect(() => selectStLaunchMode({ ST_BASE_URL: base })).toThrow(/ST_BASE_URL.*HTTP/);
});

it.each([9332, 9334, 9335, 9336, 9337])("rejects reserved port %i in either zone", (port) => {
  const reserved = `http://localhost:${port}`;
  expect(() => selectStLaunchMode({ ST_BASE_URL: reserved })).toThrow(/ST_BASE_URL.*9332–9337/);
  expect(() =>
    selectStLaunchMode({ ST_BASE_URL: "http://localhost:9400", ST_RED_BASE_URL: reserved }),
  ).toThrow(/ST_RED_BASE_URL.*9332–9337/);
});

it("rejects red and base aliases with the same numeric port, even when URL strips it", () => {
  expect(() =>
    selectStLaunchMode({
      ST_BASE_URL: "https://yellow.example:80",
      ST_RED_BASE_URL: "http://localhost:080",
    }),
  ).toThrow("必须使用不同端口");
});

it("allows a standalone personal ST target", () => {
  expect(selectStLaunchMode({ ST_CHAT_BASE_URL: "http://localhost:9402" })).toBe("external");
});

it.each([9400, 9401])("rejects a personal target reusing an AIReq port %i", (port) => {
  expect(() =>
    selectStLaunchMode({
      ST_BASE_URL: "http://127.0.0.1:9400",
      ST_RED_BASE_URL: "http://127.0.0.1:9401",
      ST_CHAT_BASE_URL: `http://localhost:${port}`,
    }),
  ).toThrow(/ST_CHAT_BASE_URL.*不同端口/);
});

it.each(["https://localhost:9401", "http://red.example:9401"])(
  "rejects red origins that are not loopback HTTP (%s)",
  (red) => {
    expect(() =>
      selectStLaunchMode({ ST_BASE_URL: "http://localhost:9400", ST_RED_BASE_URL: red }),
    ).toThrow("本机 HTTP origin");
  },
);
