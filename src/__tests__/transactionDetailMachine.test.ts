import { describe, expect, test, vi, beforeEach } from "vitest";
import { interpret, InterpreterFrom, StateFrom } from "xstate";
import { transactionDetailMachine } from "../machines/transactionDetailMachine";
import { httpClient } from "../utils/asyncUtils";

// Mock the shared HTTP client so the real transactionDetailMachine can be
// exercised end to end (real fetchData/createData service implementations)
// without ever making a live network call.
vi.mock("../utils/asyncUtils", () => ({
  httpClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

const mockedGet = httpClient.get as any;
const mockedPost = httpClient.post as any;

const transactionA = { id: "transaction-A", description: "Lunch with Alice" };
const transactionB = { id: "transaction-B", description: "Dinner with Bob" };

describe("transactionDetailMachine", () => {
  let service: InterpreterFrom<typeof transactionDetailMachine>;
  let transitions: StateFrom<typeof transactionDetailMachine>[];
  let cursor: number;

  // Consumes transitions in chronological order (never re-matching a state
  // that an earlier `nextSuccess` call already consumed), so a call made
  // right after sending an event can only resolve once that event has
  // actually produced a *new* matching state - never by replaying a state
  // that was already current before the event was sent.
  const nextSuccess = (
    predicate: (state: StateFrom<typeof transactionDetailMachine>) => boolean = () => true,
    timeoutMs = 2000
  ): Promise<StateFrom<typeof transactionDetailMachine>> =>
    new Promise((resolve, reject) => {
      const start = Date.now();
      const check = () => {
        while (cursor < transitions.length) {
          const state = transitions[cursor];
          cursor++;
          if (state.matches("success") && predicate(state)) {
            resolve(state);
            return;
          }
        }
        if (Date.now() - start > timeoutMs) {
          reject(new Error("Timed out waiting for expected transactionDetailMachine state"));
          return;
        }
        setTimeout(check, 0);
      };
      check();
    });

  beforeEach(() => {
    mockedGet.mockReset();
    mockedPost.mockReset();

    mockedGet.mockImplementation(async (url: string) => {
      if (url === `/transactions/${transactionA.id}`) {
        return { data: { transaction: transactionA } };
      }
      if (url === `/transactions/${transactionB.id}`) {
        return { data: { transaction: transactionB } };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    mockedPost.mockImplementation(async (url: string, payload: any) => ({
      data: { transaction: { id: payload.transactionId } },
    }));

    transitions = [];
    cursor = 0;
    service = interpret(transactionDetailMachine);
    service.onTransition((state) => transitions.push(state));
    service.start();
  });

  test("initial load: FETCH with a transaction id loads that transaction (control case)", async () => {
    service.send("FETCH", { transactionId: transactionA.id });

    const loaded = await nextSuccess();

    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet).toHaveBeenCalledWith(`/transactions/${transactionA.id}`);
    expect(loaded.context.results?.[0]?.id).toBe(transactionA.id);
  });

  test("a FETCH for a new transaction id wins over a previous result still in context", async () => {
    service.send("FETCH", { transactionId: transactionA.id });
    const loadedA = await nextSuccess();
    expect(loadedA.context.results?.[0]?.id).toBe(transactionA.id);

    // Simulate navigating, within the same mounted component/machine, from
    // transaction A's detail route to transaction B's detail route.
    service.send("FETCH", { transactionId: transactionB.id });

    const loadedB = await nextSuccess();

    expect(mockedGet).toHaveBeenCalledTimes(2);
    expect(mockedGet).toHaveBeenNthCalledWith(1, `/transactions/${transactionA.id}`);
    expect(mockedGet).toHaveBeenNthCalledWith(2, `/transactions/${transactionB.id}`);
    expect(loadedB.context.results?.[0]?.id).toBe(transactionB.id);
  });

  test("a refresh triggered by a successful action (e.g. Like) with no new route id keeps showing the current transaction", async () => {
    service.send("FETCH", { transactionId: transactionA.id });
    await nextSuccess();

    service.send("FETCH", { transactionId: transactionB.id });
    const loadedB = await nextSuccess();
    expect(loadedB.context.results?.[0]?.id).toBe(transactionB.id);

    mockedGet.mockClear();
    mockedPost.mockClear();

    // Like the currently displayed transaction (B). This mirrors
    // TransactionDetailContainer's `transactionLike`, which sends CREATE
    // without any transactionId on the event itself, relying on context to
    // refresh the right item.
    service.send("CREATE", { entity: "LIKE", transactionId: transactionB.id });

    const refreshed = await nextSuccess();

    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(mockedPost).toHaveBeenCalledWith(`/likes/${transactionB.id}`, {
      transactionId: transactionB.id,
    });

    // The post-action refresh must re-fetch the currently displayed
    // transaction (B), not fall back to the first-ever loaded one (A).
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet).toHaveBeenCalledWith(`/transactions/${transactionB.id}`);
    expect(refreshed.context.results?.[0]?.id).toBe(transactionB.id);
  });
});
