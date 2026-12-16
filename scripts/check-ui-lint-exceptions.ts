// Fails when the shadcn lint exceptions grow. The counts may only go down.
// When you remove an exception, lower the matching baseline number.
// See AGENTS.md, UI lint policy.

import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { Cause, Console, Effect, Record } from "effect";

interface ExceptionCounts {
  /** File globs in overrides that change a shadcn/* rule. */
  readonly overrideFiles: number;
  /** no-restyle allow entries other than "layout", top level and contracts. */
  readonly contractAllowances: number;
  /** Values allowed by shadcn/no-arbitrary-values. */
  readonly arbitraryValueAllowances: number;
  /** Core shadcn rules that are not set to "error". */
  readonly weakenedRules: number;
  /** Inline oxlint or eslint disable comments for shadcn/* rules. */
  readonly disableComments: number;
  /** Classes with an arbitrary value (`[...]`) inside CSS @apply. */
  readonly applyArbitraryValues: number;
  /** Raw palette colors inside CSS @apply, such as text-gray-500. */
  readonly applyRawColors: number;
}

const baseline: ExceptionCounts = {
  overrideFiles: 1,
  contractAllowances: 0,
  arbitraryValueAllowances: 0,
  weakenedRules: 0,
  disableComments: 0,
  applyArbitraryValues: 0,
  applyRawColors: 0,
};

const countKeys = [
  "overrideFiles",
  "contractAllowances",
  "arbitraryValueAllowances",
  "weakenedRules",
  "disableComments",
  "applyArbitraryValues",
  "applyRawColors",
] as const satisfies readonly (keyof ExceptionCounts)[];

const configPath = ".oxlintrc.json";
// Bun.Glob does not match path segments inside braces, so list each root.
const sourceRoots = ["src", "packages/*/src"];

const coreRules = [
  "shadcn/no-arbitrary-values",
  "shadcn/no-inline-styles",
  "shadcn/no-raw-colors",
  "shadcn/no-restyle",
  "shadcn/no-unknown-classes",
  "shadcn/require-static-classes",
];

type JsonObject = Record.ReadonlyRecord<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objects(value: unknown): readonly JsonObject[] {
  return Array.isArray(value) ? value.filter((item) => isObject(item)) : [];
}

function strings(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function ruleOptions(entry: unknown): JsonObject {
  const options: unknown = Array.isArray(entry) ? entry[1] : undefined;
  return isObject(options) ? options : {};
}

function severity(entry: unknown): unknown {
  return Array.isArray(entry) ? entry[0] : entry;
}

function extraAllowances(policy: JsonObject): number {
  return strings(policy["allow"]).filter((entry) => entry !== "layout").length;
}

const disableComment =
  /(?:oxlint|eslint)-disable(?:-next-line|-line)?\b[^\n]*\bshadcn\//gu;

// The shadcn rules cannot see classes inside CSS @apply, so count those here.
const palette =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const rawColor = new RegExp(
  `^-?[a-z-]+-(?:(?:${palette})-\\d+|black|white|\\[(?:#|rgba?\\(|hsla?\\(|oklch\\(|oklab\\(|color\\()[^\\]]*\\])(?:/\\S+)?$`,
  "u",
);

/** Drops variants such as `hover:` and the important modifier. */
function utility(token: string): string {
  let depth = 0;
  let start = 0;
  for (const [index, char] of token.split("").entries()) {
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth -= 1;
    else if (char === ":" && depth === 0) start = index + 1;
  }
  return token.slice(start).replaceAll(/^!|!$/gu, "");
}

function applyClasses(css: readonly string[]): readonly string[] {
  return css
    .flatMap((file) => [...file.matchAll(/@apply\s+([^;}]+)/gu)])
    .flatMap((match) => (match[1] ?? "").trim().split(/\s+/u))
    .filter((token) => token !== "!important");
}

export function countExceptions(
  config: unknown,
  sources: readonly string[],
  css: readonly string[] = [],
): ExceptionCounts {
  const applied = applyClasses(css);
  const root = isObject(config) ? config : {};
  const rules = isObject(root["rules"]) ? root["rules"] : {};
  const restyle = ruleOptions(rules["shadcn/no-restyle"]);
  return {
    overrideFiles: objects(root["overrides"])
      .filter((override) =>
        Record.keys(isObject(override["rules"]) ? override["rules"] : {}).some(
          (rule) => rule.startsWith("shadcn/"),
        ),
      )
      .reduce(
        (total, override) => total + strings(override["files"]).length,
        0,
      ),
    contractAllowances: objects(restyle["contracts"]).reduce(
      (total, contract) => total + extraAllowances(contract),
      extraAllowances(restyle),
    ),
    arbitraryValueAllowances: strings(
      ruleOptions(rules["shadcn/no-arbitrary-values"])["allow"],
    ).length,
    weakenedRules: coreRules.filter((rule) => severity(rules[rule]) !== "error")
      .length,
    disableComments: sources.reduce(
      (total, source) => total + (source.match(disableComment)?.length ?? 0),
      0,
    ),
    applyArbitraryValues: applied.filter((token) => token.includes("[")).length,
    applyRawColors: applied.filter((token) => rawColor.test(utility(token)))
      .length,
  };
}

export function compareWithBaseline(
  counts: ExceptionCounts,
  limits: ExceptionCounts,
): readonly string[] {
  return countKeys.flatMap((key) => {
    if (counts[key] > limits[key]) {
      return [
        `${key} grew to ${String(counts[key])} (baseline ${String(limits[key])}). Fix the code instead of adding an exception.`,
      ];
    }
    if (counts[key] < limits[key]) {
      return [
        `${key} dropped to ${String(counts[key])}. Lower its baseline in scripts/check-ui-lint-exceptions.ts.`,
      ];
    }
    return [];
  });
}

const readText = (path: string) =>
  Effect.tryPromise({
    try: () => Bun.file(path).text(),
    catch: (cause) => new Cause.UnknownError(cause, `Cannot read ${path}`),
  });

if (import.meta.main) {
  BunRuntime.runMain(
    Effect.gen(function* () {
      const configText = yield* readText(configPath);
      const config: unknown = Bun.JSONC.parse(configText);
      const read = (extensions: string) => {
        const paths: string[] = [];
        for (const root of sourceRoots)
          paths.push(
            ...new Bun.Glob(`${root}/**/*.${extensions}`).scanSync("."),
          );
        return Effect.forEach(
          paths.filter((path) => !path.includes("node_modules")),
          readText,
          { concurrency: 16 },
        );
      };
      const sources = yield* read("{ts,tsx}");
      const css = yield* read("css");
      const problems = compareWithBaseline(
        countExceptions(config, sources, css),
        baseline,
      );
      for (const problem of problems)
        yield* Console.error(`UI lint exceptions: ${problem}`);
      if (problems.length > 0) process.exitCode = 1;
    }),
  );
}
