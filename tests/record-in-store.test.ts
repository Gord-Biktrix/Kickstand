import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { bookings, bookingTypes, lsWorkorders } from "@/db/schema";
import { recordInStore } from "@/lib/record-in-store";
import type { ShowroomCtx } from "@/lib/showroom";
import { createShowroom } from "@/lib/showroom-admin";
import { makeOrder, makeUnit, resetDb, testDb } from "./helpers";

describe("is a detail page's record in this store?", () => {
  let db: Db;
  let van: ShowroomCtx;
  let calgary: ShowroomCtx;
  const paths: string[] = [];

  beforeAll(async () => {
    db = await testDb();
    van = await resetDb(db);
    calgary = await createShowroom(db, { slug: "calgary", name: "Biktrix Calgary", timezone: "America/Edmonton", addressLine: "x", phone: null });
    const order = await makeOrder(db, van);
    const unit = await makeUnit(db, van, order.id);
    const [type] = await db.insert(bookingTypes).values({ showroomId: van.id, slug: "landing-test", name: "Test ride", durationMin: 30 }).returning();
    const startsAt = new Date("2026-12-22T18:00:00Z");
    const [booking] = await db.insert(bookings).values({ showroomId: van.id, bookingTypeId: type.id, onDate: "2026-12-22", startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), customerName: "Sam", customerEmail: "sam@example.com", tokenHash: "h", tokenEnc: "e", createdBy: "customer" }).returning();
    await db.insert(lsWorkorders).values({ id: "990001", showroomId: van.id, statusId: 1 }).onConflictDoUpdate({ target: lsWorkorders.id, set: { showroomId: van.id } });
    paths.push(`/app/orders/${order.id}`, `/app/units/${unit.id}`, `/app/bookings/${booking.id}`, `/app/workshop/b-${booking.id}`, "/app/workshop/w-990001");
  });
  afterAll(async () => { await db.$client.end(); });

  it("yes in its own store, no in another", async () => {
    for (const p of paths) {
      expect([p, await recordInStore(db, p, van)]).toEqual([p, true]);
      expect([p, await recordInStore(db, p, calgary)]).toEqual([p, false]);
    }
  });

  it("no for a malformed id; yes for pages every store has", async () => {
    for (const p of ["/app/bookings/nope", "/app/workshop/nope", "/app/workshop/b-nope"]) expect(await recordInStore(db, p, van)).toBe(false);
    for (const p of ["/app", "/app/bookings/new", "/app/workshop"]) expect(await recordInStore(db, p, calgary)).toBe(true);
  });
});
