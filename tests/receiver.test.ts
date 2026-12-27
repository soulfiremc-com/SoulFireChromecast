import { expect, test } from "bun:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  MAX_PAYLOAD_BYTES,
  MAX_SNAPSHOTS,
  type MetricsSnapshot,
  mergeSnapshots,
  PROTOCOL_VERSION,
  type ReceiverMessage,
  type SenderMessage,
} from "@soulfiremc/cast-protocol";
import { Array as Arr, Clock, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { type ReceiverEvent, ReceiverPlatform } from "../src/runtime/platform";
import { createReceiver } from "../src/runtime/receiver";
import { effectTest } from "./effect-test";

function sample(timestamp: number): MetricsSnapshot {
  return {
    timestamp,
    botsOnline: 2,
    botsTotal: 3,
    packetsSentPerSecond: 5,
    packetsReceivedPerSecond: 6,
    bytesSentPerSecond: 7,
    bytesReceivedPerSecond: 8,
    avgTickDurationMs: 1,
    maxTickDurationMs: 2,
    avgHealth: 20,
    avgFoodLevel: 20,
    totalLoadedChunks: 10,
    totalTrackedEntities: 2,
    connections: 1,
    disconnections: 0,
  };
}
// The receiver echoes request ids. They only need to be unique within this file.
let requests = 0;
const requestId = () => `request-${++requests}`;

function metrics(
  sequence: number,
  snapshots = [sample(sequence + 1000)],
  instanceId = "instance",
  reset = sequence === 0,
): SenderMessage {
  return {
    type: "METRICS",
    requestId: requestId(),
    sessionId: "session",
    sequence,
    instanceId,
    reset,
    snapshots,
    distributions: {
      healthHistogram: [],
      foodHistogram: [],
      dimensionCounts: {},
      gameModeCounts: {},
      botPositions: [],
    },
    instanceInfo: { name: instanceId, onlineBots: 2, desiredBots: 3 },
  };
}

// Builds a receiver on a test clock. The test scope disposes the receiver.
const fixture = Effect.gen(function* () {
  const clock = yield* TestClock.make();
  const replies: { senderId: string; message: ReceiverMessage }[] = [];
  const listeners = new Set<(event: ReceiverEvent) => void>();
  let displayState = "";
  let rejectReplies = false;
  let starts = 0,
    stops = 0;
  const platform = Layer.succeed(ReceiverPlatform, {
    start: () => {
      starts++;
      for (const listener of listeners) listener({ type: "ready" });
    },
    stop: () => {
      stops++;
    },
    setState: (state) => {
      displayState = state;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: (senderId, message) => {
      if (rejectReplies) assert.fail("private-marker");
      replies.push({ senderId, message });
    },
  });
  const app = platform.pipe(
    Layer.merge(Layer.succeed(Clock.Clock, clock)),
    createReceiver,
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));
  const dispatch = (event: ReceiverEvent) =>
    Effect.promise(() => app.dispatch(event));
  const send = (payload: unknown, senderId = "owner") =>
    dispatch({ type: "message", senderId, payload });
  const hello = (senderId = "owner", sessionId = "session") =>
    send(
      {
        type: "HELLO",
        version: PROTOCOL_VERSION,
        requestId: requestId(),
        sessionId,
      },
      senderId,
    );
  return {
    app,
    clock,
    replies,
    listeners,
    dispatch,
    dispose: Effect.promise(() => app.dispose()),
    send,
    hello,
    metrics,
    failReplies: () => {
      rejectReplies = true;
    },
    displayState: () => displayState,
    counts: () => ({ starts, stops }),
  };
});

effectTest(
  "ownership is scoped to the CAF sender and session; replies are directed",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.hello();
      yield* f.hello("intruder", "other");
      expect(f.app.store.get().ownerId).toBe("owner");
      expect(f.replies.at(-1)?.senderId).toBe("intruder");
      expect(f.replies.at(-1)?.message.type).toBe("ERROR");
      yield* f.send(f.metrics(0), "intruder");
      expect(f.app.store.get().metrics.get("instance")).toBeUndefined();
      yield* f.dispatch({ type: "disconnected", senderId: "intruder" });
      expect(f.app.store.get().ownerId).toBe("owner");
      yield* f.dispatch({ type: "disconnected", senderId: "owner" });
      yield* f.hello("replacement", "new-session");
      expect(f.app.store.get().ownerId).toBe("replacement");
    }),
);

effectTest(
  "late sequences cannot overwrite metrics, and duplicate samples stay unique",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.hello();
      yield* f.send(f.metrics(0, [sample(1000), sample(2000)]));
      yield* f.send(f.metrics(1, [sample(2000), sample(3000)]));
      yield* f.send(f.metrics(0, [sample(500)]));
      const data = f.app.store.get().metrics.get("instance");
      expect(data?.snapshots.map((s) => s.timestamp)).toEqual([
        1000, 2000, 3000,
      ]);
      expect(f.app.store.get().lastSequence).toBe(1);
    }),
);

effectTest(
  "a new cast starts with no readings from the disconnected project",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.hello();
      yield* f.clock.adjust("2 seconds");
      yield* f.send(f.metrics(0, [sample(2000)]));
      yield* f.dispatch({ type: "disconnected", senderId: "owner" });
      expect(f.app.store.get().metrics.get("instance")?.snapshots).toHaveLength(
        1,
      );

      yield* f.hello("owner", "new-cast");
      expect(f.app.store.get().instanceId).toBeNull();
      expect(f.app.store.get().metrics.size).toBe(0);
      yield* f.send({
        type: "PING",
        requestId: requestId(),
        sessionId: "new-cast",
      });
      expect(f.replies.at(-1)?.message).toMatchObject({
        type: "STATUS",
        receivedAt: 0,
        metricsAt: 0,
        lastSequence: -1,
      });
      yield* f.send({
        ...f.metrics(0, [sample(3000)], "other"),
        sessionId: "new-cast",
      });
      expect(f.app.store.get().metrics.get("other")?.snapshots).toEqual([
        sample(3000),
      ]);
    }),
);

effectTest("a repeated greeting on the active cast keeps its samples", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.hello();
    yield* f.send(f.metrics(0, [sample(1000)]));
    yield* f.hello();
    expect(f.displayState()).toBe("instance");
    yield* f.send(f.metrics(1, [sample(2000)]));
    expect(f.app.store.get().metrics.get("instance")?.snapshots).toEqual([
      sample(1000),
      sample(2000),
    ]);
  }),
);

effectTest("instance changes require a reset and remove old history", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.hello();
    yield* f.send(f.metrics(0));
    yield* f.send(f.metrics(1, [sample(4000)], "other", false));
    expect(f.app.store.get().instanceId).toBe("instance");
    yield* f.send(f.metrics(2, [sample(5000)], "other", true));
    expect(f.app.store.get().instanceId).toBe("other");
    expect(f.app.store.get().metrics.get("instance")).toBeUndefined();
    expect(f.app.store.get().metrics.get("other")?.snapshots).toEqual([
      sample(5000),
    ]);
  }),
);

effectTest(
  "disconnect preserves the dashboard while an expired owner cannot change it",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.hello();
      yield* f.send(f.metrics(0));
      yield* f.dispatch({ type: "disconnected", senderId: "owner" });
      yield* f.send(f.metrics(1));
      expect(f.app.store.get().phase).toBe("disconnected");
      expect(f.app.store.get().metrics.get("instance")?.snapshots).toHaveLength(
        1,
      );
    }),
);

effectTest(
  "malformed, oversized, and incompatible commands do not claim the display",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      for (const value of [
        null,
        [],
        { type: "HELLO" },
        { data: "x".repeat(MAX_PAYLOAD_BYTES) },
      ])
        yield* f.send(value);
      yield* f.send({
        type: "HELLO",
        version: PROTOCOL_VERSION + 1,
        requestId: "request",
        sessionId: "session",
      });
      expect(f.app.store.get().ownerId).toBeNull();
      expect(
        f.replies.every(
          ({ senderId, message }) =>
            senderId === "owner" && message.type === "ERROR",
        ),
      ).toBe(true);
      yield* f.hello();
      const invalid = {
        ...f.metrics(0),
        snapshots: [{ ...sample(1000), avgHealth: Infinity }],
      };
      yield* f.send(invalid);
      expect(f.app.store.get().lastSequence).toBe(-1);
    }),
);

effectTest("a burst that fills the receiver queue reports one diagnostic", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.app.start();
    yield* Effect.yieldNow.pipe(
      Effect.repeat({ until: () => f.listeners.size > 0 }),
      Effect.timeout("1 second"),
    );
    for (const listener of f.listeners) {
      for (let i = 0; i < 256; i++) listener({ type: "ready" });
    }
    const warnings = f.app.store
      .get()
      .diagnostics.filter(({ event }) => event.includes("queue full"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.event).toMatch(/dropped 12[78]|dropped 129/u);
  }),
);

for (const event of [
  { type: "shutdown" },
  { type: "disconnected", senderId: "owner" },
] satisfies ReceiverEvent[]) {
  effectTest(`a full metrics queue preserves ${event.type}`, () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.hello();
      f.app.start();
      yield* Effect.yieldNow.pipe(
        Effect.repeat({ until: () => f.listeners.size > 0 }),
        Effect.timeout("1 second"),
      );
      for (const listener of f.listeners) {
        for (let i = 0; i < 256; i++)
          listener({
            type: "message",
            senderId: "owner",
            payload: f.metrics(i),
          });
        listener(event);
      }
      yield* Effect.yieldNow.pipe(
        Effect.repeat({ until: () => f.app.store.get().ownerId === null }),
        Effect.timeout("2 seconds"),
      );
      expect(f.app.store.get().phase).toBe("disconnected");
      expect(f.app.store.get().lastSequence).toBeGreaterThan(-1);
    }),
  );
}

effectTest("scoped startup runs once and releases every listener", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.app.start();
    f.app.start();
    yield* Effect.sleep("10 millis");
    expect(f.counts().starts).toBe(1);
    expect(f.listeners.size).toBe(1);
    yield* f.hello();
    yield* f.send(f.metrics(0));
    yield* f.clock.adjust("31 seconds");
    yield* Effect.sleep("10 millis");
    expect(f.app.store.get().phase).toBe("disconnected");
    expect(f.displayState()).toBe("Disconnected");
    expect(f.app.store.get().metrics.size).toBe(1);
    yield* f.hello();
    expect(f.app.store.get().metrics.size).toBe(0);
    yield* f.dispose;
    expect(f.listeners.size).toBe(0);
    expect(f.counts().stops).toBe(1);
  }),
);

effectTest("dispose clears stored metrics", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.hello();
    yield* f.send(f.metrics(0));
    expect(f.app.store.get().metrics.size).toBe(1);
    yield* f.dispose;
    expect(f.app.store.get().metrics.size).toBe(0);
  }),
);

effectTest("settings validate and apply only to the owner", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.hello();
    const settings = { ...DEFAULT_SETTINGS, scale: "large" } as const;
    yield* f.send(
      {
        type: "SETTINGS",
        requestId: "settings",
        sessionId: "session",
        settings,
      },
      "intruder",
    );
    expect(f.app.store.get().settings.scale).toBe("normal");
    yield* f.send({
      type: "SETTINGS",
      requestId: "settings",
      sessionId: "session",
      settings,
    });
    expect(f.app.store.get().settings.scale).toBe("large");
  }),
);

test("history stays sorted and bounded", () => {
  const history = Array.from({ length: MAX_SNAPSHOTS + 50 }, (_, i) =>
    sample(i),
  );
  const merged = mergeSnapshots(Arr.reverse(history), [
    sample(MAX_SNAPSHOTS + 1),
  ]);
  expect(merged).toHaveLength(MAX_SNAPSHOTS);
  expect(merged.at(0)?.timestamp).toBe(50);
  expect(merged.at(-1)?.timestamp).toBe(MAX_SNAPSHOTS + 49);
});

effectTest(
  "a late CAF ready event cannot replace an established connection",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.hello();
      yield* f.dispatch({ type: "ready" });
      expect(f.app.store.get().phase).toBe("connected");
      expect(f.app.store.get().ownerId).toBe("owner");
    }),
);

for (const id of [
  "bcbb1261-f200-4d90-bfab-b92f2fe3a92b",
  "private-marker?token=secret",
]) {
  effectTest(
    `message failures record only ${id.startsWith("private") ? "a fallback" : "the request UUID"}`,
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        f.failReplies();
        f.app.start();
        yield* Effect.yieldNow.pipe(
          Effect.repeat({ until: () => f.listeners.size > 0 }),
          Effect.timeout("1 second"),
        );
        for (const listener of f.listeners)
          listener({
            type: "message",
            senderId: "owner",
            payload: {
              type: "HELLO",
              requestId: id,
              sessionId: "session",
              version: PROTOCOL_VERSION,
            },
          });
        yield* Effect.yieldNow.pipe(
          Effect.repeat({ until: () => f.app.store.get().phase === "failed" }),
          Effect.timeout("1 second"),
        );
        expect(f.app.store.get().diagnostics.at(-1)?.event).toBe(
          `Cast message processing failed (request ${id.startsWith("private") ? "unavailable" : id})`,
        );
      }),
  );
}
