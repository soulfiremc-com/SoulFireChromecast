// Fails when the shadcn lint exceptions grow. The counts may only go down.
// When you remove an exception, lower the matching baseline number.
// See AGENTS.md, UI lint policy.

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
}

const baseline: ExceptionCounts = {
  overrideFiles: 1,
  contractAllowances: 0,
  arbitraryValueAllowances: 0,
  weakenedRules: 0,
  disableComments: 0,
};

const countKeys = [
  "overrideFiles",
  "contractAllowances",
  "arbitraryValueAllowances",
  "weakenedRules",
  "disableComments",
] as const satisfies readonly (keyof ExceptionCounts)[];

const configPath = ".oxlintrc.json";
const sourceGlob = "{src,packages/*/src}/**/*.{ts,tsx}";

const coreRules = [
  "shadcn/no-arbitrary-values",
  "shadcn/no-inline-styles",
  "shadcn/no-raw-colors",
  "shadcn/no-restyle",
  "shadcn/no-unknown-classes",
  "shadcn/require-static-classes",
];

type JsonObject = Readonly<Record<string, unknown>>;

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

export function countExceptions(
  config: unknown,
  sources: readonly string[],
): ExceptionCounts {
  const root = isObject(config) ? config : {};
  const rules = isObject(root["rules"]) ? root["rules"] : {};
  const restyle = ruleOptions(rules["shadcn/no-restyle"]);
  return {
    overrideFiles: objects(root["overrides"])
      .filter((override) =>
        Object.keys(isObject(override["rules"]) ? override["rules"] : {}).some(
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

if (import.meta.main) {
  const config: unknown = Bun.JSONC.parse(await Bun.file(configPath).text());
  const sources = await Promise.all(
    [...new Bun.Glob(sourceGlob).scanSync(".")]
      .filter((path) => !path.includes("node_modules"))
      .map((path) => Bun.file(path).text()),
  );
  const problems = compareWithBaseline(
    countExceptions(config, sources),
    baseline,
  );
  for (const problem of problems) {
    process.stderr.write(`UI lint exceptions: ${problem}\n`);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  }
}
