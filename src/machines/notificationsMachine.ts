import { isEmpty, omit } from "lodash/fp";
import { dataMachine } from "./dataMachine";
import { httpClient } from "../utils/asyncUtils";

export const notificationsMachine = dataMachine("notifications").withConfig({
  services: {
    fetchData: async (ctx, event: any) => {
      const payload = omit("type", event);
      const resp = await httpClient.get(`/notifications`, {
        params: !isEmpty(payload) && event.type === "FETCH" ? payload : undefined,
      });
      return resp.data;
    },
    updateData: async (ctx, event: any) => {
      // Prefer the update the machine queued for this save; falling back to the
      // triggering event keeps behavior unchanged for a plain, un-queued update.
      const payload = ctx.pendingUpdate ?? omit("type", event);
      const resp = await httpClient.patch(`/notifications/${payload.id}`, payload);
      return resp.data;
    },
  },
});
