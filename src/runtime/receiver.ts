import {
  DEFAULT_SETTINGS,
  type DisplaySettings,
  MAX_PAYLOAD_BYTES,
  type MetricsDistributions,
  type MetricsSnapshot,
  mergeSnapshots,
  PROTOCOL_VERSION,
  payloadBytes,
  type ReceiverMessage,
  SenderMessage,
  type Visibility,
} from "@soulfiremc/cast-protocol";
import { createStore } from "@tanstack/react-store";
import {
  Cause,
  Clock,
  Effect,
  type Fiber,
  type Layer,
  ManagedRuntime,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";

import { type ReceiverEvent, ReceiverPlatform } from "./platform";

export interface MetricsData {
  readonly snapshots: readonly MetricsSnapshot[];
  readonly distributions: MetricsDistributions;
  readonly instanceInfo: {
    readonly name: string;
    readonly onlineBots: number;
    readonly desiredBots: number;
  };
}
export interface Diagnostic {
  readonly id: number;
  readonly timestamp: number;
  readonly event: string;
}
export interface ReceiverState {
  readonly phase:
    | "starting"
    | "waiting"
    | "connected"
    | "disconnected"
    | "failed";
  readonly visibility: Visibility;
  readonly ownerId: string | null;
  readonly sessionId: string | null;
  readonly instanceId: string | null;
  readonly lastSequence: number;
  readonly lastSeen: number;
  readonly receivedAt: number;
  readonly now: number;
  readonly error: string | null;
  readonly settings: DisplaySettings;
  readonly diagnostics: readonly Diagnostic[];
  readonly metrics: ReadonlyMap<string, MetricsData>;
}

const emptyReadings = () => ({
  instanceId: null,
  lastSequence: -1,
  receivedAt: 0,
  metrics: new Map<string, MetricsData>(),
});

export function createReceiver(layer: Layer.Layer<ReceiverPlatform>) {
  const runtime = ManagedRuntime.make(layer);
  const store = createStore<ReceiverState>({
    phase: "starting",
    visibility: "unknown",
    ownerId: null,
    sessionId: null,
    ...emptyReadings(),
    lastSeen: 0,
    now: 0,
    error: null,
    settings: DEFAULT_SETTINGS,
    diagnostics: [],
  });
  let disposal: Promise<void> | undefined;
  let diagnosticId = 0;
  let fiber: Fiber.Fiber<void> | undefined;
  const patch = (update: Partial<ReceiverState>) => {
    store.setState((state) => ({ ...state, ...update }));
  };
  const record = (event: string) => {
    store.setState((state) => ({
      ...state,
      diagnostics: [
        ...state.diagnostics,
        { id: ++diagnosticId, timestamp: state.now, event },
      ].slice(-100),
    }));
  };

  const disconnect = (reason: string) =>
    Effect.gen(function* () {
      const platform = yield* ReceiverPlatform;
      patch({ ownerId: null, sessionId: null, phase: "disconnected" });
      record(reason);
      yield* Effect.try({
        try: () => {
          platform.setState("Disconnected");
        },
        catch: (cause) => new Cause.UnknownError(cause),
      }).pipe(
        Effect.orElseSucceed(() => {
          record("Could not update the Cast display status");
        }),
      );
    });

  const handle = (event: ReceiverEvent, identify?: (id: string) => void) =>
    Effect.gen(function* () {
      const platform = yield* ReceiverPlatform;
      const now = yield* Clock.currentTimeMillis;
      patch({ now });
      if (event.type === "ready") {
        if (store.get().phase === "starting") patch({ phase: "waiting" });
        record("Cast receiver ready");
        return;
      }
      if (event.type === "visibility") {
        patch({ visibility: event.visibility });
        record(`Display ${event.visibility}`);
        return;
      }
      if (event.type === "shutdown") {
        patch({ ownerId: null, sessionId: null, phase: "disconnected" });
        return;
      }
      if (event.type === "error") {
        patch({ error: event.message, phase: "failed" });
        record(event.message);
        return;
      }
      if (event.type === "disconnected") {
        if (event.senderId === store.get().ownerId)
          yield* disconnect("Sender disconnected");
        return;
      }
      const reply = (message: ReceiverMessage) => {
        platform.send(event.senderId, message);
      };
      const decoded = yield* Effect.try({
        try: () =>
          payloadBytes(event.payload) <= MAX_PAYLOAD_BYTES
            ? Schema.decodeUnknownOption(SenderMessage)(event.payload)
            : Option.none(),
        catch: (cause) => new Cause.UnknownError(cause),
      }).pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(decoded)) {
        reply({
          type: "ERROR",
          requestId: "",
          code: "INVALID_MESSAGE",
          message: "The Cast message is invalid. Update the SoulFire app.",
        });
        record("Rejected invalid message");
        return;
      }
      const message = decoded.value;
      if (
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
          message.requestId,
        )
      )
        identify?.(message.requestId);
      const request = {
        requestId: message.requestId,
        sessionId: message.sessionId,
      };
      const state = store.get();
      if (message.type === "HELLO") {
        if (message.version !== PROTOCOL_VERSION) {
          reply({
            type: "ERROR",
            requestId: message.requestId,
            code: "VERSION_MISMATCH",
            message:
              "Update SoulFire and the Cast receiver to compatible versions.",
          });
          return;
        }
        if (
          state.ownerId !== null &&
          state.ownerId !== "" &&
          (state.ownerId !== event.senderId ||
            state.sessionId !== message.sessionId)
        ) {
          reply({
            type: "ERROR",
            requestId: message.requestId,
            code: "BUSY",
            message:
              "Another SoulFire client controls this display. Stop its cast before connecting.",
          });
          return;
        }
        const sameCast =
          state.ownerId === event.senderId &&
          state.sessionId === message.sessionId;
        patch({
          ...(sameCast ? {} : emptyReadings()),
          ownerId: event.senderId,
          sessionId: message.sessionId,
          phase: "connected",
          lastSeen: now,
          error: null,
        });
        reply({ type: "READY", ...request, version: PROTOCOL_VERSION });
        if (!sameCast) platform.setState("Connected, waiting for metrics");
        record("Sender connected");
        return;
      }
      if (
        state.ownerId !== event.senderId ||
        state.sessionId !== message.sessionId
      ) {
        reply({
          type: "ERROR",
          requestId: message.requestId,
          code: "SESSION_MISMATCH",
          message: "This Cast session has expired. Reconnect from SoulFire.",
        });
        return;
      }
      patch({ lastSeen: now });
      switch (message.type) {
        case "METRICS": {
          if (message.sequence > state.lastSequence) {
            if (state.instanceId !== message.instanceId && !message.reset) {
              reply({
                type: "ERROR",
                requestId: message.requestId,
                code: "INVALID_MESSAGE",
                message: "A project change requires a fresh metrics history.",
              });
              return;
            }
            store.setState((current) => {
              const metrics = new Map(current.metrics);
              const previous = metrics.get(message.instanceId);
              metrics.set(message.instanceId, {
                snapshots: mergeSnapshots(
                  message.reset ? [] : (previous?.snapshots ?? []),
                  message.snapshots,
                ),
                distributions: message.distributions,
                instanceInfo: message.instanceInfo,
              });
              if (
                state.instanceId !== null &&
                state.instanceId !== "" &&
                state.instanceId !== message.instanceId
              )
                metrics.delete(state.instanceId);
              return {
                ...current,
                metrics,
                instanceId: message.instanceId,
                lastSequence: message.sequence,
                receivedAt: now,
              };
            });
            platform.setState(message.instanceInfo.name);
          }
          reply({ type: "ACK", ...request });
          break;
        }
        case "SETTINGS": {
          patch({ settings: message.settings });
          reply({ type: "ACK", ...request });
          break;
        }
        case "PING": {
          const data =
            state.instanceId === null
              ? undefined
              : state.metrics.get(state.instanceId);
          reply({
            type: "STATUS",
            ...request,
            visibility: state.visibility,
            lastSequence: state.lastSequence,
            receivedAt: state.receivedAt,
            metricsAt: data?.snapshots.at(-1)?.timestamp ?? 0,
          });
          break;
        }
        case "RELEASE": {
          reply({ type: "ACK", ...request });
          patch({ ownerId: null, sessionId: null, phase: "disconnected" });
          platform.stop();
          break;
        }
      }
    });
  const tick = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const state = store.get();
    patch({ now });
    if (
      state.ownerId !== null &&
      state.ownerId !== "" &&
      now - state.lastSeen > 30_000
    ) {
      yield* disconnect("Sender heartbeat expired");
    }
  });
  return {
    store,
    dispatch: (event: ReceiverEvent) => runtime.runPromise(handle(event)),
    start: () => {
      if (fiber !== undefined || disposal !== undefined) return;
      const events = Stream.callback<ReceiverEvent, never, ReceiverPlatform>(
        (queue) =>
          Effect.gen(function* () {
            const platform = yield* ReceiverPlatform;
            // Keep a single FIFO so an older HELLO cannot reclaim ownership
            // after disconnect. Only CAF lifecycle events may exceed the cap.
            let dropped = 0;
            let burstId = 0;
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                platform.subscribe((event) => {
                  const full = runtime.runSync(Queue.size(queue)) >= 128;
                  if (
                    full &&
                    event.type !== "shutdown" &&
                    event.type !== "disconnected"
                  ) {
                    dropped++;
                    const summary = `Receiver event queue full, dropped ${dropped}`;
                    if (dropped === 1) {
                      record(summary);
                      burstId = diagnosticId;
                    } else {
                      store.setState((state) => ({
                        ...state,
                        diagnostics: state.diagnostics.map((item) =>
                          item.id === burstId
                            ? { ...item, event: summary }
                            : item,
                        ),
                      }));
                    }
                    return;
                  }
                  if (!full) dropped = 0;
                  runtime.runSync(Queue.offer(queue, event));
                }),
              ),
              (unsubscribe) => Effect.sync(unsubscribe),
            );
            yield* Effect.acquireRelease(Effect.sync(platform.start), () =>
              Effect.sync(platform.stop),
            );
          }),
      );
      fiber = runtime.runFork(
        Effect.all(
          [
            Stream.runForEach(events, (event) => {
              let requestId = "unavailable";
              return handle(event, (id) => {
                requestId = id;
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.gen(function* () {
                    if (Cause.hasInterruptsOnly(cause))
                      return yield* Effect.interrupt;
                    record(
                      `Cast message processing failed (request ${requestId})`,
                    );
                    patch({
                      phase: "failed",
                      error:
                        "The receiver could not process a message. Reconnect from SoulFire.",
                    });
                    return yield* Effect.logError(
                      "Cast message processing failed",
                    ).pipe(
                      Effect.annotateLogs({ requestId, eventType: event.type }),
                    );
                  }),
                ),
              );
            }),
            Effect.forever(tick.pipe(Effect.andThen(Effect.sleep("1 second")))),
          ],
          { concurrency: "unbounded", discard: true },
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (Cause.hasInterruptsOnly(cause))
                return yield* Effect.interrupt;
              record("Cast receiver startup failed");
              patch({
                phase: "failed",
                error:
                  "The Cast runtime is unavailable. Launch this display from SoulFire.",
              });
              return yield* Effect.logError("Cast receiver startup failed");
            }),
          ),
        ),
      );
    },
    dispose: () => {
      // Disposing the runtime interrupts and awaits the receiver fiber it forked.
      disposal ??= runtime.runPromise(
        runtime.disposeEffect.pipe(
          Effect.andThen(
            Effect.sync(() => {
              patch({ metrics: new Map() });
            }),
          ),
        ),
      );
      return disposal;
    },
  };
}
export type Receiver = ReturnType<typeof createReceiver>;
