import { createStore } from "./store";

/** Whether the visitor is being offered a reload, because the server has a newer build. */
export const updateOffer = createStore(false);
