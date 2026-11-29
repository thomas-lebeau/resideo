import { describe, mock, test } from "node:test";
import assert from "node:assert/strict";

process.env.BALAY_CLIENT_ID = "client-id";

const { BalayDishwasher } = await import("./balay-dishwasher.mts");

type State = Record<string, unknown> | undefined;
type Internals = {
  state: State;
  processEvent(event: { items: Array<{ key: string; value: unknown }> }): void;
  processStatus(response: {
    status: Array<{ key: string; value: string }>;
  }): Record<string, unknown>;
  processState(state: NonNullable<State>): Record<string, unknown>;
  resyncState(): Promise<void>;
  haId: string | undefined;
  get(endpoint: string): Promise<unknown>;
  eventSource: { close(): void } | undefined;
  startEventStream(): void;
  resetIdleTimer(): void;
  stop(): Promise<void>;
};

const DOOR_STATE = "BSH.Common.Status.DoorState";
const OPERATION_STATE = "BSH.Common.Status.OperationState";
const DOOR_OPEN = "BSH.Common.EnumType.DoorState.Open";
const DOOR_CLOSED = "BSH.Common.EnumType.DoorState.Closed";
const RUN = "BSH.Common.EnumType.OperationState.Run";
const READY = "BSH.Common.EnumType.OperationState.Ready";

function createPlugin(state?: State) {
  const plugin = new BalayDishwasher() as unknown as Internals;
  plugin.state = state;
  return plugin;
}

describe("BalayDishwasher", () => {
  test("processStatus extracts door and operation state", () => {
    const plugin = createPlugin();

    assert.deepEqual(
      plugin.processStatus({
        status: [
          { key: OPERATION_STATE, value: RUN },
          { key: DOOR_STATE, value: DOOR_CLOSED },
        ],
      }),
      { door_state: DOOR_CLOSED, operation_state: RUN }
    );
  });

  test("processEvent applies status and notification items", () => {
    const plugin = createPlugin({
      name: "Dishwasher",
      door_state: DOOR_CLOSED,
      operation_state: READY,
      active_program: undefined,
    });

    plugin.processEvent({
      items: [
        { key: OPERATION_STATE, value: RUN },
        { key: DOOR_STATE, value: DOOR_OPEN },
        { key: "BSH.Common.Setting.PowerState", value: "BSH.Common.EnumType.PowerState.On" },
        { key: "Dishcare.Dishwasher.Option.HalfLoad", value: true },
        { key: "BSH.Common.Root.ActiveProgram", value: "Dishcare.Dishwasher.Program.Eco50" },
        { key: "BSH.Common.Event.Unknown", value: "ignored" },
      ],
    });

    assert.deepEqual(plugin.state, {
      name: "Dishwasher",
      door_state: DOOR_OPEN,
      operation_state: RUN,
      power_state: "BSH.Common.EnumType.PowerState.On",
      half_load: true,
      active_program: "Dishcare.Dishwasher.Program.Eco50",
    });
  });

  test("processEvent is a no-op before the state is initialized", () => {
    const plugin = createPlugin();

    plugin.processEvent({ items: [{ key: OPERATION_STATE, value: RUN }] });

    assert.equal(plugin.state, undefined);
  });

  test("processState reports a running program", () => {
    const plugin = createPlugin();

    assert.deepEqual(
      plugin.processState({
        name: "Dishwasher",
        door_state: DOOR_CLOSED,
        operation_state: RUN,
        active_program: "Dishcare.Dishwasher.Program.AutoHalfLoad",
      }),
      {
        type: "dishwasher",
        name: "Dishwasher",
        state: 1,
        door_state: 0,
        half_load: false,
        active_program: "auto-half-load",
      }
    );
  });

  test("processState omits program details when idle", () => {
    const plugin = createPlugin();

    assert.deepEqual(
      plugin.processState({
        name: "Dishwasher",
        door_state: DOOR_OPEN,
        operation_state: READY,
        active_program: undefined,
      }),
      { type: "dishwasher", name: "Dishwasher", state: 0, door_state: 1 }
    );
  });

  test("resyncState replaces a stale running state with the API's", async () => {
    const plugin = createPlugin({
      name: "Dishwasher",
      door_state: DOOR_CLOSED,
      operation_state: RUN,
      half_load: true,
      active_program: "Dishcare.Dishwasher.Program.Eco50",
    });
    plugin.haId = "ha-id";
    const requested: string[] = [];
    plugin.get = async (endpoint) => {
      requested.push(endpoint);
      return {
        status: [
          { key: OPERATION_STATE, value: READY },
          { key: DOOR_STATE, value: DOOR_OPEN },
        ],
      };
    };

    await plugin.resyncState();

    assert.deepEqual(requested, ["/api/homeappliances/ha-id/status"]);
    assert.deepEqual(plugin.state, {
      name: "Dishwasher",
      door_state: DOOR_OPEN,
      operation_state: READY,
      half_load: true,
      active_program: undefined,
    });
  });

  test("resyncState fetches the active program when running", async () => {
    const plugin = createPlugin({
      name: "Dishwasher",
      door_state: DOOR_CLOSED,
      operation_state: READY,
      active_program: undefined,
    });
    plugin.haId = "ha-id";
    plugin.get = async (endpoint) =>
      endpoint.endsWith("/programs/active")
        ? { key: "Dishcare.Dishwasher.Program.Eco50" }
        : {
            status: [
              { key: OPERATION_STATE, value: RUN },
              { key: DOOR_STATE, value: DOOR_CLOSED },
            ],
          };

    await plugin.resyncState();

    assert.equal(plugin.state?.operation_state, RUN);
    assert.equal(plugin.state?.active_program, "Dishcare.Dishwasher.Program.Eco50");
  });

  test("resyncState keeps the current state when the API fails", async () => {
    const state = {
      name: "Dishwasher",
      door_state: DOOR_CLOSED,
      operation_state: RUN,
      active_program: undefined,
    };
    const plugin = createPlugin({ ...state });
    plugin.get = async () => {
      throw new Error("offline");
    };

    await plugin.resyncState();

    assert.deepEqual(plugin.state, state);
  });

  test("restarts the event stream once it has been idle for 2 minutes", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });

    const plugin = createPlugin();
    const close = mock.fn();
    const startEventStream = mock.fn();
    plugin.eventSource = { close };
    plugin.startEventStream = startEventStream;
    t.after(() => plugin.stop());

    plugin.resetIdleTimer();
    t.mock.timers.tick(119_999);
    // An event (e.g. KEEP-ALIVE) arrives and pushes the deadline back
    plugin.resetIdleTimer();
    t.mock.timers.tick(119_999);

    assert.equal(startEventStream.mock.callCount(), 0);

    t.mock.timers.tick(1);

    assert.equal(close.mock.callCount(), 1);
    assert.equal(startEventStream.mock.callCount(), 1);
  });
});
