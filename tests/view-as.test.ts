import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { showrooms, staffSessions, staffUsers, type StaffUser } from "@/db/schema";
import { getCurrentUser, getSession, requireActor, SESSION_COOKIE } from "@/lib/auth";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import type { ShowroomCtx } from "@/lib/showroom";
import { SHOWROOM_COOKIE } from "@/lib/store-cookie";
import { hashToken } from "@/lib/tokens";
import { mayViewAs, VIEW_AS_COOKIE, viewAsIsStale } from "@/lib/view-as";
import { resetDb, testDb } from "./helpers";

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined) }) }));

describe("view as", () => {
  let db: Db;
  let van: ShowroomCtx;
  const people: Record<string, StaffUser> = {};
  const signIn = async (who: string) => {
    jar.clear();
    await db.insert(staffSessions).values({ staffUserId: people[who].id, tokenHash: hashToken(who), expiresAt: new Date(Date.now() + 60_000) });
    jar.set(SESSION_COOKIE, who);
  };

  beforeAll(async () => { db = await testDb(); });
  afterAll(async () => { await db.$client.end(); });
  beforeEach(async () => {
    van = await resetDb(db);
    await db.insert(showrooms).values({ slug: "calgary", name: "Biktrix Calgary", timezone: "America/Edmonton", addressLine: "x", settings: { ...DEFAULT_SETTINGS } });
    for (const [name, role, active] of [["boss", "owner", true], ["ada", "admin", true], ["max", "manager", true], ["sam", "staff", true], ["gone", "staff", false]] as const) {
      const [u] = await db.insert(staffUsers).values({ email: `${name}@biktrix.com`, name, role, active, showroomId: role === "owner" ? null : van.id }).returning();
      people[name] = u;
    }
  });

  it("is for the super admin, on active accounts below them", () => {
    for (const t of ["ada", "max", "sam"]) expect(mayViewAs(people.boss, people[t])).toBe(true);
    expect(mayViewAs(people.boss, people.boss)).toBe(false);
    expect(mayViewAs(people.boss, people.gone)).toBe(false);
    expect(mayViewAs(people.ada, people.sam)).toBe(false);
  });

  it("shows the app as the other person and refuses every change, own-account ones included", async () => {
    await signIn("boss");
    jar.set(VIEW_AS_COOKIE, people.max.id);
    const s = await getSession();
    expect([s!.real.name, s!.user.name, s!.viewingAs]).toEqual(["boss", "max", true]);
    expect((await getCurrentUser())!.role).toBe("manager");
    await expect(requireActor("staff")).rejects.toThrow(/viewing as max/);
    await expect(requireActor("staff", { anyStore: true })).rejects.toThrow(/viewing as max/);
  });

  it("gives the refusal the other person would get first", async () => {
    await signIn("boss");
    jar.set(VIEW_AS_COOKIE, people.max.id);
    await expect(requireActor("admin")).rejects.toThrow(/Requires admin/);
    jar.set(SHOWROOM_COOKIE, "calgary");
    await expect(requireActor("staff")).rejects.toThrow(/Biktrix Calgary \(view only\)/);
  });

  it("the cookie does nothing for anyone else, or for an account that can't be viewed", async () => {
    for (const who of ["ada", "max", "sam"]) {
      await signIn(who);
      jar.set(VIEW_AS_COOKIE, people.boss.id);
      expect((await getSession())!).toMatchObject({ viewingAs: false, user: { name: who } });
      jar.set(VIEW_AS_COOKIE, people.sam.id);
      expect((await getSession())!.user.name).toBe(who);
    }
    await signIn("boss");
    for (const bad of [people.gone.id, "not-a-uuid", "00000000-0000-0000-0000-000000000000"]) {
      jar.set(VIEW_AS_COOKIE, bad);
      expect((await getSession())!.viewingAs).toBe(false);
    }
    expect((await requireActor("owner")).name).toBe("boss");
  });

  it("the header notices when it starts, ends or changes in another tab", () => {
    expect(viewAsIsStale("", "a=1")).toBe(false);
    expect(viewAsIsStale("", "ks_view_as=x")).toBe(true);
    expect(viewAsIsStale("x", "ks_view_as=x; a=1")).toBe(false);
    expect(viewAsIsStale("x", "a=1")).toBe(true);
  });
});
