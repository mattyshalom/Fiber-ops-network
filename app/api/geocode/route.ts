import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";

const endpoint = process.env.GEOCODER_URL || "https://nominatim.openstreetmap.org/search";
const minIntervalMs = 1100;
let lastRequestAt = 0;

type NominatimResult = {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  boundingbox?: [string, string, string, string];
};

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  const query = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (query.length < 3 || query.length > 200) {
    return NextResponse.json({ error: "Enter between 3 and 200 characters." }, { status: 400 });
  }

  // The public Nominatim service allows at most one request per second.
  const now = Date.now();
  if (now - lastRequestAt < minIntervalMs) {
    return NextResponse.json({ error: "Searching too quickly. Wait a moment and try again." }, { status: 429 });
  }
  lastRequestAt = now;

  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "5");

  try {
    const upstream = await fetch(url, {
      headers: { "User-Agent": "ThinkNet-FiberOps/0.1 (local development)", Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!upstream.ok) {
      return NextResponse.json({ error: "The address search service is unavailable." }, { status: 502 });
    }
    const results = (await upstream.json()) as NominatimResult[];
    return NextResponse.json(
      results.map((result) => ({
        id: String(result.place_id),
        label: result.display_name,
        latitude: Number(result.lat),
        longitude: Number(result.lon),
        bounds: result.boundingbox?.map(Number) ?? null,
      })),
    );
  } catch {
    return NextResponse.json({ error: "The address search service did not respond." }, { status: 504 });
  }
}
