"use client";

import { useEffect } from "react";
import Link from "next/link";
import { LogOut } from "lucide-react";
import { JobsWorkspace } from "@/app/jobs-workspace";
import { signOutHere } from "@/lib/jobs/sign-out";

/**
 * The /field page on the phone. In production it installs a small service worker (public/field-sw.js)
 * that keeps this page and its scripts, so it opens with no signal; the jobs themselves come from
 * the phone's saved copy. `data-field-shell` tells the service worker this is the signed-in page
 * (the sign-in page is never kept).
 */
export function FieldApp({ name, organization, blocked }: { name: string; organization: string; blocked: string | null }) {
  useEffect(() => {
    if (blocked || process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    void (async () => {
      try {
        await navigator.serviceWorker.register("/field-sw.js", { scope: "/field" });
        const reg = await navigator.serviceWorker.ready;
        // The scripts, styles and fonts this page loaded before the service worker was running.
        const urls = performance.getEntriesByType("resource").map((e) => e.name)
          .filter((u) => { try { const x = new URL(u); return x.origin === location.origin && x.pathname.startsWith("/_next/static/"); } catch { return false; } });
        reg.active?.postMessage({ type: "keep", urls });
      } catch { /* the page still works online */ }
    })();
  }, [blocked]);

  return <main className="field-shell" data-field-shell="1">
    <header className="field-top">
      <div><strong>{organization || "FiberOps"}</strong><small>{name}</small></div>
      <nav><Link className="text-action" href="/">Full app</Link>
        <button type="button" className="icon-button small" aria-label="Sign out" title="Sign out" onClick={() => void signOutHere()}><LogOut size={15} /></button></nav>
    </header>
    {blocked ? <div className="ops-empty">{blocked} <Link href="/">Open the full app</Link>.</div> : <JobsWorkspace />}
  </main>;
}
