import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { bookings, lsWorkorders, orders, units } from "@/db/schema";
import { customerProfile } from "./customers";
import type { ShowroomCtx } from "./showroom";
import { detailTarget } from "./showroom-select";
import { jobIdFromPath } from "./workshop";
import { parseJobId } from "./workshop-moves";

/** Whether the record a detail page shows (bike, order, customer, booking, workshop job) is in this store. True for any other page. */
export async function recordInStore(db: Db, path: string, showroom: ShowroomCtx): Promise<boolean> {
  const t = detailTarget(path);
  if (!t) return true;
  if (t.kind === "customer") return (await customerProfile(db, showroom, t.id)) !== null;
  if (t.kind === "job") {
    const job = parseJobId(jobIdFromPath(t.id) ?? "");
    if (!job) return false;
    if (job.kind === "booking") return inStore(db, bookings, job.id, showroom.id);
    const [row] = await db.select({ id: lsWorkorders.id }).from(lsWorkorders).where(and(eq(lsWorkorders.id, job.id), eq(lsWorkorders.showroomId, showroom.id))).limit(1);
    return !!row;
  }
  return inStore(db, t.kind === "unit" ? units : t.kind === "order" ? orders : bookings, t.id, showroom.id);
}

async function inStore(db: Db, table: typeof units | typeof orders | typeof bookings, id: string, showroomId: string): Promise<boolean> {
  // Ids are uuids; a malformed one would make Postgres throw, so treat it as "not here".
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const [row] = await db.select({ id: table.id }).from(table).where(and(eq(table.id, id), eq(table.showroomId, showroomId))).limit(1);
  return !!row;
}
