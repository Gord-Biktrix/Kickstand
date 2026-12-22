import type { StaffUser } from "@/db/schema";
import { canManage } from "./roles";

/**
 * "View as": the super admin sees Kickstand as someone else does, to check what they can see and reach. Look only:
 * requireActor refuses every change meanwhile, so nothing is ever recorded under the other person's name.
 *
 * The cookie holds the other person's staff id. It isn't trusted: getSession honours it only when the signed-in
 * account is the super admin, so anyone else setting it gets nothing. Readable by the page so the header can tell
 * when another tab started or stopped it.
 */
export const VIEW_AS_COOKIE = "ks_view_as";
/** Ends by itself, so it isn't left on by accident. */
export const VIEW_AS_SECONDS = 60 * 60;

type Person = Pick<StaffUser, "id" | "role" | "active">;

/** Only the super admin, only someone below them, and only an account that could sign in itself. */
export function mayViewAs(actor: Pick<StaffUser, "id" | "role">, target: Person): boolean {
  return actor.role === "owner" && target.active && target.id !== actor.id && canManage(actor.role, target.role);
}

export function viewAsRefusal(name: string): string {
  return `You're viewing as ${name}, so nothing was saved. Press "Stop viewing" at the top to make changes.`;
}

/** Whether a header drawn for `rendered` (the viewed person's id, or "" for yourself) no longer matches the cookie. */
export function viewAsIsStale(rendered: string, documentCookie: string): boolean {
  const pair = documentCookie.split("; ").find((c) => c.startsWith(`${VIEW_AS_COOKIE}=`));
  return (pair ? pair.slice(VIEW_AS_COOKIE.length + 1) : "") !== rendered;
}
