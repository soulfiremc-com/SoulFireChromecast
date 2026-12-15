// Packages the built site in dist/ as Cloudflare Build Output, so
// `cf deploy --prebuilt` can upload it as an assets-only Worker.
import { fileURLToPath } from "node:url";

import {
  cleanBuildOutputDir,
  writeAssets,
  writeRootConfig,
  writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import { resolveAndParseConfig } from "@cloudflare/config";
import { BunRuntime } from "@effect/platform-bun";
import { Effect, Schema } from "effect";

import config from "../cloudflare.config.ts";

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
class CloudflareConfigError extends Schema.TaggedError<
  CloudflareConfigError,
  { readonly brand: unique symbol }
>()("CloudflareConfigError", {
  cause: Schema.Unknown,
}) {
  public override get message() {
    return "cloudflare.config.ts is invalid";
  }
}

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
class MissingWorkerError extends Schema.TaggedError<
  MissingWorkerError,
  { readonly brand: unique symbol }
>()("MissingWorkerError", {}) {
  public override get message() {
    return "cloudflare.config.ts must define a Worker";
  }
}

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
class BuildOutputWriteError extends Schema.TaggedError<
  BuildOutputWriteError,
  { readonly brand: unique symbol }
>()("BuildOutputWriteError", {
  step: Schema.String,
  cause: Schema.Unknown,
}) {
  public override get message() {
    return `Could not write Cloudflare Build Output: ${this.step}`;
  }
}

const writeStep = (step: string, run: () => Promise<unknown>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => BuildOutputWriteError.make({ step, cause }),
  }).pipe(Effect.asVoid);

const root = fileURLToPath(new URL("..", import.meta.url));
const assetsDirectory = fileURLToPath(new URL("../dist", import.meta.url));
const context = { isPreview: false, mode: "production" };

const writeBuildOutput = Effect.fn("writeBuildOutput")(function* () {
  const result = yield* Effect.tryPromise({
    try: () => resolveAndParseConfig(config, context),
    catch: (cause) => CloudflareConfigError.make({ cause }),
  });
  if (!result.success)
    return yield* CloudflareConfigError.make({ cause: result.error });
  const { worker, containers: _containers, ...settings } = result.data;
  if (worker === undefined) return yield* MissingWorkerError.make({});

  yield* writeStep("clean output directory", () => cleanBuildOutputDir(root));
  yield* writeStep("root config", () =>
    writeRootConfig({ root, settings, buildContext: context }),
  );
  yield* writeStep("Worker config", () =>
    writeWorkerConfig({ root, config: worker }),
  );
  return yield* writeStep("assets", () =>
    writeAssets({ root, sourceDirectory: assetsDirectory }),
  );
});

BunRuntime.runMain(writeBuildOutput());
