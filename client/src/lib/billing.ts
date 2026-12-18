import type { PaymentRecord, Project, User } from "../types";

export function activePersonalPlan(user: Pick<User, "plan" | "planExpiresAt"> | null | undefined, timeSeconds = Math.floor(Date.now() / 1000)): string {
  return user && (user.planExpiresAt === null || user.planExpiresAt > timeSeconds) ? user.plan : "free";
}

export function occupiedFreeSlot<T extends Pick<Project, "personalOwner" | "archived">>(
  user: Pick<User, "plan" | "planExpiresAt"> | null | undefined, projects: readonly T[] | null,
) {
  if (["pro","studio"].includes(activePersonalPlan(user))) return;
  return projects?.find(p => p.personalOwner && !p.archived);
}

export function pendingPayPalOrder(payment: PaymentRecord | null, params: URLSearchParams): string | null {
  if (payment?.provider !== "paypal" || payment.status !== "pending" || !payment.provider_order_id) return null;
  const state = params.get("paypal");
  if (state === null || state === "approved" && params.get("token") === payment.provider_order_id) return payment.provider_order_id;
  return null;
}

export function checkoutAvailable(selected:string|undefined,methods:ReadonlyArray<{method:string;provider:string}>,demo:boolean){
  return !!selected && methods.some(m=>m.method===selected && !!m.provider && (m.provider==="demo")===demo);
}
