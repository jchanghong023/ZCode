import { mkdir, rm } from "node:fs/promises";
import { availableParallelism, freemem } from "node:os";
import { relative, resolve, sep } from "node:path";

const root = resolve(import.meta.dir, "..");
const coverageDir = resolve(root, ".tmp/ut-coverage");
const lcovPath = resolve(coverageDir, "lcov.info");
const reportPath = resolve(root, ".tmp/ut.xml");
const threshold = 90;
const globOptions = { cwd: root, onlyFiles: true };

type Counts = { total: number; covered: number };
type Metrics = { lines: Counts; functions: Counts };

function sourceKey(path: string) {
  return relative(root, resolve(root, path)).split(sep).join("/");
}

function percentage({ total, covered }: Counts) {
  return total === 0 ? 100 : (100 * covered) / total;
}

function zeroCounts(): Metrics {
  return { lines: { total: 0, covered: 0 }, functions: { total: 0, covered: 0 } };
}

function nativeRecord(record: string): Metrics {
  const count = (key: string) => {
    const value = record.match(new RegExp(`^${key}:(\\d+)$`, "m"))?.[1];
    if (value === undefined) throw new Error(`Missing ${key} in LCOV record:\n${record}`);
    return Number(value);
  };
  return {
    lines: { total: count("LF"), covered: count("LH") },
    functions: { total: count("FNF"), covered: count("FNH") },
  };
}

// Bun 1.5 only reports loaded modules. Discard Istanbul's transformed code; its
// location maps give unmeasured files a zero-hit baseline without importing them.
async function* unloadedRecords(paths: Iterable<string>): AsyncGenerator<[string, string]> {
  const [{ originalPositionFor, TraceMap }, { createInstrumenter }, { default: ts }] =
    await Promise.all([
      import("@jridgewell/trace-mapping"),
      import("istanbul-lib-instrument"),
      import("typescript"),
    ]);
  const instrumenter = createInstrumenter({ parserPlugins: ["jsx", "importAttributes"] });
  for (const path of paths) {
    const source = await Bun.file(resolve(root, path)).text();
    const transpiled = /\.[cm]?tsx?$/.test(path)
      ? ts.transpileModule(source, {
          fileName: path,
          compilerOptions: {
            target: ts.ScriptTarget.ESNext,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.Preserve,
            verbatimModuleSyntax: true,
            sourceMap: true,
          },
        })
      : undefined;
    const map = transpiled?.sourceMapText && new TraceMap(transpiled.sourceMapText);
    instrumenter.instrumentSync(transpiled?.outputText ?? source, path);
    const { statementMap, fnMap } = instrumenter.lastFileCoverage();
    const originalLine = ({ line, column }: { line: number; column: number }) =>
      map ? originalPositionFor(map, { line, column }).line : line;
    const lines = new Set<number>();
    for (const { start } of Object.values(statementMap)) {
      const line = originalLine(start);
      if (line !== null) lines.add(line);
    }
    const definitions: string[] = [];
    const hits: string[] = [];
    for (const [id, { decl, name }] of Object.entries(fnMap)) {
      const line = originalLine(decl.start);
      if (line === null) continue;
      definitions.push(`FN:${line},${name}#${id}`);
      hits.push(`FNDA:0,${name}#${id}`);
    }
    yield [
      path,
      [
        "TN:",
        `SF:${path}`,
        ...definitions,
        ...hits,
        `FNF:${definitions.length}`,
        "FNH:0",
        ...Array.from(lines)
          .sort((a, b) => a - b)
          .map((line) => `DA:${line},0`),
        `LF:${lines.size}`,
        "LH:0",
        "end_of_record\n",
      ].join("\n"),
    ];
  }
}

async function summarizeCoverage() {
  const extension = "{ts,tsx,js,jsx,mts,cts,mjs,cjs}";
  const sourceFiles = new Set(
    [
      ...new Bun.Glob(`packages/*/src/**/*.${extension}`).scanSync(globOptions),
      ...new Bun.Glob(`scripts/**/*.${extension}`).scanSync(globOptions),
    ]
      .map(sourceKey)
      .filter((path) => !/\.d\.[cm]?ts$/.test(path)),
  );
  const records = new Map<string, string>();
  for (const raw of (await Bun.file(lcovPath).text())
    .replaceAll("\r\n", "\n")
    .split("end_of_record")) {
    const source = raw.match(/^SF:(.+)$/m)?.[1];
    if (!source) continue;
    const path = sourceKey(source);
    if (sourceFiles.has(path)) {
      records.set(path, `${raw.trim().replace(/^SF:.+$/m, () => `SF:${path}`)}\nend_of_record\n`);
    }
  }
  const neverLoaded = [...sourceFiles].filter((path) => !records.has(path)).sort();
  if (neverLoaded.length) {
    for await (const [path, record] of unloadedRecords(neverLoaded)) records.set(path, record);
  }

  const total = zeroCounts();
  const files = Object.fromEntries(
    [...records.keys()].sort().map((path) => {
      const metrics = nativeRecord(records.get(path)!);
      for (const key of ["lines", "functions"] as const) {
        total[key].total += metrics[key].total;
        total[key].covered += metrics[key].covered;
      }
      return [path, metrics];
    }),
  );
  const summaryEntry = ({ lines, functions }: Metrics) => ({
    lines: { ...lines, pct: percentage(lines) },
    functions: { ...functions, pct: percentage(functions) },
  });
  await Promise.all([
    Bun.write(lcovPath, [...records.values()].join("")),
    Bun.write(
      resolve(coverageDir, "coverage-summary.json"),
      JSON.stringify(
        {
          total: summaryEntry(total),
          ...Object.fromEntries(
            Object.entries(files).map(([path, metrics]) => [path, summaryEntry(metrics)]),
          ),
        },
        null,
        2,
      ) + "\n",
    ),
  ]);
  console.log(
    `UT coverage (${sourceFiles.size} files, ${neverLoaded.length} not measured by Bun):`,
  );
  let passed = true;
  for (const key of ["lines", "functions"] as const) {
    const { covered, total: count } = total[key];
    const pct = percentage(total[key]);
    if (pct < threshold) passed = false;
    console.log(`  ${key}: ${pct.toFixed(2)}% (${covered}/${count}), minimum ${threshold}%`);
  }
  return passed;
}

async function main() {
  const filters = process.argv
    .slice(2)
    .filter((arg) => arg !== "--")
    .map((arg) => arg.replaceAll("\\", "/"));
  const tests = [...new Bun.Glob("test/ut/**/*.test.{ts,tsx}").scanSync(globOptions)]
    .map(sourceKey)
    .filter(
      (path) =>
        !filters.length || filters.some((filter) => path.includes(filter.replace(/^\.\//, ""))),
    )
    .sort();
  if (!tests.length) throw new Error("No matching UT files found");

  await mkdir(coverageDir, { recursive: true });
  const testsPath = resolve(coverageDir, "test-files.txt");
  await Promise.all([
    rm(lcovPath, { force: true }),
    rm(resolve(coverageDir, "coverage-summary.json"), { force: true }),
    rm(reportPath, { force: true }),
    Bun.write(testsPath, tests.map((path) => `./${path}\n`).join("")),
  ]);
  const workers = Math.max(
    1,
    Math.min(12, Math.floor(availableParallelism() / 2), Math.floor(freemem() / 2 ** 31)),
  );
  const testResult = await Bun.spawn(
    [
      process.execPath,
      "test",
      `--files-from=${testsPath}`,
      `--parallel=${workers}`,
      "--timeout=30000",
      "--only-failures",
      "--preload=./test/ut/preload.ts",
      "--tsconfig-override=test/ut/tsconfig.json",
      '--define=__ZCODE_TELEMETRY_REPORT_ENDPOINT__:"https://zcode.z.ai/api/v1/event/report"',
      "--coverage",
      "--reporter=junit",
      `--reporter-outfile=${reportPath}`,
    ],
    { cwd: root, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
  ).exited;
  await rm(testsPath);

  const coveragePassed = await summarizeCoverage();
  process.exitCode = testResult || (coveragePassed ? 0 : 1);
}

await main();
