import type { ReactNode } from "react";
import type { Host } from "@/lib/staff-photos";
import type { TypeDay } from "@/lib/type-slots";
import { formatTime } from "@/lib/time";
import { Avatar } from "./avatar";
import { BookingDescription } from "./booking-description";
import { BookingCalendarPicker } from "./booking-calendar-picker";

export { monthCells } from "./booking-calendar-picker";

/**
 * The booking calendar. Time labels are formatted here, on the server, and handed to the picker as text: if the
 * browser formatted them it could use older time-zone data than the server (B.C. stayed on UTC-7 in 2026) and
 * show a different time than the one being booked.
 */
export function BookingCalendar({ days, tz, ...rest }: Omit<React.ComponentProps<typeof BookingCalendarPicker>, "days"> & { days: TypeDay[]; tz: string }) {
  const labeled = days.map((d) => ({ date: d.date, slots: d.slots.map((s) => ({ time: s.time, label: formatTime(s.startsAt, tz) })) }));
  return <BookingCalendarPicker days={labeled} {...rest} />;
}

/**
 * About the appointment: who, what, how long, where. Laid out by the width of the card it sits in (which must be
 * an @container): a side panel in the wide card (@4xl), a short strip above the calendar at medium widths (@bk:
 * name on the left, length and place on the right), stacked and compact on a phone. "Biktrix" above the store's
 * name only shows when the name doesn't already say it.
 */
export function BookingInfo({ brand, title, durationMin, location, description, extra, hosts, dates }: { brand: string; title: string; durationMin: number; location: string; description?: string; extra?: ReactNode; hosts?: Host[]; dates?: string | null }) {
  return (
    <div className="flex flex-col gap-3 @bk:flex-row @bk:flex-wrap @bk:items-end @bk:justify-between @bk:gap-x-6 @4xl:flex-col @4xl:flex-nowrap @4xl:items-stretch @4xl:justify-start">
      <div className="min-w-0 space-y-1 @4xl:space-y-3">
        {!/biktrix/i.test(brand) && <p className="text-sm font-semibold uppercase tracking-widest text-accent">Biktrix</p>}
        <p className="text-sm text-muted">{brand}</p>
        {hosts && hosts.length > 0 && <HostFaces hosts={hosts} size={52} />}
        <h1 className="text-2xl font-bold leading-tight">{title}</h1>
      </div>
      <div className="min-w-0 space-y-1 @bk:max-w-[60%] @4xl:max-w-none @4xl:space-y-3">
        {dates && <p className="flex items-center gap-2 text-sm font-semibold"><CalendarIcon /> {dates}</p>}
        <p className="flex items-center gap-2 text-sm text-muted"><ClockIcon /> {durationMin} min</p>
        <p className="flex items-center gap-2 text-sm text-muted"><PlaceIcon /> {location}</p>
        {extra}
      </div>
      {description && <div className="@bk:basis-full @4xl:basis-auto @4xl:pt-2"><BookingDescription text={description} /></div>}
    </div>
  );
}

/** The people a customer might talk to: overlapping round photos (names only for screen readers and on hover). */
export function HostFaces({ hosts, size = 52 }: { hosts: Host[]; size?: number }) {
  return (
    <div className="flex -space-x-3 pt-1" role="img" aria-label={`Our team: ${hosts.map((h) => h.name).join(", ")}`}>
      {hosts.map((h) => <span key={h.id} title={h.name}><Avatar name={h.name} photo={h.photo} size={size} className="ring-2 ring-card" /></span>)}
    </div>
  );
}

function CalendarIcon() {
  return <svg aria-hidden="true" width="16" height="16" className="shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg>;
}

function ClockIcon() {
  return <svg aria-hidden="true" width="16" height="16" className="shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
}
function PlaceIcon() {
  return <svg aria-hidden="true" width="16" height="16" className="shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg>;
}
