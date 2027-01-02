import { Machine, assign } from "xstate";
import { concat, omit } from "lodash/fp";

export interface DataSchema {
  states: {
    idle: {};
    loading: {};
    updating: {};
    creating: {};
    deleting: {};
    success: {
      states: {
        unknown: {};
        withData: {};
        withoutData: {};
      };
    };
    failure: {};
  };
}

type SuccessEvent = { type: "SUCCESS"; results: any[]; pageData: object };
type FailureEvent = { type: "FAILURE"; message: string };
export type DataEvents =
  | { type: "FETCH" }
  | { type: "UPDATE" }
  | { type: "CREATE" }
  | { type: "DELETE" }
  | SuccessEvent
  | FailureEvent;

export interface DataContext {
  pageData?: object;
  results?: any[];
  message?: string;
  // The update currently being saved (sent to the `updateData` service).
  pendingUpdate?: any;
  // Additional UPDATE requests accepted while a prior update is still saving.
  // These are processed one at a time, in order, once the in-flight save settles,
  // so an accepted dismissal is never silently dropped.
  updateQueue?: any[];
}

export const dataMachine = (machineId: string) =>
  Machine<DataContext, DataSchema, DataEvents>(
    {
      id: machineId,
      initial: "idle",
      context: {
        pageData: {},
        results: [],
        message: undefined,
        pendingUpdate: undefined,
        updateQueue: [],
      },
      states: {
        idle: {
          on: {
            FETCH: "loading",
            CREATE: "creating",
            UPDATE: { target: "updating", actions: "setPendingUpdate" },
            DELETE: "deleting",
          },
        },
        loading: {
          invoke: {
            src: "fetchData",
            onDone: { target: "success" },
            onError: { target: "failure", actions: "setMessage" },
          },
        },
        updating: {
          invoke: {
            src: "updateData",
            onDone: [
              { target: "updating", cond: "hasQueuedUpdates", actions: "dequeueUpdate" },
              { target: "loading" },
            ],
            onError: [
              {
                target: "updating",
                cond: "hasQueuedUpdates",
                actions: ["dequeueUpdate", "setMessage"],
              },
              { target: "failure", actions: "setMessage" },
            ],
          },
          on: {
            // A second (or later) UPDATE accepted while a save is already in flight
            // must not be dropped: queue it instead of transitioning away, which
            // would otherwise cancel/replace the in-flight invocation and lose it.
            UPDATE: { actions: "enqueueUpdate" },
          },
        },
        creating: {
          invoke: {
            src: "createData",
            onDone: { target: "loading" },
            onError: { target: "failure", actions: "setMessage" },
          },
        },
        deleting: {
          invoke: {
            src: "deleteData",
            onDone: { target: "loading" },
            onError: { target: "failure", actions: "setMessage" },
          },
        },
        success: {
          entry: ["setResults", "setPageData"],
          on: {
            FETCH: "loading",
            CREATE: "creating",
            UPDATE: { target: "updating", actions: "setPendingUpdate" },
            DELETE: "deleting",
          },
          initial: "unknown",
          states: {
            unknown: {
              on: {
                "": [{ target: "withData", cond: "hasData" }, { target: "withoutData" }],
              },
            },
            withData: {},
            withoutData: {},
          },
        },
        failure: {
          entry: ["setMessage"],
          on: {
            FETCH: "loading",
            CREATE: "creating",
            UPDATE: { target: "updating", actions: "setPendingUpdate" },
            DELETE: "deleting",
          },
        },
      },
    },
    {
      actions: {
        setResults: assign((ctx: DataContext, event: any) => ({
          results:
            event.data && event.data.pageData && event.data.pageData.page > 1
              ? concat(ctx.results, event.data.results)
              : event.data.results,
        })),
        setPageData: assign((ctx: DataContext, event: any) => ({
          pageData: event.data.pageData,
        })),

        setMessage: assign((ctx, event: any) => ({
          message: event.data?.message ?? event.message,
        })),

        setPendingUpdate: assign((ctx: DataContext, event: any) => ({
          pendingUpdate: omit("type", event),
        })),
        enqueueUpdate: assign((ctx: DataContext, event: any) => ({
          updateQueue: concat(ctx.updateQueue || [], [omit("type", event)]),
        })),
        dequeueUpdate: assign((ctx: DataContext) => ({
          pendingUpdate: (ctx.updateQueue || [])[0],
          updateQueue: (ctx.updateQueue || []).slice(1),
        })),
      },
      guards: {
        hasData: (ctx: DataContext, event) => !!ctx.results && ctx.results.length > 0,
        hasQueuedUpdates: (ctx: DataContext) => !!ctx.updateQueue && ctx.updateQueue.length > 0,
      },
    }
  );
