import { NextResponse, type NextRequest } from "next/server";

/**
 * Stamp each API request with its path so requireSession() can check that the
 * route's module is on for the caller's organization (docs/p11-modules.md §5).
 * Any x-fo-path sent by the client is overwritten.
 */
export function middleware(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set("x-fo-path", request.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: "/api/:path*" };
