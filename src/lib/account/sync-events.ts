import { createListeners } from "@/lib/listeners";

const listeners = createListeners();

export const requestCollectionSync = listeners.emit;
export const onCollectionChange = listeners.subscribe;
