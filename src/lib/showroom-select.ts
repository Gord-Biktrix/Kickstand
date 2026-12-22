/**
 * Pure showroom selection (no Next.js imports — unit-testable). See current-showroom.ts for the
 * request-bound wrapper that reads the cookie and the signed-in user.
 */
import type { DbOrTx } from "@/db/client";
import type { StaffUser } from "@/db/schema";
import { hasRole } from "./roles";
import { listShowrooms, type ShowroomCtx } from "./showroom";

export { SHOWROOM_COOKIE } from "./store-cookie";

export type UserLike = (Pick<StaffUser, "role" | "showroomId"> & Partial<Pick<StaffUser, "extraShowroomIds">>) | null;

/** Anyone signed in may *look at* any store (Gord: "view access only"). Editing is a separate question — see canEditShowroom. */
export function canSwitchShowroom(user: UserLike): boolean {
  return !!user;
}

/**
 * Admins edit everywhere. Managers and staff edit their home store and any extra profile they belong to
 * (staff_users.extra_showroom_ids, e.g. floor staff who also take online calls); others are view-only.
 * An account with no home store is treated as at home everywhere (legacy single-store accounts).
 */
export function canEditShowroom(user: UserLike, showroom: Pick<ShowroomCtx, "id">): boolean {
  if (!user) return false;
  if (hasRole(user.role, "admin")) return true;
  return !user.showroomId || user.showroomId === showroom.id || (user.extraShowroomIds ?? []).includes(showroom.id);
}

/** Why the current store is read-only for this user, or null when they may edit it. */
export function readOnlyReason(user: UserLike, showroom: Pick<ShowroomCtx, "id" | "name">, home: Pick<ShowroomCtx, "name" | "slug"> | null): string | null {
  if (canEditShowroom(user, showroom)) return null;
  return `You're viewing ${showroom.name} (view only). Switch back to ${home?.name ?? "your store"} to make changes.`;
}

/**
 * The store to show: the cookie's slug when it names a real store, else the user's home
 * (staff_users.showroom_id), else the default.
 */
export function pickShowroom(all: ShowroomCtx[], user: UserLike, cookieSlug: string | null | undefined, defaultSlug: string): ShowroomCtx {
  if (all.length === 0) throw new Error("No showrooms — run the seed");
  const home = user?.showroomId ? all.find((s) => s.id === user.showroomId) ?? null : null;
  const fallback = home ?? all.find((s) => s.slug === defaultSlug) ?? all[0];
  if (!canSwitchShowroom(user)) return fallback;
  const fromCookie = cookieSlug ? all.find((s) => s.slug === cookieSlug) ?? null : null;
  return fromCookie ?? fallback;
}

/** The showroom whose Lightspeed shop id matches the button's `shopID`, or null when no store is live there yet. */
export async function showroomForLightspeedShop(dbx: DbOrTx, shopID: string | number): Promise<ShowroomCtx | null> {
  const n = Number(shopID);
  if (!Number.isFinite(n)) return null;
  const all = await listShowrooms(dbx);
  return all.find((s) => s.settings.lightspeed.shop_id === n) ?? null;
}

/** Detail pages, which belong to one store, and the list each falls back to. /new forms work in every store. */
const DETAIL = /^\/app\/(units|orders|customers|bookings|workshop)\/(?!new(?:[/?#]|$))([^/?#]+)/;
const SECTION_LIST: Record<string, string> = { units: "/app/bikes", orders: "/app/bikes", customers: "/app/search", bookings: "/app", workshop: "/app/workshop" };
const SECTION_KIND = { units: "unit", orders: "order", customers: "customer", bookings: "booking", workshop: "job" } as const;

/**
 * Where a store switch should land. Detail pages (a bike, an order, a customer, a booking, a workshop job) belong to
 * one store, so keeping the path after switching would 404; `recordInTarget` says whether the record also exists
 * in the store being switched to. When it doesn't, fall back to that section's list page. Anything
 * else (lists, settings, the schedule) is the same page in every store and is kept as-is.
 */
export function landingAfterSwitch(nextPath: string, recordInTarget: boolean): string {
  const m = DETAIL.exec(nextPath);
  return !m || recordInTarget ? nextPath : SECTION_LIST[m[1]];
}

/** The detail record a path points at, if any — used by /app/switch to check it exists in the new store. */
export function detailTarget(nextPath: string): { kind: "unit" | "order" | "customer" | "booking" | "job"; id: string } | null {
  const m = DETAIL.exec(nextPath);
  return m ? { kind: SECTION_KIND[m[1] as keyof typeof SECTION_KIND], id: decodeURIComponent(m[2]) } : null;
}
