/**
 * MikroTik creates an interface for every connected PPPoE / L2TP / SSTP / OpenVPN / PPTP session
 * (shown as "<pppoe-username>") and removes it when the session ends. They are customer sessions,
 * not ports: thousands of them churn all day, so the poller does not store or poll them.
 */
const SESSION = /^<(pppoe|l2tp|sstp|ovpn|pptp)-/i;

export function isSessionInterface(name: string | null | undefined): boolean {
  return !!name && SESSION.test(name.trim());
}

/** Prisma filter for stored session interfaces that nothing uses (safe to remove). */
export const unusedSessionInterfaces = {
  monitored: false,
  customerId: null,
  fiberEndpointId: null,
  extraFibres: { none: {} },
  OR: ["<pppoe-", "<l2tp-", "<sstp-", "<ovpn-", "<pptp-"].map((prefix) => ({ name: { startsWith: prefix, mode: "insensitive" as const } })),
};
