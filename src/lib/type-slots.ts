/**
 * Open times for a standard booking type (test ride, service, video call…). The bike pickup has its own
 * engine (capacity.ts / availability.ts); this one is simpler: the type's weekly hours cut into starts every
 * `slotStepMin`, a start offered only if the whole appointment fits inside the opening range, it is at least
 * `noticeMin` away and no more than `horizonDays` ahead, and fewer than `capacity` bookings of this type
 * overlap it (each booking blocks its length plus the type's buffer). Pure: the DB wrapper is at the bottom.
 */
import { and, eq, gte, inArray, lt, lte, ne, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { bookings, capacityOverrides, staffUsers, type BookingType } from "@/db/schema";
import { effectiveHours, type WeeklyHours } from "./booking-types";
import type { ShowroomCtx } from "./showroom";
import { addLocalDays, dateRange, localToUtc, minutesToTime, timeToMinutes, toLocalDate, weekdayOf, type LocalDate } from "./time";

export type TypeSlot = { time: string; startsAt: Date; endsAt: Date; remaining: number };
export type TypeDay = { date: LocalDate; slots: TypeSlot[] };
export type Busy = { startsAt: Date; endsAt: Date };
/** A date's opening window; a null end leaves that side to the weekly hours. */
export type DayWindow = { start: string | null; end: string | null };

export type SlotType = Pick<BookingType, "durationMin" | "bufferMin" | "slotStepMin" | "noticeMin" | "horizonDays"> & { hours: WeeklyHours; dateFrom?: string | null; dateTo?: string | null };

/** The last date a type can be booked: its last date when it has dates (however far ahead), else `horizonDays` out. */
export function lastBookableDate(type: Pick<SlotType, "horizonDays" | "dateTo">, today: LocalDate): LocalDate {
  return type.dateTo ? (type.dateTo as LocalDate) : addLocalDays(today, type.horizonDays);
}

export function typeSlots(args: {
  type: SlotType;
  tz: string;
  now: Date;
  capacity: number;
  busy: Busy[];
  from?: LocalDate;
  to?: LocalDate;
  /** Dates the store is closed (Settings › Availability › Closed days): nothing is offered on them. */
  closed?: ReadonlySet<LocalDate>;
  /** Dates with shorter opening hours (Settings › Capacity › date override with a window): only times inside it are offered. */
  windows?: ReadonlyMap<LocalDate, DayWindow>;
}): TypeDay[] {
  const { type, tz, now, capacity } = args;
  const today = toLocalDate(now, tz);
  let from = args.from && args.from > today ? args.from : today;
  if (type.dateFrom && type.dateFrom > from) from = type.dateFrom as LocalDate;
  const last = lastBookableDate(type, today);
  const to = args.to && args.to < last ? args.to : last;
  if (to < from) return [];
  const earliest = now.getTime() + type.noticeMin * 60_000;
  const bufferMs = type.bufferMin * 60_000;
  const busy = args.busy.map((b) => ({ s: b.startsAt.getTime(), e: b.endsAt.getTime() + bufferMs }));
  const out: TypeDay[] = [];
  for (const date of dateRange(from, to)) {
    if (args.closed?.has(date)) continue;
    const ranges = type.hours[String(weekdayOf(date))] ?? [];
    const win = args.windows?.get(date);
    const winStart = win?.start ? timeToMinutes(win.start) : 0;
    const winEnd = win?.end ? timeToMinutes(win.end) : 24 * 60;
    const slots: TypeSlot[] = [];
    for (const [open, close] of ranges) {
      const end = Math.min(timeToMinutes(close), winEnd);
      for (let m = Math.max(timeToMinutes(open), winStart); m + type.durationMin <= end; m += type.slotStepMin) {
        const time = minutesToTime(m);
        const startsAt = localToUtc(date, time, tz);
        if (startsAt.getTime() < earliest) continue;
        const endsAt = new Date(startsAt.getTime() + type.durationMin * 60_000);
        const s = startsAt.getTime();
        const e = endsAt.getTime() + bufferMs;
        const overlapping = busy.filter((b) => b.s < e && b.e > s).length;
        if (overlapping >= capacity) continue;
        slots.push({ time, startsAt, endsAt, remaining: capacity - overlapping });
      }
    }
    if (slots.length) out.push({ date, slots });
  }
  return out;
}

/** Is this exact start offered right now? Used when a booking is confirmed, under the type's lock. */
export function findSlot(days: TypeDay[], startsAt: Date): TypeSlot | null {
  const t = startsAt.getTime();
  for (const d of days) for (const s of d.slots) if (s.startsAt.getTime() === t) return s;
  return null;
}

// ---- Database ---------------------------------------------------------------------------------

/** How many bookings of this type can overlap: the bench number, or one per active staff member in the profile. */
export async function typeCapacity(dbx: DbOrTx, showroom: ShowroomCtx, type: BookingType): Promise<number> {
  if (type.capacityMode === "bench") return type.benchCapacity;
  const [{ n }] = await dbx
    .select({ n: sql<number>`count(*)::int` })
    .from(staffUsers)
    .where(and(eq(staffUsers.active, true), or(eq(staffUsers.showroomId, showroom.id), sql`${showroom.id} = any(${staffUsers.extraShowroomIds})`)));
  return Math.max(1, n);
}

export async function busyFor(dbx: DbOrTx, typeId: string, from: Date, to: Date, exceptBookingId?: string): Promise<Busy[]> {
  return dbx
    .select({ startsAt: bookings.startsAt, endsAt: bookings.endsAt })
    .from(bookings)
    .where(
      and(
        eq(bookings.bookingTypeId, typeId),
        inArray(bookings.status, ["booked"]),
        lt(bookings.startsAt, to),
        gte(bookings.endsAt, new Date(from.getTime() - 24 * 3600_000)),
        exceptBookingId ? ne(bookings.id, exceptBookingId) : undefined,
      ),
    );
}

export async function getTypeAvailability(
  dbx: DbOrTx,
  args: { showroom: ShowroomCtx; type: BookingType; now?: Date; from?: LocalDate; to?: LocalDate; exceptBookingId?: string },
): Promise<TypeDay[]> {
  const now = args.now ?? new Date();
  const tz = args.showroom.timezone;
  const today = toLocalDate(now, tz);
  const lastDay = lastBookableDate(args.type, today);
  const horizonEnd = localToUtc(addLocalDays(lastDay, 1), "00:00", tz);
  const [capacity, busy, { closed, windows }] = await Promise.all([
    typeCapacity(dbx, args.showroom, args.type),
    busyFor(dbx, args.type.id, now, horizonEnd, args.exceptBookingId),
    dateOverrides(dbx, args.showroom.id, today, addLocalDays(lastDay, 1)),
  ]);
  const hours = effectiveHours(args.type, args.showroom.bookingHours as WeeklyHours);
  return typeSlots({ type: { ...args.type, hours }, tz, now, capacity, busy, from: args.from, to: args.to, closed, windows });
}

/**
 * The store's date overrides in a range, as booking types see them. No pickup capacity (Settings › Availability ›
 * Closed days, or "Closed" in Settings › Capacity) closes the date for booking types as well as pickups; an open
 * override with a window (e.g. 12:00–16:00 on Christmas Eve) keeps them inside it.
 */
export async function dateOverrides(dbx: DbOrTx, showroomId: string, from: LocalDate, to: LocalDate): Promise<{ closed: Set<LocalDate>; windows: Map<LocalDate, DayWindow> }> {
  const rows = await dbx
    .select({ onDate: capacityOverrides.onDate, capacity: capacityOverrides.capacity, start: capacityOverrides.windowStart, end: capacityOverrides.windowEnd })
    .from(capacityOverrides)
    .where(and(eq(capacityOverrides.showroomId, showroomId), gte(capacityOverrides.onDate, from), lte(capacityOverrides.onDate, to)));
  return {
    closed: new Set(rows.filter((r) => r.capacity === 0).map((r) => r.onDate)),
    windows: new Map(rows.filter((r) => r.capacity > 0 && (r.start || r.end)).map((r) => [r.onDate, { start: r.start, end: r.end }])),
  };
}
