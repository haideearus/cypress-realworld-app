import { omit, flow, first, isEmpty } from "lodash/fp";
import { dataMachine } from "./dataMachine";
import { httpClient } from "../utils/asyncUtils";

export const transactionDetailMachine = dataMachine("transactionData").withConfig({
  services: {
    fetchData: async (ctx, event: any) => {
      const payload = omit("type", event);
      const contextTransactionId = !isEmpty(ctx.results) && first(ctx.results)["id"];
      // A FETCH event carrying its own transactionId (e.g. a route change to a
      // different transaction) always takes precedence over whatever is
      // currently cached in context. Only fall back to the cached context
      // transaction id when the triggering event has no transactionId of its
      // own (e.g. the refresh that follows a successful LIKE/comment/update
      // action), so that refresh keeps showing the current item.
      const transactionId = payload.transactionId || contextTransactionId;
      const resp = await httpClient.get(`/transactions/${transactionId}`);
      // @ts-ignore
      return { results: [resp.data.transaction] };
    },
    createData: async (ctx, event: any) => {
      let route = event.entity === "LIKE" ? "likes" : "comments";
      const payload = flow(omit("type"), omit("entity"))(event);
      const resp = await httpClient.post(`/${route}/${payload.transactionId}`, payload);
      return resp.data;
    },
    updateData: async (ctx, event: any) => {
      // Prefer the update the machine queued for this save; falling back to the
      // triggering event keeps behavior unchanged for a plain, un-queued update.
      const payload = ctx.pendingUpdate ?? omit("type", event);
      const contextTransactionId = !isEmpty(ctx.results) && first(ctx.results)["id"];
      const transactionId = contextTransactionId || payload.id;
      const resp = await httpClient.patch(`/transactions/${transactionId}`, payload);
      return resp.data;
    },
  },
});
