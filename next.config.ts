import type { NextConfig } from "next";

const production = process.env.NODE_ENV === "production";

/**
 * Browser security headers for every page and API answer (2026-12-01).
 *
 * Content-Security-Policy:
 *   - scripts and styles from this site only; 'unsafe-inline' is still needed because Next.js puts
 *     small inline scripts in each page (a per-request nonce would make every page dynamic) and the
 *     brand colour is an inline <style>. Development adds 'unsafe-eval' and ws: for hot reload;
 *   - connect-src https:: map tiles (OpenStreetMap, Esri satellite, or NEXT_PUBLIC_BASEMAP_STYLE_URL)
 *     and place search are fetched by the map from other https sites; plain http is refused;
 *   - worker-src blob:: the map draws in a worker it starts from a blob; 'self' for the /field service worker;
 *   - frame-ancestors 'self': no other site can show FiberOps in a frame (clickjacking);
 *   - object-src 'none', base-uri 'self', form-action 'self'.
 * Files people uploaded keep their own stricter policy (sandbox) set on their answers.
 * Strict-Transport-Security only in production, where the app is served over HTTPS.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${production ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https:${production ? "" : " ws: wss:"}`,
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  ...(production ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Location: the map's "where am I", surveys and the join form; camera: job photos (file picker). Nothing else.
  { key: "Permissions-Policy", value: "geolocation=(self), camera=(self), microphone=(), payment=(), usb=(), interest-cohort=()" },
  ...(production ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The production image runs the compiled server (.next/standalone/server.js) with no source code
  // in it (Dockerfile). `next dev` and `next start` are not affected.
  output: "standalone",
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
