/**
 * The bike a website visitor was looking at when they opened the booking calendar (the embed's data-bike, or
 * BiktrixBooking.open(store, type, { bike })), e.g. "Juggernaut Hub Duo Step-Thru 2 · 17\" M | 24x4". Shown to staff
 * on the booking, in Slack and in Klaviyo, so the showroom can have that bike ready for the test ride. Plain text:
 * whitespace collapsed, control characters removed, at most BIKE_MAX characters; blank → null.
 */
export const BIKE_MAX = 160;

export function cleanBike(v: string | null | undefined): string | null {
  const s = (v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, BIKE_MAX).trim() : null;
}
