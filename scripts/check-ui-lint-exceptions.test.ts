import { describe, expect, test } from "bun:test";

import {
  compareWithBaseline,
  countExceptions,
} from "./check-ui-lint-exceptions";

const strictRules = {
  "shadcn/no-arbitrary-values": ["error", { allow: ["w-[3px]"] }],
  "shadcn/no-inline-styles": "error",
  "shadcn/no-raw-colors": "error",
  "shadcn/no-restyle": [
    "error",
    {
      allow: ["layout"],
      contracts: [
        { pattern: "^Button$", allow: ["layout", "gap-2", "p-0"] },
        { pattern: "^Card$", allow: ["layout"] },
      ],
    },
  ],
  "shadcn/no-unknown-classes": "error",
  "shadcn/require-static-classes": "error",
};

const zero = {
  overrideFiles: 0,
  contractAllowances: 0,
  arbitraryValueAllowances: 0,
  weakenedRules: 0,
  disableComments: 0,
  applyArbitraryValues: 0,
  applyRawColors: 0,
};

describe("countExceptions", () => {
  test("counts every kind of shadcn exception", () => {
    const config = {
      rules: { ...strictRules, "shadcn/no-raw-colors": "warn" },
      overrides: [
        {
          files: ["src/chart.tsx", "src/video/**"],
          rules: { "shadcn/no-inline-styles": "off" },
        },
        { files: ["src/server/**"], rules: { "eslint/no-console": "off" } },
      ],
    };
    const sources = [
      "// oxlint-disable-next-line shadcn/no-inline-styles -- canvas size\n",
      "/* eslint-disable shadcn/no-raw-colors */ // oxlint-disable-line no-console\n",
    ];

    expect(countExceptions(config, sources)).toEqual({
      overrideFiles: 2,
      contractAllowances: 2,
      arbitraryValueAllowances: 1,
      weakenedRules: 1,
      disableComments: 2,
      applyArbitraryValues: 0,
      applyRawColors: 0,
    });
  });

  test("counts arbitrary values and raw colors inside @apply", () => {
    const css = [
      ".ok { @apply bg-background text-foreground outline-ring/50; }",
      ".bad { @apply p-[3px] text-gray-500 hover:bg-red-500/40 bg-[#fff] text-white!; }",
    ];

    const counts = countExceptions({ rules: strictRules }, [], css);
    expect(counts.applyArbitraryValues).toBe(2);
    expect(counts.applyRawColors).toBe(4);
  });

  test("treats a missing core rule as weakened", () => {
    expect(countExceptions({ rules: {} }, []).weakenedRules).toBe(6);
  });
});

describe("compareWithBaseline", () => {
  test("passes when counts match the baseline", () => {
    expect(compareWithBaseline(zero, zero)).toEqual([]);
  });

  test("reports growth and asks to lower a stale baseline", () => {
    const problems = compareWithBaseline(
      { ...zero, overrideFiles: 1 },
      { ...zero, arbitraryValueAllowances: 2 },
    );

    expect(problems).toEqual([
      "overrideFiles grew to 1 (baseline 0). Fix the code instead of adding an exception.",
      "arbitraryValueAllowances dropped to 0. Lower its baseline in scripts/check-ui-lint-exceptions.ts.",
    ]);
  });
});
