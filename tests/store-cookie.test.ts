import { describe, expect, it } from "vitest";
import { headerIsStale } from "@/lib/store-cookie";

describe("header store vs the chosen store", () => {
  const slugs = ["calgary", "saskatoon", "vancouver"];

  it("is stale when another tab picked a different store", () => {
    expect(headerIsStale("calgary", slugs, "a=1; ks_store=saskatoon; b=2")).toBe(true);
  });

  it("is fine when they match, or nothing was picked", () => {
    expect(headerIsStale("calgary", slugs, "ks_store=calgary")).toBe(false);
    expect(headerIsStale("calgary", slugs, "")).toBe(false);
  });

  it("ignores a store that doesn't exist (the server falls back to home) and the old cookie", () => {
    expect(headerIsStale("calgary", slugs, "ks_store=gone")).toBe(false);
    expect(headerIsStale("calgary", slugs, "ks_showroom=saskatoon")).toBe(false);
  });
});
