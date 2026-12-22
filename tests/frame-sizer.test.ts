import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTACT_ORIGINS, CONTACT_WAIT_MS, FRAME_SIZER } from "@/lib/frame-sizer";

type Posted = { message: Record<string, unknown>; target: string };

/** Runs the frame script in a fake iframe: `parent` is the host page, `contact` the confirmation page's hidden element. */
function frame(opts: { url: string; ancestor?: string | null; referrer?: string; contact?: { email: string; phone: string } | null }) {
  const posted: Posted[] = [];
  const parent = { postMessage: (message: Record<string, unknown>, target: string) => posted.push({ message, target }) };
  const location = new URL(opts.url) as URL & { ancestorOrigins?: string[] };
  if (opts.ancestor !== undefined) location.ancestorOrigins = opts.ancestor ? [opts.ancestor] : [];
  let contact: { getAttribute(name: string): string | null } | null = null;
  const setContact = (c: { email: string; phone: string } | null) => {
    contact = c && { getAttribute: (n: string) => (n === "data-email" ? c.email : n === "data-phone" ? c.phone : null) };
  };
  setContact(opts.contact ?? null);
  const document = {
    documentElement: { classList: { add() {} } },
    body: { getBoundingClientRect: () => ({ height: 0 }) },
    referrer: opts.referrer ?? "",
    addEventListener() {},
    querySelector: (sel: string) => (sel === "[data-booked-contact]" ? contact : null),
  };
  const history: Record<"pushState" | "replaceState", (...args: unknown[]) => void> = { pushState() {}, replaceState() {} };
  const window = { parent, addEventListener() {} };
  new Function("window", "document", "location", "history", FRAME_SIZER)(window, document, location, history);
  const booked = () => posted.filter((p) => p.message.type === "biktrix-booking:booked");
  /** A client-side navigation (the server action's redirect), as Next does it. */
  const navigate = (path: string) => {
    const next = new URL(path, location.href);
    location.href = next.href;
    history.pushState(null, "", path);
  };
  return { posted, booked, setContact, navigate };
}

const CONFIRM = "https://kickstand-eight.vercel.app/book/m/tok123?ok=booked";
const contact = { email: "rider@example.com", phone: "+16045550123" };

describe("embed frame script: biktrix-booking:booked", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("on biktrix.ca carries email and phone, posted to that exact origin only", () => {
    for (const origin of CONTACT_ORIGINS) {
      const f = frame({ url: CONFIRM, ancestor: origin, contact });
      expect(f.booked()).toEqual([{ message: { type: "biktrix-booking:booked", email: contact.email, phone: contact.phone }, target: origin }]);
    }
  });

  it("never posts contact details with targetOrigin *", () => {
    const f = frame({ url: CONFIRM, ancestor: "https://www.biktrix.ca", contact });
    for (const p of f.posted) if ("email" in p.message || "phone" in p.message) expect(p.target).not.toBe("*");
  });

  it("a missing email or phone is null", () => {
    const f = frame({ url: CONFIRM, ancestor: "https://www.biktrix.ca", contact: { email: "", phone: "+16045550123" } });
    expect(f.booked()[0].message).toEqual({ type: "biktrix-booking:booked", email: null, phone: "+16045550123" });
  });

  it("any other host gets the bare message, as before", () => {
    for (const origin of ["https://biktrix-ca.myshopify.com", "https://admin.shopify.com", "https://evil.example"]) {
      const f = frame({ url: CONFIRM, ancestor: origin, contact });
      expect(f.booked()).toEqual([{ message: { type: "biktrix-booking:booked" }, target: "*" }]);
    }
  });

  it("without ancestorOrigins (Firefox) the referrer names the host", () => {
    const ok = frame({ url: CONFIRM, referrer: "https://www.biktrix.ca/products/x", contact });
    expect(ok.booked()).toEqual([{ message: { type: "biktrix-booking:booked", ...contact }, target: "https://www.biktrix.ca" }]);
    const other = frame({ url: CONFIRM, referrer: "https://biktrix-ca.myshopify.com/", contact });
    expect(other.booked()).toEqual([{ message: { type: "biktrix-booking:booked" }, target: "*" }]);
  });

  it("host unknown: posted to each biktrix.ca origin (the browser delivers only to the one that matches), never *", () => {
    const f = frame({ url: CONFIRM, ancestor: null, contact });
    expect(f.booked().map((p) => p.target)).toEqual([...CONTACT_ORIGINS]);
  });

  it("after the booking form's redirect, waits for the confirmation page's details", () => {
    const f = frame({ url: "https://kickstand-eight.vercel.app/book/vancouver/test-ride?date=2026-12-20&time=10:00&confirm=1", ancestor: "https://www.biktrix.ca" });
    expect(f.booked()).toEqual([]);
    f.navigate("/book/m/tok123?ok=booked&tz=America%2FVancouver");
    expect(f.booked()).toEqual([]);
    vi.advanceTimersByTime(100);
    f.setContact(contact);
    vi.advanceTimersByTime(60);
    expect(f.booked()).toEqual([{ message: { type: "biktrix-booking:booked", ...contact }, target: "https://www.biktrix.ca" }]);
    expect(f.posted.some((p) => p.message.type === "biktrix-booking:step")).toBe(true);
  });

  it("no details on the page (link not valid, booking past): the bare message after the wait", () => {
    const f = frame({ url: CONFIRM, ancestor: "https://www.biktrix.ca" });
    vi.advanceTimersByTime(CONTACT_WAIT_MS - 100);
    expect(f.booked()).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(f.booked()).toEqual([{ message: { type: "biktrix-booking:booked" }, target: "*" }]);
  });

  it("other pages send no booked message", () => {
    for (const url of ["https://kickstand-eight.vercel.app/book/m/tok123?ok=rescheduled", "https://kickstand-eight.vercel.app/book/vancouver?ok=booked"]) {
      const f = frame({ url, ancestor: "https://www.biktrix.ca", contact });
      vi.advanceTimersByTime(CONTACT_WAIT_MS * 2);
      expect(f.booked()).toEqual([]);
    }
  });

  it("does nothing outside a frame, and never logs", () => {
    const log = vi.spyOn(console, "log");
    const posted: unknown[] = [];
    const window = { postMessage: (m: unknown) => posted.push(m) } as { postMessage(m: unknown): void; parent?: unknown };
    window.parent = window;
    new Function("window", "document", "location", "history", FRAME_SIZER)(window, {}, new URL(CONFIRM), {});
    expect(posted).toEqual([]);
    expect(FRAME_SIZER).not.toMatch(/console\./);
    expect(log).not.toHaveBeenCalled();
  });
});
