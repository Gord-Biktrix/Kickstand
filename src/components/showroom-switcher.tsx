"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { headerIsStale } from "@/lib/store-cookie";

/**
 * Header store picker. A plain GET form to /app/switch (a route handler that sets the cookie and
 * redirects), submitted on change — a full navigation on purpose, so every server component re-reads
 * the cookie. The store can also change in another tab; the header then redraws on the next page change or when
 * this tab is looked at again, so it never names a different store than the page below it.
 */
export function ShowroomSwitcher({ current, options, manageHref, onDark = false }: { current: string; options: { slug: string; name: string }[]; manageHref?: string; onDark?: boolean }) {
  const pathname = usePathname() || "/app";
  const router = useRouter();
  const slugs = options.map((o) => o.slug).join(" ");
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible" && headerIsStale(current, slugs.split(" "), document.cookie)) router.refresh();
    };
    check();
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check); // Back can restore a page from before the switch
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [pathname, current, slugs, router]);
  return (
    <form action="/app/switch" method="get" className="flex items-center">
      <input type="hidden" name="next" value={pathname} />
      <select
        key={current} // uncontrolled: start over when the store changes, or it keeps showing the old one
        name="showroom"
        aria-label="Showroom"
        className={onDark ? "h-8 w-auto rounded-md border border-chrome-line bg-chrome-2 px-2 py-0 text-sm font-medium text-white focus:outline-2 focus:outline-offset-1 focus:outline-action" : "input h-8 w-auto py-0 text-sm"}
        defaultValue={current}
        onChange={(e) => {
          if (e.currentTarget.value === "__manage" && manageHref) {
            e.currentTarget.value = current;
            router.push(manageHref);
            return;
          }
          e.currentTarget.form?.requestSubmit();
        }}
      >
        {options.map((o) => (
          <option key={o.slug} value={o.slug}>{o.name}</option>
        ))}
        {manageHref && <option value="__manage">{options.length > 1 ? "Manage stores…" : "Add a store…"}</option>}
      </select>
    </form>
  );
}
