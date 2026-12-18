import { describe, expect, it } from "vitest";
import { BIKE_MAX, cleanBike } from "@/lib/bike";

describe("cleanBike", () => {
  it("keeps plain text: whitespace collapsed, control characters dropped, capped; blank is null", () => {
    expect(cleanBike('  Juggernaut Hub Duo\t·\n17" M | 24x4  ')).toBe('Juggernaut Hub Duo · 17" M | 24x4');
    expect(cleanBike("a\u0000b")).toBe("a b");
    expect(cleanBike("x".repeat(500))).toHaveLength(BIKE_MAX);
    expect(cleanBike("   ")).toBeNull();
    expect(cleanBike(null)).toBeNull();
    expect(cleanBike(undefined)).toBeNull();
  });
});
