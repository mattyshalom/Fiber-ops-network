import type { Metadata } from "next";
import { NocWall } from "@/app/noc-wall";

/** A wall TV's NOC wall (docs/p11-modules.md §15): no sign-in, read-only, nothing else reachable. */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "NOC wall", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function WallDisplay({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const safe = /^[A-Za-z0-9_-]{20,64}$/.test(token) ? token : "invalid";
  return <NocWall canNote={false} display source={`/api/wall-display/${safe}`} />;
}
