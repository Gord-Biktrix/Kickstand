"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { validateQuestions } from "@/lib/booking-questions";
import { removeGoogleConnection } from "@/lib/google-connection";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { appointments, capacityOverrides, capacityRules, findings as findingsTable, lsEmployees, lsWorkorders, lsWorkorderStatuses, orders, staffSessions, staffUsers, units, type BookingType } from "@/db/schema";
import { assignableRoles, canManage, clearPassword, deleteStaff, getSession, hasRole, inviteStaff, isRole, requireActor, roleLabel, SESSION_COOKIE, setPassword, setStaffActive, signOut, updateStaff } from "@/lib/auth";
import { BOOKING_ERROR_TEXT, BookingError, bookGroup, cancelBooking, recordNoShow, rescheduleBooking } from "@/lib/booking";
import { validateImport } from "@/lib/csv";
import { logEvent } from "@/lib/events";
import { bool, dollarsToCents, errorMessage, num, str, withFlash } from "@/lib/flash";
import { normalizePhone } from "@/lib/phone";
import { getSlackBot, isSlackWebhookUrl, postSlack } from "@/lib/slack";
import { addClosedDays, removeClosedDay } from "@/lib/closed-days";
import { photoFromDataUrl, removeStaffPhoto, setStaffPhoto } from "@/lib/staff-photos";
import { saskatchewanHolidays } from "@/lib/holidays";
import { FLAG_KEYS, PROGRAM_KEYS, settingsSchema, validateSettings, type ProgramSettings } from "@/lib/settings";
import { getCapacityConfig, patchShowroomSettings } from "@/lib/showroom";
import { formatDateTime, formatLongDateFromLocal, localToUtc, normalizeTime, toLocalDate } from "@/lib/time";
import { hashToken } from "@/lib/tokens";
import { attachUnit, bookableCompanions, bookableSiblings, linkOrdersForPickup, mergeIntoVisit, splitFromVisit, unlinkOrderPickup, collectParts, completeHandover, createOrder, deleteUnit, detachUnit, futureVisitFor, grantExtension, inviteAllReceived, inviteOrders, inviteUnit, inviteUnits, joinVisit, markReady, receiveUnit, resendInvite, retagUnit, startBuild, unreceiveUnit, waiveStorage } from "@/lib/units";
import { currentShowroom, SHOWROOM_COOKIE } from "@/lib/current-showroom";
import { mayViewAs, VIEW_AS_COOKIE, VIEW_AS_SECONDS } from "@/lib/view-as";
import { createShowroom, importShowroomsFromLightspeed, isProfileKind, setLightspeedLink, updateShowroomDetails } from "@/lib/showroom-admin";
import { cancelTypeBooking, createTypeBooking, getBookingDetail, rescheduleTypeBooking, resendBookingConfirmation, setBookingOutcome, syncBookingWorkorder } from "@/lib/type-bookings";
import { createBookingType, getBookingType, hoursFromForm, NEW_TYPE_DEFAULTS, setBookingTypeActive, setStoreHours, directoryStoreIds, syncDirectoryCopies, updateBookingType, updatePickupType, validateBookingType, type BookingTypeInput, listBookingTypes, isTicketType } from "@/lib/booking-types";
import { LightspeedClient, lightspeedEnabled } from "@/lib/lightspeed";
import { googleEnabled } from "@/lib/google-auth";
import { logger } from "@/lib/logger";
import { mailerKind } from "@/lib/mailer";
import { syncSpecialOrders } from "@/lib/special-orders";
import { deleteView, saveView, syncWorkorders } from "@/lib/workorders";
import type { BoardColumn } from "@/lib/workshop-columns";
import { assignMechanic, cancelTicket, markJobReady, moveJob, resolveJob } from "@/lib/workshop-moves";
import { loadJobLog, logJob } from "@/lib/job-log";
import { ensureTracker, sendTracker } from "@/lib/tracker";
import { conversationFor, markRead, savePhoto, sendText } from "@/lib/chat";
import { jobForConversation } from "@/lib/chat-view";
import { addFinding, answerFindings, changeAnswer, closeUnanswered, markTakenOff, deleteDraft, sendFindings } from "@/lib/findings";
import { deriveTrack, isCheckResult, isInspectionTask, parseChecklist, type CheckResult } from "@/lib/job-track";
import { createTicket, scheduleTicket, ticketPhotoData } from "@/lib/tickets";
import { intakeFromForm } from "@/lib/intake";
import { removeLine, saveIntake, saveLineNote, setLinePrice } from "@/lib/job-sheet";
import { jobPath } from "@/lib/workshop";

/** Run a mutation and land back on `returnTo` with a flash; auth errors surface the same way. */
async function run(returnTo: string, fn: () => Promise<string | void>): Promise<never> {
  let flash: { ok?: string; error?: string };
  try {
    const ok = await fn();
    flash = ok ? { ok } : {};
  } catch (err) {
    flash = { error: errorMessage(err) };
  }
  redirect(withFlash(returnTo, flash));
}

function safeReturn(returnTo: string | undefined, fallback: string): string {
  return returnTo && returnTo.startsWith("/app") ? returnTo : fallback;
}

export async function signOutAction() {
  await signOut();
  redirect("/login");
}

// ---- Arrivals -------------------------------------------------------------

export async function receiveUnitAction(formData: FormData) {
  const q = str(formData, "q");
  return run(`/app/arrivals${q ? `?q=${encodeURIComponent(q)}` : ""}`, async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const unit = await receiveUnit(db, { showroom, orderId: str(formData, "order_id"), boxTag: str(formData, "box_tag"), actor: user.id });
    return `Received ${unit.boxTag}. Send the invite when ready.`;
  });
}

export async function createOrderAction(formData: FormData) {
  const ref = str(formData, "order_ref");
  return run(`/app/arrivals?q=${encodeURIComponent(ref)}`, async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const source = str(formData, "source");
    const paymentStatus = str(formData, "payment_status");
    if (!["lightspeed", "shopify", "manual"].includes(source)) throw new Error("Choose a source");
    if (!["paid", "deposit"].includes(paymentStatus)) throw new Error("Choose a payment status");
    const phoneRaw = str(formData, "customer_phone");
    if (phoneRaw && !normalizePhone(phoneRaw)) throw new Error("Phone number could not be normalised");
    if (!str(formData, "customer_email") && !phoneRaw) throw new Error("Email or phone is required");
    const termsRaw = str(formData, "terms_version");
    await createOrder(
      db,
      showroom,
      {
        orderRef: ref,
        source: source as "lightspeed" | "shopify" | "manual",
        customerName: str(formData, "customer_name"),
        customerEmail: str(formData, "customer_email") || null,
        customerPhone: phoneRaw || null,
        model: str(formData, "model"),
        size: str(formData, "size") || null,
        colour: str(formData, "colour") || null,
        orderDate: str(formData, "order_date"),
        paymentStatus: paymentStatus as "paid" | "deposit",
        balanceCents: dollarsToCents(formData, "balance"),
        termsVersion: termsRaw === "1" || termsRaw === "2" ? (Number(termsRaw) as 1 | 2) : undefined,
        notes: str(formData, "notes") || null,
        smsConsent: bool(formData, "sms_consent"),
      },
      user.id,
    );
    return `Order ${ref} created.`;
  });
}

export async function updateOrderAction(orderId: string, formData: FormData) {
  return run(`/app/orders/${orderId}`, async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const phoneRaw = str(formData, "customer_phone");
    const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
    if (phoneRaw && !phone) throw new Error("Phone number could not be normalised");
    const termsRaw = str(formData, "terms_version");
    const patch: Partial<typeof orders.$inferInsert> = {
      customerName: str(formData, "customer_name") || undefined,
      customerEmail: str(formData, "customer_email") || null,
      customerPhone: phone,
      smsConsent: bool(formData, "sms_consent"),
      balanceCents: dollarsToCents(formData, "balance"),
      notes: str(formData, "notes") || null,
    };
    if (termsRaw === "1" || termsRaw === "2") patch.termsVersion = Number(termsRaw);
    await db.update(orders).set(patch).where(and(eq(orders.id, orderId), eq(orders.showroomId, showroom.id)));
    await logEvent(db, { showroomId: showroom.id, orderId, type: "order_updated", actor: user.id, payload: { fields: Object.keys(patch) } });
    return "Order updated.";
  });
}

export async function inviteUnitAction(unitId: string, returnTo: string) {
  return run(safeReturn(returnTo, "/app/arrivals"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    // Same path as the bulk invite, so a bike whose customer (or linked partner) already has a pickup joins it.
    const r = await inviteUnits(db, { showroom, unitIds: [unitId], actor: user.id });
    if (r.skipped.length) throw new Error(r.skipped.join("; "));
    if (r.joined) return "Added to the pickup they already have booked — the customer has been texted.";
    if (!r.invited) throw new Error("This bike has already been invited.");
    return "Invite sent. The clock has started.";
  });
}

export async function inviteAllAction() {
  return run("/app/arrivals", async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const { invited, errors } = await inviteAllReceived(db, { showroom, actor: user.id });
    if (errors.length) throw new Error(`Invited ${invited}; ${errors.length} failed: ${errors.join("; ")}`);
    return `Invited ${invited} customer${invited === 1 ? "" : "s"}.`;
  });
}

export async function resendInviteAction(unitId: string, returnTo: string) {
  return run(safeReturn(returnTo, `/app/units/${unitId}`), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const [outcome] = await resendInvite(db, { showroom, unitId, actor: user.id });
    if (outcome === "failed") throw new Error("Message could not be delivered — check the customer's contact details");
    return "Invite re-sent.";
  });
}

// ---- Build board / floor --------------------------------------------------

export async function startBuildAction(unitId: string, returnTo: string) {
  return run(safeReturn(returnTo, "/app/build"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    await startBuild(db, { showroom, unitId, actor: user.id });
    return "Marked as building.";
  });
}

export async function markReadyAction(unitId: string, returnTo: string) {
  return run(safeReturn(returnTo, "/app/build"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    await markReady(db, { showroom, unitId, actor: user.id });
    return "Marked as ready.";
  });
}

export async function recordNoShowAction(unitId: string, returnTo: string) {
  return run(safeReturn(returnTo, "/app"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const res = await recordNoShow(db, { showroom, unitId, actor: user.id });
    return `No-show recorded (#${res.noShowCount}). The customer has been sent a rebook link.`;
  });
}

export async function completeHandoverAction(unitId: string, formData: FormData) {
  let error: string | null = null;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    await completeHandover(db, {
      showroom,
      unitId,
      actor: user.id,
      checklist: formData.getAll("checklist").map(String),
      storageCollectedCents: dollarsToCents(formData, "storage_collected"),
      storageWaivedCents: dollarsToCents(formData, "storage_waived"),
      waiveReason: str(formData, "waive_reason") || null,
    });
  } catch (err) {
    error = errorMessage(err);
  }
  if (error) redirect(withFlash(`/app/units/${unitId}?handover=1`, { error }));
  redirect(withFlash("/app", { ok: "Handover complete." }));
}

// ---- Manager actions ------------------------------------------------------

export async function grantExtensionAction(unitId: string, returnTo: string, formData: FormData) {
  return run(safeReturn(returnTo, `/app/units/${unitId}`), async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    await grantExtension(db, { showroom, unitId, reason: str(formData, "reason"), user });
    return `Extended by ${showroom.settings.extension_days} days.`;
  });
}

export async function waiveStorageAction(unitId: string, returnTo: string, formData: FormData) {
  return run(safeReturn(returnTo, `/app/units/${unitId}`), async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    await waiveStorage(db, { showroom, unitId, amountCents: dollarsToCents(formData, "amount"), reason: str(formData, "reason"), actor: user.id });
    return "Storage waived.";
  });
}

export async function retagUnitAction(unitId: string, returnTo: string, formData: FormData) {
  return run(safeReturn(returnTo, `/app/units/${unitId}`), async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    const res = await retagUnit(db, {
      showroom,
      unitId,
      toOrderId: str(formData, "to_order_id"),
      actor: user.id,
      reason: str(formData, "reason"),
      customerAgreed: bool(formData, "customer_agreed"),
      nextShipmentEta: str(formData, "next_shipment_eta") || null,
    });
    return `Re-tagged and invited. New book-by ${res.unit.bookBy?.toDateString()}.`;
  });
}

export async function deferUnitAction(unitId: string, returnTo: string, formData: FormData) {
  return run(safeReturn(returnTo, `/app/units/${unitId}`), async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    await detachUnit(db, { showroom, unitId, reason: "customer_deferred", actor: user.id, nextShipmentEta: str(formData, "next_shipment_eta") || null });
    return "Order deferred to the next shipment; unit is unassigned.";
  });
}

export async function attachUnitAction(unitId: string, returnTo: string, formData: FormData) {
  return run(safeReturn(returnTo, `/app/units/${unitId}`), async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    await attachUnit(db, { showroom, unitId, orderId: str(formData, "order_id"), actor: user.id });
    return "Unit attached and the new customer invited.";
  });
}

// ---- Book pickup (staff, incl. the Lightspeed Custom Button) -------------

/**
 * Create the order (if needed), receive the box and mint the customer link in one go, then land
 * on the slot picker. Used when a customer is at the counter or on the phone and has no Kickstand
 * order yet. The Bike Arrived message is skipped (silent invite) because the booking follows
 * immediately; the Booked confirmation still goes out.
 */
export async function staffPrepareUnitAction(formData: FormData) {
  const back = `/app/book?${str(formData, "return_query")}`;
  let unitId: string | null = null;
  let error: string | null = null;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    let orderId = str(formData, "order_id");
    if (!orderId) {
      // Double-submit or a re-press of the register button: the sale already exists as an open order.
      // Reuse it — jump to its bike when there is one, otherwise receive against it — instead of failing.
      const ref = str(formData, "order_ref").trim();
      const source = (str(formData, "source") || "lightspeed") as "lightspeed" | "shopify" | "manual";
      const [existing] = ref
        ? await db.select().from(orders).where(and(eq(orders.showroomId, showroom.id), eq(orders.source, source), eq(orders.orderRef, ref), inArray(orders.status, ["open", "deferred"]))).limit(1)
        : [];
      if (existing) {
        const [live] = await db.select({ id: units.id }).from(units).where(and(eq(units.orderId, existing.id), inArray(units.status, ["received", "invited", "booked", "building", "ready"]))).limit(1);
        if (live && !bool(formData, "force_new")) redirect(`/app/book?unit=${live.id}`);
        if (!live) orderId = existing.id;
        // force_new: a second bike on the same sale. One order per bike, so number it 44511-2, -3, …
        if (live) {
          for (let n = 2; n < 50; n++) {
            const candidate = `${ref}-${n}`;
            const [taken] = await db.select({ id: orders.id }).from(orders).where(and(eq(orders.showroomId, showroom.id), eq(orders.source, source), eq(orders.orderRef, candidate))).limit(1);
            if (!taken) { formData.set("order_ref", candidate); break; }
          }
        }
      }
    }
    if (!orderId) {
      const phoneRaw = str(formData, "customer_phone");
      if (phoneRaw && !normalizePhone(phoneRaw)) throw new Error("Phone number could not be normalised");
      if (!str(formData, "customer_email") && !phoneRaw) throw new Error("Email or phone is required");
      const order = await createOrder(
        db,
        showroom,
        {
          orderRef: str(formData, "order_ref"),
          source: (str(formData, "source") || "lightspeed") as "lightspeed" | "shopify" | "manual",
          customerName: str(formData, "customer_name"),
          customerEmail: str(formData, "customer_email") || null,
          customerPhone: phoneRaw || null,
          model: str(formData, "model"),
          size: str(formData, "size") || null,
          colour: str(formData, "colour") || null,
          orderDate: str(formData, "order_date") || new Date().toISOString().slice(0, 10),
          paymentStatus: str(formData, "payment_status") === "deposit" ? "deposit" : "paid",
          balanceCents: dollarsToCents(formData, "balance"),
          smsConsent: bool(formData, "sms_consent"),
        },
        user.id,
      );
      const lsCustomerId = str(formData, "ls_customer_id");
      if (lsCustomerId) await db.update(orders).set({ lsCustomerId }).where(eq(orders.id, order.id));
      orderId = order.id;
    }
    const unit = await receiveUnit(db, { showroom, orderId, boxTag: str(formData, "box_tag"), actor: user.id });
    await inviteUnit(db, { showroom, unitId: unit.id, actor: user.id, silent: true });
    unitId = unit.id;
  } catch (err) {
    error = errorMessage(err);
  }
  if (error || !unitId) redirect(withFlash(back, { error: error ?? "Could not prepare the unit" }));
  redirect(`/app/book?unit=${unitId}`);
}

/** Staff cancels on the customer's behalf. "customer" applies the late-change rule and texts the
 *  customer a cancellation; "staff" is silent and never counts as a no-show. */
type StaffCancelReason = "customer" | "shop" | "staff";
function cancelReason(v: string): StaffCancelReason {
  return v === "staff" || v === "shop" ? v : "customer";
}

export async function staffCancelBookingAction(unitId: string, returnTo: string, formData: FormData) {
  const reason = cancelReason(str(formData, "reason"));
  return run(safeReturn(returnTo, `/app/units/${unitId}`), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const res = await cancelBooking(db, { showroom, unitId, reason, actor: user.id });
    if (reason === "staff") return "Booking cancelled. No message was sent; the bike is back to invited.";
    if (reason === "shop") return "Booking cancelled. The customer has been told we had to cancel and sent a link to pick a new time.";
    return res.lateChange
      ? "Booking cancelled inside the cutoff — it counts as a missed pickup. The customer has been sent a rebook link."
      : "Booking cancelled. The customer has been sent a message with their rebook link.";
  });
}

/** Pull new bike special orders from Lightspeed now (the clock also does this hourly). */
export async function syncSpecialOrdersAction(returnTo: string) {
  return run(safeReturn(returnTo, "/app/bikes"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await syncSpecialOrders(db, { showroom, actor: user.id, explain: true });
    const tail = r.errors.length ? ` · ${r.errors.length} skipped (see logs)` : "";
    const parts = r.parts ? ` · parts & accessories: ${r.parts.created} new, ${r.parts.fulfilled} fulfilled in Lightspeed` : "";
    const rec = r.reconciled;
    const closed = [
      rec.fulfilled ? `${rec.fulfilled} sold in Lightspeed → fulfilled` : "",
      rec.cancelled ? `${rec.cancelled} deleted in Lightspeed → cancelled` : "",
      rec.reopened ? `${rec.reopened} back on order` : "",
    ].filter(Boolean);
    const closedText = closed.length ? ` · ${closed.join(", ")}` : "";
    const list = (xs: string[], max = 3) => `${xs.slice(0, max).join("; ")}${xs.length > max ? `; +${xs.length - max} more` : ""}`;
    // The usual answer to "why isn't this bike here?": the sale is still open at the register.
    const unfinished = r.unfinished?.length
      ? ` · ${r.unfinished.length} still in an unfinished Lightspeed sale, so not a special order yet (${list(r.unfinished)}) — complete the sale, then sync again`
      : "";
    const attention = r.attention.length ? ` · needs a look: ${list(r.attention)}` : "";
    return `Lightspeed sync: ${r.bikes} bike special order${r.bikes === 1 ? "" : "s"} open — ${r.created} new${r.adopted ? `, ${r.adopted} matched to existing orders` : ""}, ${r.updated} updated${parts}${closedText}${unfinished}${attention}${tail}.`;
  });
}

/** "On order" list → tick bikes → Send invites: receive under the sale reference and text the booking link. */
export async function inviteOrdersAction(returnTo: string, formData: FormData) {
  const ids = formData.getAll("order_ids").flatMap((v) => String(v).split(",")).map((v) => v.trim()).filter(Boolean);
  return run(safeReturn(returnTo, "/app/bikes"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    if (ids.length === 0) throw new Error("Tick at least one bike first.");
    const r = await inviteOrders(db, { showroom, orderIds: ids, actor: user.id });
    const tail = r.skipped.length ? ` · skipped ${r.skipped.length}: ${r.skipped.slice(0, 3).join("; ")}${r.skipped.length > 3 ? "; …" : ""}` : "";
    return `Invites sent: ${r.invited}${tail}`;
  });
}

// ---- Staff accounts ------------------------------------------------------------

export async function inviteStaffAction(formData: FormData) {
  return run("/app/settings/staff", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const role = str(formData, "role") || "staff";
    if (!isRole(role)) throw new Error("Pick a role.");
    if (!assignableRoles(user.role).includes(role)) throw new Error(`Only a ${roleLabel(role === "admin" ? "owner" : "admin").toLowerCase()} can add a ${roleLabel(role).toLowerCase()}.`);
    const [existing] = await db.select().from(staffUsers).where(eq(staffUsers.email, str(formData, "email").trim().toLowerCase()));
    if (existing && !canManage(user.role, existing.role)) throw new Error(`You can't change ${existing.name}'s account.`);
    const showroomId = str(formData, "showroom_id") || null;
    if (!hasRole(user.role, "admin") && showroomId !== showroom.id) throw new Error("Managers can only invite people to their own store.");
    const google = googleEnabled();
    const mailer = mailerKind() !== "console";
    const r = await inviteStaff({ email: str(formData, "email"), name: str(formData, "name"), role, showroomId }, { name: user.name, showroomName: showroom.name }, { mode: google ? (mailer ? "welcome" : "none") : "link" });
    if (google) return `${r.user.name} added — ${mailer ? "welcome email sent; " : ""}they can sign in with their Biktrix Google account now.`;
    const dev = process.env.NODE_ENV !== "production" && process.env.AUTH_DEV_SHOW_LINK === "true" ? ` Dev link: ${r.link}` : "";
    return `Invitation sent to ${r.user.email}.${mailerKind() !== "console" ? "" : " (No email service is set up yet — the link was written to the server log instead.)"}${dev}`;
  });
}

async function managedTarget(actorRole: string, id: string) {
  const [target] = await db.select().from(staffUsers).where(eq(staffUsers.id, id));
  if (!target) throw new Error("That account no longer exists.");
  if (!canManage(actorRole, target.role)) throw new Error(`Only someone above a ${roleLabel(target.role).toLowerCase()} can change that account.`);
  return target;
}

export async function setStaffActiveAction(id: string, active: boolean) {
  return run("/app/settings/staff", async () => {
    const user = await requireActor("admin");
    if (user.id === id && !active) throw new Error("You can't deactivate your own account.");
    await managedTarget(user.role, id);
    await setStaffActive(id, active);
    return active ? "Account re-activated." : "Account deactivated and signed out everywhere.";
  });
}

export async function deleteStaffAction(id: string) {
  return run("/app/settings/staff", async () => {
    const user = await requireActor("admin");
    if (user.id === id) throw new Error("You can't delete your own account.");
    await managedTarget(user.role, id);
    await deleteStaff(id);
    return "Account deleted.";
  });
}

/** Super admin: see Kickstand as this person does (look only, see lib/view-as.ts). Starts at their home store. */
export async function viewAsAction(id: string) {
  let error: string | undefined;
  try {
    const user = await requireActor("owner", { anyStore: true });
    const [target] = await db.select().from(staffUsers).where(eq(staffUsers.id, id));
    if (!target || !mayViewAs(user, target)) throw new Error("You can't view as that account.");
    const jar = await cookies();
    jar.set(VIEW_AS_COOKIE, target.id, { path: "/", httpOnly: false, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: VIEW_AS_SECONDS });
    jar.delete({ name: SHOWROOM_COOKIE, path: "/app" });
    logger.info({ by: user.id, as: target.id }, "view as started");
  } catch (err) {
    error = errorMessage(err);
  }
  redirect(error ? withFlash("/app/settings/staff", { error }) : "/app");
}

export async function stopViewingAsAction() {
  const session = await getSession();
  if (!session) redirect("/login");
  const jar = await cookies();
  jar.delete(VIEW_AS_COOKIE);
  jar.delete({ name: SHOWROOM_COOKIE, path: "/app" });
  redirect(hasRole(session.real.role, "manager") ? "/app/settings/staff" : "/app");
}

/** A staff photo for booking pages: your own, or (manager and up) anyone you can see in Settings › Staff. */
async function photoTarget(id: string) {
  const user = await requireActor("staff", { anyStore: true });
  if (user.id !== id && !hasRole(user.role, "manager")) throw new Error("Only managers can change someone else's photo.");
  const [target] = await db.select({ id: staffUsers.id, name: staffUsers.name }).from(staffUsers).where(eq(staffUsers.id, id));
  if (!target) throw new Error("That person isn't on the staff list.");
  return { user, target };
}

export async function setStaffPhotoAction(id: string, formData: FormData) {
  return run("/app/settings/staff", async () => {
    const { target } = await photoTarget(id);
    await setStaffPhoto(db, id, photoFromDataUrl(str(formData, "photo")));
    return `Photo saved for ${target.name}. It shows on booking pages that list them.`;
  });
}

export async function removeStaffPhotoAction(id: string) {
  return run("/app/settings/staff", async () => {
    const { target } = await photoTarget(id);
    await removeStaffPhoto(db, id);
    return `Photo removed for ${target.name}.`;
  });
}

export async function updateStaffAction(id: string, formData: FormData) {
  return run("/app/settings/staff", async () => {
    const user = await requireActor("admin");
    const role = str(formData, "role");
    if (!isRole(role)) throw new Error("Pick a role.");
    if (user.id === id) throw new Error("You can't change your own role or store — ask someone above you.");
    await managedTarget(user.role, id);
    if (!assignableRoles(user.role).includes(role)) throw new Error(`You can't make someone a ${roleLabel(role).toLowerCase()}.`);
    const showroomId = str(formData, "showroom_id") || null;
    const extra = formData.getAll("extra_showroom_ids").map(String).filter((v) => v && v !== showroomId);
    await updateStaff(id, { role, showroomId, extraShowroomIds: showroomId ? [...new Set(extra)] : [], name: str(formData, "name") || undefined });
    return "Account updated.";
  });
}

// ---- Stores (showrooms) ---------------------------------------------------------

export async function createShowroomAction(formData: FormData) {
  return run("/app/settings/stores", async () => {
    await requireActor("admin");
    const kind = str(formData, "kind") || "showroom";
    if (!isProfileKind(kind)) throw new Error("Pick a store or the online team.");
    const s = await createShowroom(db, {
      slug: str(formData, "slug"),
      name: str(formData, "name"),
      kind,
      timezone: str(formData, "timezone") || "America/Vancouver",
      addressLine: str(formData, "address_line"),
      phone: str(formData, "phone") || null,
      copyCapacityFrom: str(formData, "copy_from") || null,
    });
    if (kind === "online") return `${s.name} created. Switch to it and add its video and phone call types in Settings › Booking types.`;
    return `${s.name} created. Link it to its Lightspeed shop below, then check Settings › Capacity for its hours.`;
  });
}

export async function updateShowroomAction(id: string, formData: FormData) {
  return run("/app/settings/stores", async () => {
    await requireActor("admin");
    await updateShowroomDetails(db, id, { name: str(formData, "name"), timezone: str(formData, "timezone"), addressLine: str(formData, "address_line"), phone: str(formData, "phone") || null, googleCalendarId: str(formData, "google_calendar_id") });
    return "Store details saved.";
  });
}

export async function setLightspeedLinkAction(id: string, formData: FormData) {
  return run("/app/settings/stores", async () => {
    await requireActor("admin");
    const n = (k: string) => { const v = str(formData, k); return v ? Number(v) : null; };
    await setLightspeedLink(db, id, {
      enabled: bool(formData, "enabled"),
      shop_id: n("shop_id"),
      employee_id: n("employee_id"),
      open_status_id: n("open_status_id") ?? 1,
      booked_status_id: n("booked_status_id"),
      completed_status_id: n("completed_status_id"),
    });
    return "Lightspeed link saved.";
  });
}

export async function importStoresFromLightspeedAction(formData: FormData) {
  return run("/app/settings/stores", async () => {
    await requireActor("admin");
    const shops = await new LightspeedClient(db).listShopsDetailed();
    const r = await importShowroomsFromLightspeed(db, shops, str(formData, "copy_from") || null);
    if (!r.created.length) return `Nothing to import — every Lightspeed shop already has a store (${r.skipped.length} checked).`;
    return `Created ${r.created.join(", ")}. Each starts with the Lightspeed link off: pick its statuses below and switch it on when the store is ready.`;
  });
}

export async function refreshLightspeedStatusesAction() {
  return run("/app/settings/stores", async () => {
    await requireActor("admin");
    const client = new LightspeedClient(db);
    const statuses = await client.listWorkorderStatuses();
    const now = new Date();
    for (const st of statuses) {
      await db
        .insert(lsWorkorderStatuses)
        .values({ id: Number(st.workorderStatusID), name: st.name, systemValue: null, sortOrder: Number(st.sortOrder) || 0, htmlColor: null, archived: false, syncedAt: now })
        .onConflictDoUpdate({ target: lsWorkorderStatuses.id, set: { name: st.name, sortOrder: Number(st.sortOrder) || 0, archived: false, syncedAt: now } });
    }
    return `${statuses.length} work-order statuses refreshed from Lightspeed.`;
  });
}

// ---- Own account ----------------------------------------------------------------

export async function setPasswordAction(formData: FormData) {
  return run("/app/account", async () => {
    const user = await requireActor("staff", { anyStore: true });
    const pw = str(formData, "password");
    if (pw !== str(formData, "password2")) throw new Error("The two passwords don't match.");
    await setPassword(user, pw);
    // Other devices are signed out; this one keeps its session.
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (token) await db.delete(staffSessions).where(and(eq(staffSessions.staffUserId, user.id), ne(staffSessions.tokenHash, hashToken(token))));
    return "Password saved. You can sign in with it from now on.";
  });
}

export async function clearOwnPasswordAction() {
  return run("/app/account", async () => {
    const user = await requireActor("staff", { anyStore: true });
    await clearPassword(user.id);
    return "Password removed. Sign in with Google or an emailed link.";
  });
}

/** Admin reset: drops someone's password so they sign in with Google/link and set a fresh one. */
export async function clearStaffPasswordAction(id: string) {
  return run("/app/settings/staff", async () => {
    const user = await requireActor("admin");
    const target = await managedTarget(user.role, id);
    await clearPassword(id);
    return `${target.name}'s password was removed. They can sign in with Google or a link and set a new one.`;
  });
}

// ---- Work orders (Lightspeed mirror + custom views) ----------------------------

export async function syncWorkordersAction(returnTo: string) {
  return run(safeReturn(returnTo, "/app/workorders"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await syncWorkorders(db, { showroom, actor: user.id });
    return `Lightspeed sync: ${r.open} open work orders — ${r.added} new, ${r.updated} changed, ${r.closed} closed since last time.`;
  });
}

export async function saveViewAction(formData: FormData) {
  return run("/app/settings/views", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const id = str(formData, "id") || undefined;
    const statusIds = formData.getAll("status_ids").map((v) => Number(v));
    const v = await saveView(db, { showroom, id, name: str(formData, "name"), statusIds, actor: user.id });
    return `${id ? "Updated" : "Created"} view “${v.name}” (${v.statusIds.length} status${v.statusIds.length === 1 ? "" : "es"}).`;
  });
}

/** "Tune-up + Brake bleed + labour 30 min" from the New ticket lines. */
function ticketServices(formData: FormData): string {
  const services = formData.getAll("service").filter((v): v is string => typeof v === "string" && !!v);
  const labour = formData.getAll("labour").filter((v): v is string => typeof v === "string" && !!v).map((m) => `labour ${m} min`);
  // Repeats are quantities: "Tune-up ×2 + labour 15 min".
  const counts = new Map<string, number>();
  for (const s of [...services, ...labour]) counts.set(s, (counts.get(s) ?? 0) + 1);
  return [...counts.entries()].map(([s, n]) => (n > 1 ? `${s} ×${n}` : s)).join(" + ");
}

/** Lightspeed lines from New ticket: "itemId|qty|price|minutes|name" (price and minutes may be blank). */
function ticketParts(formData: FormData): { itemId: string; name: string; qty: number; price: number | null; minutes: number | null }[] {
  return formData.getAll("part").flatMap((v) => {
    if (typeof v !== "string") return [];
    const [itemId, qty, price, minutes, ...name] = v.split("|");
    const n = Math.max(1, Math.min(99, Number(qty) || 1));
    const num = (x: string | undefined) => (x !== undefined && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : null);
    return itemId ? [{ itemId, qty: n, price: num(price), minutes: num(minutes), name: name.join("|") || `Item ${itemId}` }] : [];
  });
}

/** New ticket from the POS screen: creates the Lightspeed work order and opens it. Errors return to the form with what was typed. */
export async function createTicketAction(formData: FormData) {
  const user = await requireActor("staff");
  const showroom = await currentShowroom(user);
  const keep = new URLSearchParams();
  for (const k of ["c", "nn", "np", "ne", "bike", "serial", "sid", "said", "ready", "mech", "dropoff", "type"]) {
    const val = str(formData, k);
    if (val) keep.set(k, val);
  }
  for (const k of ["service", "labour", "part"]) for (const v of formData.getAll(k)) if (typeof v === "string" && v) keep.append(k, v);
  let target: string;
  try {
    const c = str(formData, "c");
    const [lsId, cName, cPhone, cEmail] = c && c !== "new" ? c.split("|") : ["", "", "", ""];
    const customer = lsId
      ? { lsCustomerId: lsId, name: cName }
      : c && c !== "new"
        ? { name: cName, phone: cPhone, email: cEmail }
        : { name: str(formData, "nn"), phone: str(formData, "np"), email: str(formData, "ne") };
    // A later drop-off books the store's service type instead of checking the bike in now.
    const dropoff = str(formData, "dropoff");
    if (dropoff && dropoff !== "now") {
      const startsAt = new Date(dropoff);
      if (Number.isNaN(startsAt.getTime())) throw new Error("Pick the drop-off time again.");
      const ticketTypes = (await listBookingTypes(db, showroom.id)).filter(isTicketType);
      const type = ticketTypes.find((t) => t.id === str(formData, "type")) ?? ticketTypes[0];
      if (!type) throw new Error("This store has no service booking type to book drop-offs with (Settings › Booking types).");
      const who = lsId ? { lsCustomerId: lsId, name: cName, phone: cPhone, email: cEmail } : { lsCustomerId: null, ...(customer as { name: string; phone: string; email: string }) };
      const r = await scheduleTicket(db, {
        showroom, type, startsAt, smsConsent: bool(formData, "sms_consent"), actor: user.id, customer: who,
        bike: str(formData, "bike"), serial: str(formData, "serial"), serializedId: str(formData, "sid") || null,
        service: ticketServices(formData), said: str(formData, "said"), employeeId: str(formData, "mech") || null,
        parts: ticketParts(formData), photos: ticketPhotoData(formData.getAll("photo").filter((v): v is string => typeof v === "string")),
        intake: intakeFromForm((k) => str(formData, k)),
      });
      const lines = !r.workorderId ? " The Lightspeed work order isn't there yet, so its lines weren't added; open the booking to retry." : r.partsFailed.length ? ` ${r.partsFailed.length} line${r.partsFailed.length > 1 ? "s" : ""} couldn't be added (${r.partsFailed.join(", ")})${r.partsError ? `: Lightspeed said ${r.partsError}` : ""}.` : r.partsAdded ? ` ${r.partsAdded} line${r.partsAdded > 1 ? "s" : ""} on work order #${r.workorderId}.` : "";
      target = withFlash(`/app/bookings/${r.bookingId}`, { ok: `Drop-off booked. The customer gets a confirmation.${lines}` });
    } else {
    const readyRaw = str(formData, "ready");
    const [d, t] = readyRaw.split("T");
    const readyBy = d && t ? localToUtc(d, t.slice(0, 5), showroom.timezone) : new Date(Date.now() + showroom.settings.repair_minutes * 60_000);
    const r = await createTicket(db, {
      showroom,
      ticket: { customer, bike: str(formData, "bike"), serial: str(formData, "serial"), service: ticketServices(formData), said: str(formData, "said"), readyBy, employeeId: str(formData, "mech") || null, serializedId: str(formData, "sid") || null, parts: ticketParts(formData), photos: ticketPhotoData(formData.getAll("photo").filter((v): v is string => typeof v === "string")), intake: intakeFromForm((k) => str(formData, k)) },
      actor: user.id,
    });
    const id = r.workorderId;
    // Walk-in: the customer's tracker link, when they agreed to texts (the box is ticked; they're at the counter).
    let tracked = "";
    if (formData.get("sms_consent") === "on") {
      try {
        const t = await sendTracker(db, { showroom, jobId: `w:${id}`, actor: user.id, smsConsent: true });
        tracked = t.told === "sent" ? " Tracker link sent." : "";
      } catch {
        /* the ticket is made; the link can be sent from the job page */
      }
    }
    const parts = r.partsFailed.length ? ` ${r.partsFailed.length} part${r.partsFailed.length > 1 ? "s" : ""} couldn't be added in Lightspeed (${r.partsFailed.join(", ")})${r.partsError ? `: ${r.partsError}` : ""}; they're in the note.` : r.partsAdded ? ` ${r.partsAdded} part line${r.partsAdded > 1 ? "s" : ""} added.` : "";
    target = withFlash(`${jobPath(`w:${id}`)}`, { ok: `Ticket created: Lightspeed work order #${id}.${parts}${tracked}` });
    }
  } catch (err) {
    keep.set("error", errorMessage(err));
    target = `/app/workshop/new?${keep.toString()}`;
  }
  redirect(target);
}

/** Workshop board: move a repair to a column; its Lightspeed work order moves with it. */
export async function moveJobAction(jobId: string, column: BoardColumn, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await moveJob(db, { showroom, jobId, column, actor: user.id });
    return `Moved. Lightspeed work order #${r.workorderId} is now ${r.status}.`;
  });
}

/**
 * Job tracker (job page): Start inspection moves the work order to In progress (the tracker follows the move);
 * Inspection done starts Repair. No flash: the page itself shows the new step.
 */
export async function jobStepAction(jobId: string, step: "inspection" | "repair", back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    if (step === "inspection") {
      await moveJob(db, { showroom, jobId, column: "doing", actor: user.id });
      return;
    }
    const job = await resolveJob(db, showroom, jobId);
    await logJob(db, { showroomId: showroom.id, workorderId: job.workorderId, actor: user.id, entry: { kind: "step", step } });
  });
}

/**
 * Job tracker: undo a step pressed by mistake. Repair → Inspection only changes the log; Inspection → Check in
 * puts the work order back in To do's status; Pickup → Repair puts it back in In progress (moveJob logs that).
 */
export async function jobStepBackAction(jobId: string, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const job = await resolveJob(db, showroom, jobId);
    const step = deriveTrack(job.workorderId ? await loadJobLog(db, job.workorderId) : [], new Date()).step;
    if (step === "pickup") {
      await moveJob(db, { showroom, jobId, column: "doing", actor: user.id });
    } else if (step === "repair") {
      await logJob(db, { showroomId: showroom.id, workorderId: job.workorderId, actor: user.id, entry: { kind: "step", step: "inspection" } });
    } else if (step === "inspection") {
      await moveJob(db, { showroom, jobId, column: "todo", actor: user.id });
      await logJob(db, { showroomId: showroom.id, workorderId: job.workorderId, actor: user.id, entry: { kind: "step", step: "checked_in" } });
    } else {
      throw new Error("There's no step to go back to.");
    }
  });
}

/** Job tracker: tick a task done (or untick it). Its time is the running time since the last tick. */
export async function jobTaskAction(jobId: string, taskKey: string, taskLabel: string, done: boolean, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const job = await resolveJob(db, showroom, jobId);
    // Inspection checks are ticked in Inspection, the work order's lines in Repair.
    // (A job with nothing logged yet follows its board column on the page, so it isn't blocked here.)
    const step = deriveTrack(job.workorderId ? await loadJobLog(db, job.workorderId) : [], new Date()).step;
    if (step && (isInspectionTask(taskKey) ? step !== "inspection" : step !== "repair")) throw new Error(isInspectionTask(taskKey) ? "The inspection is finished; this check can't change now." : "Start the repair first.");
    await logJob(db, { showroomId: showroom.id, workorderId: job.workorderId, actor: user.id, entry: { kind: done ? "task_done" : "task_undone", taskKey, taskLabel } });
  });
}

/** Job tracker: answer an inspection check OK / Worn / Replace (null clears it). Only during Inspection. */
export async function jobCheckAction(jobId: string, key: string, label: string, result: CheckResult | null, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    if (!isInspectionTask(key) || (result !== null && !isCheckResult(result))) throw new Error("That check couldn't be saved.");
    const job = await resolveJob(db, showroom, jobId);
    const step = deriveTrack(job.workorderId ? await loadJobLog(db, job.workorderId) : [], new Date()).step;
    if (step !== "inspection") throw new Error("Checks are answered during the inspection.");
    await logJob(db, { showroomId: showroom.id, workorderId: job.workorderId, actor: user.id, entry: result ? { kind: "task_done", taskKey: key, taskLabel: label, reason: result } : { kind: "task_undone", taskKey: key, taskLabel: label } });
  });
}

/** Job page: the bike's condition at check-in (odometer, chain, bearings, key, brakes, pads). */
export async function saveIntakeAction(jobId: string, back: string, formData: FormData) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const job = await resolveJob(db, showroom, jobId);
    await saveIntake(db, { showroomId: showroom.id, workorderId: job.workorderId, intake: intakeFromForm((k) => str(formData, k)), actor: user.id });
    return "Condition saved.";
  });
}

/** Job page: a note on one work order line (empty clears it). Kept in Kickstand. */
export async function lineNoteAction(jobId: string, lineId: string, back: string, formData: FormData) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const job = await resolveJob(db, showroom, jobId);
    await saveLineNote(db, { showroomId: showroom.id, workorderId: job.workorderId, lineId, text: str(formData, "note"), actor: user.id });
  });
}

/** Lines change before the repair starts (Check in and Inspection); after that, in Lightspeed. */
async function lineEditJob(jobId: string) {
  const user = await requireActor("staff");
  const showroom = await currentShowroom(user);
  const job = await resolveJob(db, showroom, jobId);
  const step = deriveTrack(await loadJobLog(db, job.workorderId), new Date()).step;
  if (step === "repair" || step === "pickup") throw new Error("Lines are changed during the inspection. Go back to Inspection, or change it in Lightspeed.");
  return { user, showroom, job };
}

/** Inspection: take a line off the Lightspeed work order. */
export async function removeLineAction(jobId: string, lineId: string, label: string, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const { user, showroom, job } = await lineEditJob(jobId);
    await removeLine(db, new LightspeedClient(db), { showroomId: showroom.id, workorderId: job.workorderId, lineId, label, actor: user.id });
    return `${label} taken off work order #${job.workorderId}.`;
  });
}

/** Inspection: change a line's price (each, before tax) on the Lightspeed work order. */
export async function linePriceAction(jobId: string, lineId: string, label: string, was: number | null, back: string, formData: FormData) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const { user, showroom, job } = await lineEditJob(jobId);
    const price = Number(str(formData, "price").replace(/[$,\s]/g, ""));
    if (was !== null && Math.abs(price - was) < 0.005) return;
    await setLinePrice(db, new LightspeedClient(db), { showroomId: showroom.id, workorderId: job.workorderId, lineId, label, price, was, actor: user.id });
    return `${label} is now $${price.toFixed(2)}.`;
  });
}

/** Job tracker: restart the clock after it was paused (another bike was started). */
export async function jobResumeAction(jobId: string, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const job = await resolveJob(db, showroom, jobId);
    await logJob(db, { showroomId: showroom.id, workorderId: job.workorderId, actor: user.id, entry: { kind: "resume" } });
  });
}

/**
 * Job page Ready: tasks still open are skipped with the reason picked for each (form fields "skip" = "key|label",
 * "reason:<key>"); the job is marked ready as on the board (Lightspeed status, optional Klaviyo text) first.
 */
export async function jobReadyAction(jobId: string, back: string, formData: FormData) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const job = await resolveJob(db, showroom, jobId);
    // Lightspeed first: if the move fails, nothing is recorded as skipped.
    const r = await markJobReady(db, { showroom, jobId, notify: formData.get("notify") === "on", actor: user.id });
    for (const v of formData.getAll("skip")) {
      const [taskKey, ...rest] = String(v).split("|");
      if (!taskKey) continue;
      const reason = String(formData.get(`reason:${taskKey}`) ?? "").trim() || "Not needed";
      await logJob(db, { showroomId: showroom.id, workorderId: job.workorderId, actor: user.id, entry: { kind: "task_skipped", taskKey, taskLabel: rest.join("|") || taskKey, reason } });
    }
    const told = r.told === "sent" ? " The customer has been told." : r.told === "failed" ? " The message to the customer didn't go out; call them." : r.told === "no_contact" ? " There's no phone or email to tell the customer." : "";
    const closed = await closeUnanswered(db, { workorderId: job.workorderId, by: user.id });
    return `Ready. Lightspeed says ${r.status}.${told}${closed ? ` ${closed} finding${closed === 1 ? "" : "s"} handed over without an answer.` : ""}`;
  });
}

/** Workshop Day view: a block dropped on a mechanic's lane gives them the job (Lightspeed employee on the work order). */
export async function assignMechanicAction(jobId: string, employeeId: string, back: string) {
  return run(safeReturn(back, "/app/workshop?view=day"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    await assignMechanic(db, { showroom, jobId, employeeId: employeeId || null, actor: user.id });
    const [emp] = employeeId ? await db.select({ name: lsEmployees.name }).from(lsEmployees).where(eq(lsEmployees.id, employeeId)) : [];
    return employeeId ? `Given to ${emp?.name ?? "the mechanic"}.` : "Unassigned.";
  });
}

/** Job page: cancel a walk-in ticket (archives its Lightspeed work order); back to the Workshop. */
export async function cancelTicketAction(jobId: string) {
  return run("/app/workshop", async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await cancelTicket(db, { showroom, jobId, actor: user.id });
    return `Ticket cancelled. Work order #${r.workorderId} is archived in Lightspeed.`;
  });
}

/** Workshop board: Ready, from the confirm panel. "notify" ticked tells the customer through Klaviyo. */
export async function readyJobAction(jobId: string, back: string, formData: FormData) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await markJobReady(db, { showroom, jobId, notify: formData.get("notify") === "on", actor: user.id });
    const told = r.told === "sent" ? " The customer has been told." : r.told === "failed" ? " The message to the customer didn't go out; call them." : r.told === "no_contact" ? " There's no phone or email to tell the customer." : "";
    const closed = await closeUnanswered(db, { workorderId: (await resolveJob(db, showroom, jobId)).workorderId, by: user.id });
    return `Ready. Lightspeed says ${r.status}.${told}${closed ? ` ${closed} finding${closed === 1 ? "" : "s"} handed over without an answer.` : ""}`;
  });
}

/** Settings › Services: the Lightspeed items shown as New ticket tiles. `reset` goes back to Kickstand's suggestions. */
/**
 * Settings › Services: each service's inspection checklist ("cl:<itemID>", one check per line; empty = none) and the
 * list for jobs without one ("cl:default"; empty = Kickstand's starter list).
 */
export async function saveChecklistsAction(formData: FormData) {
  return run("/app/settings/services", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const lists: Record<string, string[]> = {};
    for (const [k, v] of formData.entries()) {
      const m = /^cl:(\d+)$/.exec(k);
      if (!m || typeof v !== "string") continue;
      const checks = parseChecklist(v);
      if (checks.length) lists[m[1]] = checks;
    }
    const fallback = parseChecklist(str(formData, "cl:default"));
    await patchShowroomSettings(db, showroom.id, { inspection_checklists: lists, inspection_default: fallback.length ? fallback : null });
    const n = Object.keys(lists).length;
    return `Saved: ${n} service${n === 1 ? "" : "s"} with their own checklist.`;
  });
}

export async function saveServiceTilesAction(reset: boolean, formData: FormData) {
  return run("/app/settings/services", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    if (reset) {
      await patchShowroomSettings(db, showroom.id, { workshop_service_items: null });
      return "Back to Kickstand's suggestions.";
    }
    const ids = [...new Set(formData.getAll("item").filter((v): v is string => typeof v === "string" && /^\d+$/.test(v)))];
    await patchShowroomSettings(db, showroom.id, { workshop_service_items: ids });
    return `Saved: ${ids.length} service${ids.length === 1 ? "" : "s"} on New ticket.`;
  });
}

/** Settings › Views: which Lightspeed status goes in which Workshop column. `reset` goes back to the suggestions. */
export async function saveWorkshopColumnsAction(reset: boolean, formData: FormData) {
  return run("/app/settings/views", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    if (reset) {
      await patchShowroomSettings(db, showroom.id, { workshop_columns: null });
      return "Workshop columns back to the suggestions.";
    }
    const cols: Record<BoardColumn, number[]> = { todo: [], doing: [], parts: [], ready: [] };
    for (const [key, value] of formData.entries()) {
      const m = /^col_(\d+)$/.exec(key);
      if (m && typeof value === "string" && value in cols) cols[value as BoardColumn].push(Number(m[1]));
    }
    await patchShowroomSettings(db, showroom.id, { workshop_columns: cols });
    return "Workshop columns saved.";
  });
}

export async function deleteViewAction(id: string) {
  return run("/app/settings/views", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    await deleteView(db, showroom, id);
    return "View deleted.";
  });
}

/** Parts & accessories handed over — no checklist. */
export async function collectPartsAction(unitId: string, returnTo: string) {
  return run(safeReturn(returnTo, "/app/parts"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    await collectParts(db, { showroom, unitId, actor: user.id });
    return "Marked as collected.";
  });
}

/** Undo a receive/invite: the bike goes back to the On order list (unbooked bikes only). */
export async function unreceiveUnitAction(unitId: string) {
  return run("/app/bikes", async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await unreceiveUnit(db, { showroom, unitId, actor: user.id });
    return `Sale ${r.orderRef} is back under On order. The customer's link no longer works; nothing was sent.`;
  });
}

/** Manager-only hard delete of a bike created by mistake (see deleteUnit). */
export async function deleteUnitAction(unitId: string, formData: FormData) {
  const reason = str(formData, "reason").trim();
  return run("/app/bikes", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    if (!reason) throw new Error("Give a reason for the delete.");
    const res = await deleteUnit(db, { showroom, unitId, actor: user.id, reason });
    return `Deleted box ${res.boxTag}${res.orderDeleted ? " and its order" : ""}. Nothing was sent to the customer; close any Lightspeed work order by hand.`;
  });
}

/**
 * Bulk actions from the Bikes page: the selected unit ids arrive as repeated `unit_ids` fields
 * (checkboxes bound to the form with the `form` attribute) and `op` says what to do. Each bike is
 * processed on its own so one failure (no contact details, not booked, …) never blocks the rest;
 * the flash reports how many went through and why the others were skipped.
 */
export async function bulkBikesAction(returnTo: string, formData: FormData) {
  const ids = formData.getAll("unit_ids").map(String).filter(Boolean);
  const op = str(formData, "op");
  const reason = cancelReason(str(formData, "reason"));
  return run(safeReturn(returnTo, "/app/bikes"), async () => {
    const user = await requireActor(op === "delete" ? "manager" : "staff");
    const showroom = await currentShowroom();
    if (ids.length === 0) throw new Error("Tick at least one bike first.");
    const deleteReason = str(formData, "delete_reason").trim() || "bulk delete from Bikes";
    let done = 0;
    const skipped: string[] = [];
    if (op === "invite") {
      // Grouped by customer: one text per person, siblings ride along (see inviteUnits).
      const r = await inviteUnits(db, { showroom, unitIds: ids, actor: user.id });
      const tail = r.skipped.length ? ` · skipped ${r.skipped.length}: ${r.skipped.slice(0, 3).join("; ")}${r.skipped.length > 3 ? "; …" : ""}` : "";
      return `Invites sent: ${r.invited}${r.joined ? ` · ${r.joined} joined an existing pickup` : ""}${tail}`;
    }
    for (const unitId of ids) {
      try {
        if (op === "delete") await deleteUnit(db, { showroom, unitId, actor: user.id, reason: deleteReason });
        else if (op === "build") await startBuild(db, { showroom, unitId, actor: user.id });
        else if (op === "ready") await markReady(db, { showroom, unitId, actor: user.id });
        else if (op === "cancel") await cancelBooking(db, { showroom, unitId, reason, actor: user.id });
        else throw new Error(`Unknown bulk action "${op}"`);
        done++;
      } catch (err) {
        const [u] = await db.select({ boxTag: units.boxTag }).from(units).where(eq(units.id, unitId));
        skipped.push(`${u?.boxTag ?? unitId}: ${err instanceof BookingError ? BOOKING_ERROR_TEXT[err.code] : errorMessage(err)}`);
      }
    }
    const verb = { invite: "Invites sent", build: "Marked building", ready: "Marked ready", cancel: "Bookings cancelled", delete: "Deleted" }[op] ?? "Done";
    const tail = skipped.length ? ` · skipped ${skipped.length}: ${skipped.slice(0, 3).join("; ")}${skipped.length > 3 ? "; …" : ""}` : "";
    if (op === "cancel" && done > 0) {
      return `${verb}: ${done}${reason === "staff" ? " (no messages sent)" : reason === "shop" ? " (customers told we had to cancel, with a rebook link)" : " (customers sent a rebook link)"}${tail}`;
    }
    return `${verb}: ${done}${tail}`;
  });
}

/** Bike page → Book for customer on a box that hasn't been invited: the link is minted silently (no
 *  Bike Arrived text), then the slot picker — the same path the Lightspeed button takes. */
export async function staffBookReceivedAction(unitId: string) {
  let error: string | null = null;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    await inviteUnit(db, { showroom, unitId, actor: user.id, silent: true });
  } catch (err) {
    error = errorMessage(err);
  }
  if (error) redirect(withFlash(`/app/units/${unitId}`, { error }));
  redirect(`/app/book?unit=${unitId}`);
}

/** Slot picker → "Add to that pickup": the bike joins the visit the customer already has booked. */
export async function joinVisitAction(unitId: string, formData: FormData) {
  const appointmentId = str(formData, "appointment_id");
  const notify = bool(formData, "notify");
  const back = `/app/book?unit=${unitId}`;
  let ok: string | null = null;
  let error: string | null = null;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const [unit] = await db.select().from(units).where(and(eq(units.id, unitId), eq(units.showroomId, showroom.id)));
    const [order] = unit?.orderId ? await db.select().from(orders).where(eq(orders.id, unit.orderId)) : [];
    if (!unit || !order) throw new Error("Unit not found");
    // Only the visit the page offered: the customer's own next pickup, re-read now in case it moved.
    const visit = await futureVisitFor(db, showroom, order, new Date(), { excludeUnitId: unitId });
    if (!visit || visit.id !== appointmentId) throw new Error("That pickup has changed since the page loaded — check the booking and try again.");
    const r = await joinVisit(db, { showroom, unitId, visit, actor: user.id, notify });
    ok = `Added to the pickup on ${formatDateTime(r.appointment.startsAt, showroom.timezone)}. ${notify ? "The customer has been texted." : "No message was sent."}`;
  } catch (err) {
    error = err instanceof BookingError ? BOOKING_ERROR_TEXT[err.code] : errorMessage(err);
  }
  if (error || !ok) redirect(withFlash(back, { error: error ?? "Could not add the bike" }));
  redirect(withFlash(`/app/units/${unitId}`, { ok }));
}

/**
 * Combine pickups: move one bike (and everything booked with it) into another pickup.
 * The page decides the direction — whose time is kept — and the bikes may belong to different customers.
 */
export async function combinePickupsAction(pageUnitId: string, formData: FormData) {
  const back = `/app/units/${pageUnitId}/combine`;
  let ok: string | null = null;
  let error: string | null = null;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    // Each button carries "<bike to move>:<pickup to move it into>".
    const [moveUnitId, intoId] = str(formData, "choice").split(":");
    if (!moveUnitId || !intoId) throw new Error("Pick which pickup to keep.");
    const [into] = await db.select().from(appointments).where(and(eq(appointments.id, intoId), eq(appointments.showroomId, showroom.id), eq(appointments.status, "booked")));
    if (!into) throw new Error("That pickup has changed since the page loaded — check the bookings and try again.");
    const notify = bool(formData, "notify");
    const r = await mergeIntoVisit(db, { showroom, unitId: moveUnitId, into, actor: user.id, notify });
    ok = `Combined — ${r.moved.length} bike${r.moved.length === 1 ? "" : "s"} moved to ${formatDateTime(r.startsAt, showroom.timezone)}. ${notify ? "Customers whose time changed have been texted." : "No message was sent."}`;
  } catch (err) {
    error = err instanceof BookingError ? BOOKING_ERROR_TEXT[err.code] : errorMessage(err);
  }
  if (error || !ok) redirect(withFlash(back, { error: error ?? "Could not combine the pickups" }));
  redirect(withFlash(`/app/units/${pageUnitId}`, { ok }));
}

/** Split one bike out of a shared pickup into its own booking at the chosen time. */
export async function splitPickupAction(unitId: string, formData: FormData) {
  const startsAt = new Date(str(formData, "starts_at"));
  const back = `/app/book?unit=${unitId}&split=1`;
  if (Number.isNaN(startsAt.getTime())) redirect(withFlash(back, { error: "Pick a time first." }));
  let error: string | null = null;
  const notify = bool(formData, "notify");
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    await splitFromVisit(db, { showroom, unitId, startsAt, actor: user.id, notify });
  } catch (err) {
    error = err instanceof BookingError ? BOOKING_ERROR_TEXT[err.code] : errorMessage(err);
  }
  if (error) redirect(withFlash(back, { error }));
  redirect(withFlash(`/app/units/${unitId}`, { ok: `Split into its own pickup. ${notify ? "The customer was texted if the time changed." : "No message was sent."}` }));
}

/** On order → tick bikes → "Pick up together": link the orders so they're invited and booked as one visit. */
export async function pickupTogetherAction(returnTo: string, formData: FormData) {
  return run(safeReturn(returnTo, "/app/bikes#on-order"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const r = await linkOrdersForPickup(db, { showroom, orderIds: formData.getAll("order_ids").map(String), actor: user.id });
    return `Linked ${r.linked} bikes for ${r.names.join(" & ")} — they'll be invited and booked as one pickup.`;
  });
}

export async function unlinkPickupAction(orderId: string, returnTo: string) {
  return run(safeReturn(returnTo, "/app/bikes#on-order"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    await unlinkOrderPickup(db, { showroom, orderId, actor: user.id });
    return "Unlinked — this bike gets its own pickup.";
  });
}

/** Staff moves an existing booking to a new slot (customer-requested; the late-change rule applies). */
export async function staffRescheduleAction(unitId: string, formData: FormData) {
  const startsAt = new Date(str(formData, "starts_at"));
  const back = `/app/book?unit=${unitId}&reschedule=1`;
  if (Number.isNaN(startsAt.getTime())) redirect(withFlash(back, { error: "Pick a time first." }));
  let error: string | null = null;
  let late = false;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const res = await rescheduleBooking(db, { showroom, unitId, startsAt, actor: user.id, smsConsent: bool(formData, "sms_consent") });
    late = res.lateChange;
  } catch (err) {
    error = err instanceof BookingError ? BOOKING_ERROR_TEXT[err.code] : errorMessage(err);
  }
  if (error) redirect(withFlash(back, { error }));
  redirect(withFlash(`/app/units/${unitId}`, { ok: late ? "Pickup moved inside the cutoff — counted as a missed pickup. The customer has been sent the new time." : "Pickup moved. The customer has been sent the new time." }));
}

export async function staffBookAction(unitId: string, formData: FormData) {
  const startsAt = new Date(str(formData, "starts_at"));
  const back = `/app/book?unit=${unitId}`;
  if (Number.isNaN(startsAt.getTime())) redirect(withFlash(back, { error: "Pick a time first." }));
  let error: string | null = null;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom();
    const [primary] = await db.select().from(units).where(eq(units.id, unitId));
    const [primaryOrder] = primary?.orderId ? await db.select().from(orders).where(eq(orders.id, primary.orderId)) : [];
    const wanted = new Set(formData.getAll("unit_ids").map(String));
    const own = primary ? (await bookableSiblings(db, showroom, primary, primaryOrder ?? null)).map((sib) => sib.unit.id) : [];
    // Bikes of other customers picked on the Combine page ("Book together"), re-checked as bookable.
    const companions = (await bookableCompanions(db, showroom, formData.getAll("with").map(String))).map((u) => u.id);
    const siblings = [...new Set([...own, ...companions])].filter((id) => id !== unitId && wanted.has(id));
    await bookGroup(db, {
      showroom,
      unitIds: [unitId, ...siblings],
      startsAt,
      createdBy: user.id,
      smsConsent: bool(formData, "sms_consent"),
      allowShortNotice: bool(formData, "short_notice"),
    });
  } catch (err) {
    error = err instanceof BookingError ? BOOKING_ERROR_TEXT[err.code] : errorMessage(err);
  }
  if (error) redirect(withFlash(back, { error }));
  redirect(withFlash(`/app/units/${unitId}`, { ok: "Pickup booked. The customer has been sent the confirmation." }));
}

// ---- Settings -------------------------------------------------------------

export async function saveCapacityTemplateAction(formData: FormData) {
  return run("/app/settings/capacity", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    const before = await getCapacityConfig(db, showroom.id);
    const changes: Record<string, unknown> = {};
    for (let weekday = 0; weekday <= 6; weekday++) {
      const closed = bool(formData, `closed_${weekday}`);
      const capacity = closed ? 0 : Math.max(0, Math.floor(num(formData, `capacity_${weekday}`)));
      const windowStart = normalizeTime(str(formData, `start_${weekday}`) || "12:00");
      const windowEnd = normalizeTime(str(formData, `end_${weekday}`) || "17:15");
      const maxConcurrent = Math.max(1, Math.floor(num(formData, `mc_${weekday}`, 1)));
      if (capacity > 0 && windowStart >= windowEnd) throw new Error(`Weekday ${weekday}: window start must be before window end`);
      const row = { showroomId: showroom.id, weekday, capacity, windowStart, windowEnd, maxConcurrent };
      await db
        .insert(capacityRules)
        .values(row)
        .onConflictDoUpdate({ target: [capacityRules.showroomId, capacityRules.weekday], set: { capacity, windowStart, windowEnd, maxConcurrent } });
      const prev = before.rules.find((r) => r.weekday === weekday);
      if (!prev || prev.capacity !== capacity || normalizeTime(prev.windowStart) !== windowStart || normalizeTime(prev.windowEnd) !== windowEnd || prev.maxConcurrent !== maxConcurrent) {
        changes[`weekday_${weekday}`] = { from: prev ? { capacity: prev.capacity, window: `${prev.windowStart}-${prev.windowEnd}`, mc: prev.maxConcurrent } : null, to: { capacity, window: `${windowStart}-${windowEnd}`, mc: maxConcurrent } };
      }
    }
    if (Object.keys(changes).length) {
      await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "capacity_template", changes } });
    }
    return "Weekly template saved.";
  });
}

export async function upsertOverrideAction(formData: FormData) {
  return run("/app/settings/capacity", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    const onDate = str(formData, "on_date");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(onDate)) throw new Error("Pick a date");
    const closed = bool(formData, "closed");
    const capacity = closed ? 0 : Math.max(0, Math.floor(num(formData, "capacity")));
    const windowStart = str(formData, "start") ? normalizeTime(str(formData, "start")) : null;
    const windowEnd = str(formData, "end") ? normalizeTime(str(formData, "end")) : null;
    const mcRaw = str(formData, "mc");
    const maxConcurrent = mcRaw ? Math.max(1, Math.floor(Number(mcRaw))) : null;
    const note = str(formData, "note") || null;
    if (windowStart && windowEnd && windowStart >= windowEnd) throw new Error("Window start must be before window end");
    await db
      .insert(capacityOverrides)
      .values({ showroomId: showroom.id, onDate, capacity, windowStart, windowEnd, maxConcurrent, note })
      .onConflictDoUpdate({ target: [capacityOverrides.showroomId, capacityOverrides.onDate], set: { capacity, windowStart, windowEnd, maxConcurrent, note } });
    await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "capacity_override", changes: { [onDate]: { capacity, windowStart, windowEnd, maxConcurrent, note } } } });
    return `Override saved for ${onDate}.`;
  });
}

export async function deleteOverrideAction(id: string) {
  return run("/app/settings/capacity", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    const [row] = await db.delete(capacityOverrides).where(and(eq(capacityOverrides.id, id), eq(capacityOverrides.showroomId, showroom.id))).returning();
    if (row) await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "capacity_override", changes: { [row.onDate]: { removed: true } } } });
    return "Override removed.";
  });
}

export async function saveProgramSettingsAction(formData: FormData) {
  return run("/app/settings/program", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    const current = showroom.settings;
    const next: Record<string, unknown> = { ...current };
    for (const key of PROGRAM_KEYS) {
      const raw = str(formData, key);
      if (key === "early_bird_reward_text") next[key] = raw;
      else if (key === "terms_v2_effective_date") next[key] = raw || null;
      else {
        if (raw === "") throw new Error(`${key} is required`);
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new Error(`${key} must be a number`);
        next[key] = ["min_lead_hours", "reschedule_cutoff_hours", "early_bird_hours"].includes(key) ? n : Math.round(n);
      }
    }
    if (hasRole(user.role, "admin")) {
      for (const key of FLAG_KEYS) next[key] = bool(formData, key);
    }
    const parsed = settingsSchema.safeParse(next);
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const errors = validateSettings(parsed.data);
    if (errors.length) throw new Error(errors.join(" "));
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of [...PROGRAM_KEYS, ...FLAG_KEYS] as (keyof ProgramSettings)[]) {
      if (JSON.stringify(current[key]) !== JSON.stringify(parsed.data[key])) changes[key] = { from: current[key], to: parsed.data[key] };
    }
    if (Object.keys(changes).length === 0) return "No changes.";
    const patch: Partial<ProgramSettings> = {};
    for (const key of Object.keys(changes) as (keyof ProgramSettings)[]) (patch as Record<string, unknown>)[key] = parsed.data[key];
    await patchShowroomSettings(db, showroom.id, patch);
    await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "program", changes } });
    return `Saved ${Object.keys(changes).length} change${Object.keys(changes).length === 1 ? "" : "s"}.`;
  });
}

export async function saveSlackWebhookAction(formData: FormData) {
  return run("/app/settings/program", async () => {
    const user = await requireActor("admin");
    const showroom = await currentShowroom();
    const url = bool(formData, "clear") ? null : str(formData, "slack_webhook_url").trim();
    if (url === "") throw new Error("Paste the webhook URL from Slack.");
    if (url && !isSlackWebhookUrl(url)) throw new Error("That isn't a Slack incoming-webhook URL (https://hooks.slack.com/services/…).");
    await patchShowroomSettings(db, showroom.id, { slack_webhook_url: url });
    // Log that it changed, never the URL itself (it lets anyone post to the channel).
    await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "program", changes: { slack_webhook_url: { from: showroom.settings.slack_webhook_url ? "set" : null, to: url ? "set" : null } } } });
    return url ? "Slack connected. Send a test message to check the channel." : "Slack disconnected.";
  });
}

/** The channel ID the Slack bot posts booking messages to (threaded). Needs SLACK_BOT_TOKEN on the server. */
export async function saveSlackChannelAction(formData: FormData) {
  return run("/app/settings/program", async () => {
    const user = await requireActor("admin");
    const showroom = await currentShowroom();
    const raw = bool(formData, "clear") ? "" : str(formData, "slack_channel_id").trim().toUpperCase();
    if (raw && !/^[CG][A-Z0-9]{6,}$/.test(raw)) throw new Error("That isn't a Slack channel ID. In Slack, open the channel's details: the ID (starting with C) is at the bottom.");
    const id = raw || null;
    await patchShowroomSettings(db, showroom.id, { slack_channel_id: id });
    await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "program", changes: { slack_channel_id: { from: showroom.settings.slack_channel_id, to: id } } } });
    if (!id) return "Booking messages go through the webhook again.";
    const bot = getSlackBot();
    if (!bot) return "Saved. Booking messages will thread once SLACK_BOT_TOKEN is set on the server.";
    try {
      await bot.post(id, { text: `Kickstand test: ${showroom.name} booking messages will post here, with changes in each booking's thread.` });
    } catch (err) {
      throw new Error(`Saved, but Slack didn't accept a test message (${err instanceof Error ? err.message : String(err)}). Invite the app to the channel: /invite @BookIt Connect.`);
    }
    return "Saved, and a test message went to the channel.";
  });
}

export async function testSlackAction() {
  return run("/app/settings/program", async () => {
    await requireActor("admin");
    const showroom = await currentShowroom();
    const url = showroom.settings.slack_webhook_url;
    if (!url) throw new Error("Connect Slack first.");
    const error = await postSlack(url, { text: `Kickstand test: ${showroom.name} pickup follow-ups will post here.` });
    if (error) throw new Error(`Slack didn't accept it (${error}). Check the webhook URL.`);
    return "Test message sent — check the channel.";
  });
}

// ---- CSV import (useActionState) ------------------------------------------

export type ImportState = {
  stage: "idle" | "preview" | "done";
  text?: string;
  valid?: number;
  errors?: { row: number; message: string }[];
  imported?: number;
  error?: string;
  sample?: { row: number; customer: string; model: string; orderRef: string }[];
};

export async function importCsvAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  try {
    const user = await requireActor("manager");
    const showroom = await currentShowroom();
    const file = formData.get("file");
    let text = str(formData, "text");
    if (file instanceof File && file.size > 0) text = await file.text();
    if (!text) return { stage: "idle", error: "Choose a CSV file" };
    if (text.length > 2_000_000) return { stage: "idle", error: "File too large (2 MB max)" };
    const existing = await db.select({ source: orders.source, orderRef: orders.orderRef }).from(orders).where(eq(orders.showroomId, showroom.id));
    const result = validateImport(text, new Set(existing.map((e) => `${e.source}:${e.orderRef}`)));
    if (str(formData, "commit") !== "1") {
      return {
        stage: "preview",
        text,
        valid: result.valid.length,
        errors: result.errors,
        sample: result.valid.slice(0, 10).map((v) => ({ row: v.row, customer: v.input.customerName, model: v.input.model, orderRef: v.input.orderRef })),
      };
    }
    let imported = 0;
    for (const v of result.valid) {
      await createOrder(db, showroom, v.input, user.id);
      imported++;
    }
    await logEvent(db, { showroomId: showroom.id, type: "csv_imported", actor: user.id, payload: { imported, rejected: result.errors.length } });
    return { stage: "done", imported, errors: result.errors };
  } catch (err) {
    return { stage: "idle", error: errorMessage(err) };
  }
}

// ---- Booking types ---------------------------------------------------------------------------

const BT_PATH = "/app/settings/booking-types";

/**
 * A type from the side-panel editor: duration chips (or Custom), location tiles, colour, store or custom hours
 * (the HoursEditor grid), and the More options fields. Custom hours are only read when chosen, so an untouched
 * grid can't fail a save that uses store hours.
 */
function parseJson(v: string): unknown {
  try { return JSON.parse(v || "[]"); } catch { return null; }
}

function bookingTypeFromForm(formData: FormData, profileKind: string, current?: { hours: unknown }): BookingTypeInput {
  const useStoreHours = str(formData, "hours_mode") !== "custom";
  const hours = useStoreHours ? ((current?.hours as BookingTypeInput["hours"]) ?? {}) : hoursFromForm((k) => str(formData, k));
  const d = str(formData, "duration");
  return validateBookingType({
    name: str(formData, "name"),
    description: str(formData, "description"),
    location: str(formData, "location") as BookingTypeInput["location"],
    access: (str(formData, "access") || "public") as BookingTypeInput["access"],
    durationMin: d === "custom" ? num(formData, "duration_custom", NaN) : num(formData, "duration", NaN),
    bufferMin: num(formData, "buffer_min", 0),
    slotStepMin: num(formData, "slot_step_min", NEW_TYPE_DEFAULTS.slotStepMin),
    noticeMin: Math.round(num(formData, "notice_hours", NEW_TYPE_DEFAULTS.noticeMin / 60) * 60),
    horizonDays: num(formData, "horizon_days", NEW_TYPE_DEFAULTS.horizonDays),
    capacityMode: (str(formData, "capacity_mode") || "bench") as BookingTypeInput["capacityMode"],
    benchCapacity: num(formData, "bench_capacity", 1),
    hours,
    useStoreHours,
    dateFrom: bool(formData, "dates_on") ? str(formData, "date_from") || "" : null,
    dateTo: bool(formData, "dates_on") ? str(formData, "date_to") || "" : null,
    color: str(formData, "color") || "orange",
    createsWorkOrder: bool(formData, "creates_work_order"),
    inDirectory: bool(formData, "in_directory"),
    ...(formData.has("questions") ? { questions: validateQuestions(parseJson(str(formData, "questions"))) } : {}),
    ...(formData.has("hosts_shown") ? { hostIds: formData.getAll("host_ids").map(String) } : {}),
  }, profileKind);
}

/**
 * The directory switch and the showrooms ticked under it (this store included); `only` is undefined when the
 * checklist wasn't on the form. This store's own type is listed only when the switch is on and its box is ticked.
 */
function directoryPick(formData: FormData, storeId: string, switchOn: boolean): { only?: string[]; self: boolean } {
  if (!formData.has("dir_stores_shown")) return { self: switchOn };
  const only = formData.getAll("dir_store").map(String);
  return { only, self: switchOn && only.includes(storeId) };
}

/**
 * A company-wide type's shared fields belong to admins: for a store manager they come from the saved type, whatever
 * the form says (the editor shows them disabled, so they aren't posted).
 */
function keepShared(formData: FormData, t: BookingType): FormData {
  const f = new FormData();
  for (const [k, v] of formData) f.append(k, v);
  const set: Record<string, string> = {
    name: t.name, description: t.description, location: t.location, access: t.access,
    duration: String(t.durationMin), buffer_min: String(t.bufferMin), slot_step_min: String(t.slotStepMin),
    notice_hours: String(t.noticeMin / 60), horizon_days: String(t.horizonDays), color: t.color ?? "orange",
    questions: JSON.stringify(t.questions ?? []),
  };
  for (const [k, v] of Object.entries(set)) f.set(k, v);
  if (t.dateFrom && t.dateTo) {
    f.set("dates_on", "on");
    f.set("date_from", t.dateFrom);
    f.set("date_to", t.dateTo);
  } else f.delete("dates_on");
  return f;
}

export async function createBookingTypeAction(formData: FormData) {
  let target: string;
  try {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const input = bookingTypeFromForm(formData, showroom.kind);
    const switchOn = !!input.inDirectory && hasRole(user.role, "admin");
    const pick = directoryPick(formData, showroom.id, switchOn);
    const t = await createBookingType(db, showroom.id, { ...input, inDirectory: pick.self });
    if (switchOn) await syncDirectoryCopies(db, t.id, t.slug, pick.only, true);
    await logEvent(db, { showroomId: showroom.id, type: "booking_type_created", actor: user.id, payload: { booking_type_id: t.id, name: t.name } });
    target = withFlash(`${BT_PATH}?edit=${t.id}`, { ok: `${t.name} created.` });
  } catch (err) {
    target = withFlash(`${BT_PATH}?new=1`, { error: errorMessage(err) });
  }
  redirect(target);
}

/** Saves and keeps the panel open, so the preview beside it shows the change. */
export async function updateBookingTypeAction(id: string, formData: FormData) {
  let target: string;
  let skipped: string[] = [];
  let listedAt: number | null = null;
  try {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    if (str(formData, "kind") === "pickup") {
      await updatePickupType(db, showroom.id, id, { name: str(formData, "name"), description: str(formData, "description") });
    } else {
      const current = await getBookingType(db, showroom.id, id);
      // Company-wide before this save (this store may be the one left out), so switching off reaches every copy.
      const wasListed = current.inDirectory || (await directoryStoreIds(db, current.slug)).length > 0;
      if (hasRole(user.role, "admin")) {
        const input = bookingTypeFromForm(formData, showroom.kind, current);
        const switchOn = !!input.inDirectory;
        const pick = directoryPick(formData, showroom.id, switchOn);
        await updateBookingType(db, showroom.id, id, { ...input, inDirectory: pick.self });
        if (switchOn || wasListed) skipped = await syncDirectoryCopies(db, id, current.slug, pick.only, switchOn);
        if (switchOn) listedAt = pick.only ? pick.only.length : -1;
      } else {
        // Managers can't see the switch: it stays as it was, and a company-wide type keeps its shared fields.
        const input = bookingTypeFromForm(wasListed ? keepShared(formData, current) : formData, showroom.kind, current);
        await updateBookingType(db, showroom.id, id, { ...input, inDirectory: current.inDirectory });
      }
    }
    await logEvent(db, { showroomId: showroom.id, type: "booking_type_updated", actor: user.id, payload: { booking_type_id: id, name: str(formData, "name") } });
    const ok = listedAt === null ? "Saved." : listedAt < 0 ? "Saved at every showroom." : `Saved · company-wide at ${listedAt} showroom${listedAt === 1 ? "" : "s"}.`;
    target = withFlash(`${BT_PATH}?edit=${id}`, { ok, ...(skipped.length ? { error: `Not changed at ${skipped.join(", ")}: another of their booking types already has this name.` } : {}) });
  } catch (err) {
    target = withFlash(`${BT_PATH}?edit=${id}`, { error: errorMessage(err) });
  }
  redirect(target);
}

/** Settings › Stores › Google Calendar › Disconnect: forget the account (and revoke it at Google). */
export async function disconnectGoogleCalendarAction() {
  return run("/app/settings/stores", async () => {
    await requireActor("admin", { anyStore: true });
    await removeGoogleConnection(db);
    return "Google Calendar disconnected. Bookings are no longer copied.";
  });
}

/** Settings › Availability: the store's weekly hours that booking types follow by default. */
export async function setStoreHoursAction(formData: FormData) {
  return run("/app/settings/availability", async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    await setStoreHours(db, showroom.id, hoursFromForm((k) => str(formData, k)));
    await logEvent(db, { showroomId: showroom.id, type: "store_hours_updated", actor: user.id });
    return "Availability saved. Booking types using store hours follow it now.";
  });
}

const AVAIL_PATH = "/app/settings/availability";

export async function addClosedDayAction(formData: FormData) {
  return run(AVAIL_PATH, async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const date = str(formData, "date").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date to close.");
    if (date < toLocalDate(new Date(), showroom.timezone)) throw new Error("That date has already passed.");
    const name = str(formData, "name").trim().slice(0, 80);
    await addClosedDays(db, showroom.id, [{ date, name }]);
    await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "closed_days", changes: { added: [date] } } });
    return `Closed on ${formatLongDateFromLocal(date)}. Nothing can be booked that day.`;
  });
}

export async function addSaskatchewanHolidaysAction(formData: FormData) {
  return run(AVAIL_PATH, async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const year = Number(str(formData, "year"));
    if (!Number.isInteger(year) || year < 2024 || year > 2100) throw new Error("Pick a year.");
    const today = toLocalDate(new Date(), showroom.timezone);
    const days = saskatchewanHolidays(year).filter((h) => h.date >= today);
    if (days.length === 0) throw new Error(`Every ${year} holiday has already passed.`);
    await addClosedDays(db, showroom.id, days);
    await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "closed_days", changes: { added: days.map((d) => d.date), source: `saskatchewan_${year}` } } });
    return `Added ${days.length} Saskatchewan holiday${days.length === 1 ? "" : "s"} for ${year}. Remove any day the store will open after all.`;
  });
}

export async function removeClosedDayAction(id: string) {
  return run(AVAIL_PATH, async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const row = await removeClosedDay(db, showroom.id, id);
    if (!row) throw new Error("That closed day is already gone.");
    await logEvent(db, { showroomId: showroom.id, type: "settings_changed", actor: user.id, payload: { area: "closed_days", changes: { removed: [row.date] } } });
    return `Open again on ${formatLongDateFromLocal(row.date)}.`;
  });
}

export async function setBookingTypeActiveAction(id: string, active: boolean) {
  return run(BT_PATH, async () => {
    const user = await requireActor("manager");
    const showroom = await currentShowroom(user);
    const t = await setBookingTypeActive(db, showroom.id, id, active);
    await logEvent(db, { showroomId: showroom.id, type: active ? "booking_type_enabled" : "booking_type_disabled", actor: user.id, payload: { booking_type_id: id, name: t.name } });
    return active ? `${t.name} is bookable again.` : `${t.name} switched off. Existing bookings stay.`;
  });
}

// ---- Bookings of booking types (staff side) ------------------------------------------------------

async function staffBooking(id: string) {
  const user = await requireActor("staff");
  const showroom = await currentShowroom(user);
  const detail = await getBookingDetail(db, showroom.id, id);
  if (!detail) throw new Error("That booking isn't in this store.");
  return { user, showroom, detail };
}

/** The booking page's Status control: Booked, Done (Checked in for visits) or No-show. */
export async function setBookingStatusAction(id: string, status: "booked" | "completed" | "no_show", back = "") {
  return run(safeReturn(back, `/app/bookings/${id}`), async () => {
    const { user, showroom, detail } = await staffBooking(id);
    const row = await setBookingOutcome(db, { showroomId: showroom.id, bookingId: id, outcome: status, actor: user.id });
    if (status === "no_show") return "Marked as a no-show.";
    if (status === "booked") return "Back to booked.";
    if (detail.type.location !== "in_person") return "Marked as done.";
    // A repair with a work order: text the customer their tracker link.
    if (row.lsWorkorderId && detail.type.createsWorkOrder && lightspeedEnabled(showroom)) {
      try {
        const t = await sendTracker(db, { showroom, jobId: `b:${id}`, actor: user.id, smsConsent: false });
        if (t.told === "sent") return "Checked in. They've been sent a link to follow the repair.";
      } catch {
        /* checked in either way; the link can be sent from the job page */
      }
    }
    return "Checked in.";
  });
}

/** Send the confirmation email again (same Klaviyo flow), e.g. when the customer can't find it. */
export async function resendBookingConfirmationAction(id: string) {
  return run(`/app/bookings/${id}`, async () => {
    const { user, showroom } = await staffBooking(id);
    const outcome = await resendBookingConfirmation(db, { showroomId: showroom.id, bookingId: id, actor: user.id });
    if (outcome === "failed") throw new Error("Klaviyo didn't take it. Try again in a minute.");
    return "Confirmation sent again.";
  });
}

export async function staffCancelTypeBookingAction(id: string) {
  return run(`/app/bookings/${id}`, async () => {
    const { user } = await staffBooking(id);
    await cancelTypeBooking(db, { bookingId: id, actor: user.id, reason: "staff" });
    return "Booking cancelled. The customer is told through Klaviyo.";
  });
}

export async function staffRescheduleTypeBookingAction(id: string, formData: FormData) {
  return run(`/app/bookings/${id}`, async () => {
    const { user } = await staffBooking(id);
    const startsAt = new Date(str(formData, "starts_at"));
    if (Number.isNaN(startsAt.getTime())) throw new Error("Pick a time.");
    await rescheduleTypeBooking(db, { bookingId: id, startsAt, actor: user.id });
    return "Moved to the new time. The customer is told through Klaviyo.";
  });
}

/** Staff book for a customer who phoned or walked in. Invite-only types are allowed here. */
export async function staffCreateTypeBookingAction(typeId: string, formData: FormData) {
  let target = `/app/bookings/new?type=${typeId}`;
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const type = await getBookingType(db, showroom.id, typeId);
    const startsAt = new Date(str(formData, "starts_at"));
    if (Number.isNaN(startsAt.getTime())) throw new Error("Pick a time.");
    const { booking } = await createTypeBooking(db, {
      showroom,
      type,
      startsAt,
      createdBy: user.id,
      details: { name: str(formData, "name"), email: str(formData, "email"), phone: str(formData, "phone"), smsConsent: bool(formData, "sms_consent"), note: str(formData, "note") },
      answers: (field) => str(formData, field),
      lsCustomerId: str(formData, "ls_customer_id") || null,
      lsSerializedId: str(formData, "ls_serialized_id") || null,
    });
    target = withFlash(`/app/bookings/${booking.id}`, { ok: `Booked. ${booking.customerEmail || booking.customerPhone ? "The customer gets a confirmation through Klaviyo." : ""}` });
  } catch (err) {
    const date = str(formData, "date");
    const time = str(formData, "time");
    const back = str(formData, "back");
    target = back.startsWith("/app/")
      ? withFlash(back, { error: errorMessage(err) })
      : withFlash(`/app/bookings/new?type=${typeId}${date && time ? `&date=${date}&time=${time}` : ""}`, { error: errorMessage(err) });
  }
  redirect(target);
}

export async function retryBookingWorkorderAction(id: string) {
  return run(`/app/bookings/${id}`, async () => {
    const { user, showroom, detail } = await staffBooking(id);
    const synced = await syncBookingWorkorder(db, { showroom, type: detail.type, booking: detail.booking, actor: user.id });
    if (!synced?.lsWorkorderId) throw new Error("Lightspeed didn't take it. The reason is on the timeline below.");
    return `Work order #${synced.lsWorkorderId} is in Lightspeed.`;
  });
}

// ---- Findings (the + on the job page) ---------------------------------------

/** Save a finding as a draft: items ("part" = "itemId|qty|price|minutes|name"), photos, why, level. */
export async function addFindingAction(jobId: string, back: string, formData: FormData) {
  // "Add another" reopens the sheet; "Send" sends every finding on the job.
  const then = str(formData, "then");
  const to = safeReturn(back, "/app/workshop");
  return run(then === "send" ? to : `${to}?add=1`, async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const job = await resolveJob(db, showroom, jobId);
    await addFinding(db, {
      showroomId: showroom.id,
      workorderId: job.workorderId,
      level: Number(str(formData, "level")),
      why: str(formData, "why"),
      items: ticketParts(formData),
      photos: ticketPhotoData(formData.getAll("photo").filter((v): v is string => typeof v === "string")),
      actor: user.id,
    });
    if (then !== "send") return "Added. Add the next one.";
    const r = await sendFindings(db, { showroom, jobId, actor: user.id, smsConsent: formData.get("sms_consent") === "on" });
    const what = `${r.count} finding${r.count === 1 ? "" : "s"}`;
    return r.told === "sent" ? `Sent ${what}. They'll get a link to say yes or no.` : r.told === "failed" ? `Saved ${what}, but the message didn't go out. Copy the link and send it, or call them.` : `Saved ${what}, but there's no phone or email. Copy the link and send it, or ask them in person.`;
  });
}

export async function deleteFindingAction(findingId: string, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    await deleteDraft(db, { showroomId: showroom.id, findingId });
  });
}

export async function sendFindingsAction(jobId: string, back: string, formData: FormData) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await sendFindings(db, { showroom, jobId, actor: user.id, smsConsent: formData.get("sms_consent") === "on" });
    const what = `${r.count} finding${r.count === 1 ? "" : "s"}`;
    return r.told === "sent" ? `Sent ${what}. They'll get a link to say yes or no.` : r.told === "failed" ? `Saved ${what}, but the message didn't go out. Copy the link and send it, or call them.` : `Saved ${what}, but there's no phone or email. Copy the link and send it, or ask them in person.`;
  });
}

/** Staff record the customer's answer to one finding (phone, counter). */
export async function staffAnswerFindingAction(findingId: string, decision: "approved" | "declined", back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const [f] = await db.select().from(findingsTable).where(eq(findingsTable.id, findingId));
    if (!f || f.showroomId !== showroom.id || !f.requestId) throw new Error("That finding couldn't be found.");
    const [wo] = await db.select({ employeeId: lsWorkorders.employeeId }).from(lsWorkorders).where(eq(lsWorkorders.id, f.workorderId));
    if (f.decision === "declined" || f.decision === "approved") {
      // They changed their mind (phone, counter).
      const c = await changeAnswer(db, { findingId: f.id, workorderId: f.workorderId, to: decision, by: user.id, employeeId: wo?.employeeId ?? null });
      if (!c.changed) return;
      if (decision === "declined") return c.takeOff ? "Changed to no. Take its lines off the Lightspeed work order, then press Taken off." : "Changed to no.";
      return c.lsFailed ? "Changed to yes, but Lightspeed didn't take every line. Add it on the work order." : "Changed to yes. It's on the work order now.";
    }
    const r = await answerFindings(db, { requestId: f.requestId, decisions: { [f.id]: decision }, by: user.id, employeeId: wo?.employeeId ?? null });
    if (r.lsFailed) return "Saved as yes, but Lightspeed didn't take every line. Add it on the work order.";
    return decision === "approved" ? "Saved as yes. It's on the work order now." : "Saved as no.";
  });
}

/** Job page: text the customer their tracker link (made if needed). */
export async function sendTrackerAction(jobId: string, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const r = await sendTracker(db, { showroom, jobId, actor: user.id, smsConsent: true });
    return r.told === "sent" ? "Tracker link sent." : r.told === "failed" ? "The message didn't go out. Copy the link and send it." : "There's no phone or email for this customer. Copy the link instead.";
  });
}

// ---- Kickstand Chat (docs/kickstand-chat.md). The inbox is a client screen, so these return results instead of redirecting.

type ChatResult = { ok: true } | { ok: false; error: string };

/** Staff reply in a conversation: text and/or photos (JPEG data URLs, shrunk in the browser). */
export async function sendChatAction(conversationId: string, body: string, photos: string[] = []): Promise<ChatResult> {
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const images = photos
      .slice(0, 5)
      .map((u) => /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(u.trim())?.[1])
      .filter((b): b is string => !!b);
    if (images.length !== photos.length) throw new Error("That photo couldn't be read. Try another.");
    const tokens = [];
    for (const base64 of images) tokens.push(await savePhoto(db, { showroomId: showroom.id, base64 }));
    const msg = await sendText(db, { showroomId: showroom.id, conversationId, body, photoTokens: tokens, staff: { id: user.id, name: user.name.split(/\s+/)[0] ?? user.name } });
    if (msg.status === "failed") return { ok: false, error: msg.errorCode === "21610" ? "The customer has opted out of texts." : `Not sent: ${msg.error ?? "the text was refused"}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** Opening a conversation marks it read for everyone at the store. */
export async function markChatReadAction(conversationId: string): Promise<void> {
  // Looking at another store (view-only) leaves its threads unread for the people who work there.
  const user = await requireActor("staff").catch(() => null);
  if (!user) return;
  const showroom = await currentShowroom(user);
  await markRead(db, { showroomId: showroom.id, conversationId });
}

/** "+ New": start (or open) the conversation with a phone number. */
export async function newChatAction(formData: FormData) {
  const user = await requireActor("staff");
  const showroom = await currentShowroom(user);
  let id: string;
  try {
    id = (await conversationFor(db, showroom.id, str(formData, "phone"))).id;
  } catch (err) {
    redirect(withFlash("/app/messages?new=1", { error: errorMessage(err) }));
  }
  redirect(`/app/messages?c=${id}`);
}

/** The customer's tracker link for their open job (made if needed), for the composer. */
export async function chatTrackerLinkAction(conversationId: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  try {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    const found = await jobForConversation(db, showroom, conversationId);
    if (!found) return { ok: false, error: "No open job for this customer." };
    const { url } = await ensureTracker(db, { showroomId: showroom.id, workorderId: found.job.workorderId, customerName: found.name });
    return { ok: true, url };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** Staff took a changed-to-no finding's lines off the Lightspeed work order. */
export async function findingTakenOffAction(findingId: string, back: string) {
  return run(safeReturn(back, "/app/workshop"), async () => {
    const user = await requireActor("staff");
    const showroom = await currentShowroom(user);
    await markTakenOff(db, { findingId, showroomId: showroom.id, by: user.id });
  });
}
