import { createStore } from "@/lib/store";

export type ToastKind = "info" | "success" | "error";

export interface ToastMessage {
  id: number;
  kind: ToastKind;
  text: string;
}

const toasts = createStore<readonly ToastMessage[]>([]);
let lastId = 0;

export const useToasts = toasts.useValue;

export function showToast(text: string, kind: ToastKind = "info"): void {
  toasts.set([...toasts.get(), { id: ++lastId, kind, text }]);
}

export function removeToast(id: number): void {
  toasts.set(toasts.get().filter((toast) => toast.id !== id));
}
