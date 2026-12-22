"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { headerIsStale } from "@/lib/store-cookie";
import { viewAsIsStale } from "@/lib/view-as";

/**
 * Next.js keeps the header between page changes, but the store and "View as" can change in another tab. Redraw on the
 * next page change, or when this tab is looked at again, so the header never disagrees with the page below it.
 */
export function HeaderSync({ store, stores, viewingAs }: { store: string; stores: string[]; viewingAs: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const slugs = stores.join(" ");
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return;
      if (headerIsStale(store, slugs.split(" "), document.cookie) || viewAsIsStale(viewingAs, document.cookie)) router.refresh();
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
  }, [pathname, store, slugs, viewingAs, router]);
  return null;
}
