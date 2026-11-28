/**
 * What an interface physically is: optical, electrical (copper), or virtual
 * (VLAN, bridge, bond, tunnel…). Decided from the best evidence available:
 *
 *  1. TRANSCEIVER — MAU-MIB ifMauType (RFC 3636 / IANA-MAU-MIB dot3MauType),
 *     reported by devices that implement it. Names the actual PHY, e.g. 10GBASE-LR.
 *  2. IF_TYPE     — IF-MIB ifType: PON and 100BASE-FX are optical, VLANs,
 *     bridges, loopbacks and tunnels are virtual, DSL is electrical. Plain
 *     Ethernet (6) says nothing about the medium.
 *  3. NAME        — vendor naming: MikroTik "sfp-sfpplus1", "sfp28-1" (optical
 *     slots) and "ether1" (copper); "gpon-0/1/0"; "vlan10"…
 *
 * An SFP slot can hold a copper module (e.g. 10GBASE-T SFP+), which a name
 * cannot reveal; NOC staff can override any port (NmsInterface.mediaOverride).
 */

export type Media = "OPTICAL" | "ELECTRICAL" | "VIRTUAL" | "UNKNOWN";
export type MediaSource = "TRANSCEIVER" | "IF_TYPE" | "NAME";
export type MediaResult = { media: Media; source: MediaSource | null; detail: string | null };

/** dot3MauType = 1.3.6.1.2.1.26.4.N. Only well-established values (RFC 3636, 1–41); others are left undecided. */
export const MAU_TYPE_PREFIX = "1.3.6.1.2.1.26.4.";
const MAU: Record<number, [string, Media | null]> = {
  1: ["AUI", "ELECTRICAL"], 2: ["10BASE5", "ELECTRICAL"], 3: ["FOIRL", "OPTICAL"], 4: ["10BASE2", "ELECTRICAL"],
  5: ["10BASE-T", "ELECTRICAL"], 6: ["10BASE-FP", "OPTICAL"], 7: ["10BASE-FB", "OPTICAL"], 8: ["10BASE-FL", "OPTICAL"],
  10: ["10BASE-T", "ELECTRICAL"], 11: ["10BASE-T", "ELECTRICAL"], 12: ["10BASE-FL", "OPTICAL"], 13: ["10BASE-FL", "OPTICAL"],
  14: ["100BASE-T4", "ELECTRICAL"], 15: ["100BASE-TX", "ELECTRICAL"], 16: ["100BASE-TX", "ELECTRICAL"],
  17: ["100BASE-FX", "OPTICAL"], 18: ["100BASE-FX", "OPTICAL"], 19: ["100BASE-T2", "ELECTRICAL"], 20: ["100BASE-T2", "ELECTRICAL"],
  // 1000BASE-X and 10GBASE-X/R/W name the coding, not the medium (SFP fibre or direct-attach copper).
  21: ["1000BASE-X", null], 22: ["1000BASE-X", null],
  23: ["1000BASE-LX", "OPTICAL"], 24: ["1000BASE-LX", "OPTICAL"], 25: ["1000BASE-SX", "OPTICAL"], 26: ["1000BASE-SX", "OPTICAL"],
  27: ["1000BASE-CX", "ELECTRICAL"], 28: ["1000BASE-CX", "ELECTRICAL"], 29: ["1000BASE-T", "ELECTRICAL"], 30: ["1000BASE-T", "ELECTRICAL"],
  31: ["10GBASE-X", null], 32: ["10GBASE-LX4", "OPTICAL"], 33: ["10GBASE-R", null], 34: ["10GBASE-ER", "OPTICAL"],
  35: ["10GBASE-LR", "OPTICAL"], 36: ["10GBASE-SR", "OPTICAL"], 37: ["10GBASE-W", null], 38: ["10GBASE-EW", "OPTICAL"],
  39: ["10GBASE-LW", "OPTICAL"], 40: ["10GBASE-SW", "OPTICAL"], 41: ["10GBASE-CX4", "ELECTRICAL"],
};

/** IANAifType values that decide the medium on their own. */
const IF_TYPE: Record<number, [Media, string]> = {
  15: ["OPTICAL", "FDDI"], 69: ["OPTICAL", "100BASE-FX"], 250: ["OPTICAL", "GPON"],
  94: ["ELECTRICAL", "ADSL"], 97: ["ELECTRICAL", "VDSL"], 251: ["ELECTRICAL", "VDSL2"],
  23: ["VIRTUAL", "PPP"], 24: ["VIRTUAL", "Loopback"], 53: ["VIRTUAL", "Virtual"], 131: ["VIRTUAL", "Tunnel"],
  135: ["VIRTUAL", "VLAN"], 136: ["VIRTUAL", "VLAN"], 150: ["VIRTUAL", "MPLS tunnel"], 161: ["VIRTUAL", "Link aggregation"],
  166: ["VIRTUAL", "MPLS"], 209: ["VIRTUAL", "Bridge"],
};

const NAME_RULES: Array<[RegExp, Media, string]> = [
  // A customer's ONU listed as its own interface by the OLT (VSOL: "GPON01ONU16 IFB232-…"): an ONT, not a port.
  // ONTs are watched by the ONT and PON checks, so a customer switching off is not a port-down alarm.
  [/^(xgs-?pon|xg-?pon|gpon|epon)\d+onu\d+/i, "VIRTUAL", "ONT on a PON port"],
  [/^(vlan|bridge|br[-\d]|lo\d*$|loopback|bond|lag|port-?channel|po\d|tun|gre|eoip|ipip|vrrp|wg\d|wireguard|pppoe|l2tp|ovpn|sstp|vxlan|veth|docker|null)/i, "VIRTUAL", "Virtual interface"],
  [/(^|[^a-z])(xgs-?pon|xg-?pon|gpon|epon|xpon|pon)([^a-z]|$)/i, "OPTICAL", "PON port"],
  [/(^|[^a-z])(q?sfp(28|56|dd|\+|plus)?|xfp|cfp\d?|osfp)([^a-z]|$)/i, "OPTICAL", "SFP slot"],
  [/fib(er|re)|optic/i, "OPTICAL", "Fibre port"],
  [/^ether\d|copper|rj-?45|utp/i, "ELECTRICAL", "Copper port"],
];

export function mauTypeDetail(mauTypeOid: string | null | undefined): { name: string; media: Media | null } | null {
  if (!mauTypeOid?.startsWith(MAU_TYPE_PREFIX)) return null;
  const entry = MAU[Number(mauTypeOid.slice(MAU_TYPE_PREFIX.length))];
  return entry ? { name: entry[0], media: entry[1] } : null;
}

export function classifyMedia(input: { ifType: number | null; name: string; mauTypeOid?: string | null }): MediaResult {
  const mau = mauTypeDetail(input.mauTypeOid);
  if (mau?.media) return { media: mau.media, source: "TRANSCEIVER", detail: mau.name };
  if (input.ifType !== null && IF_TYPE[input.ifType]) {
    const [media, detail] = IF_TYPE[input.ifType];
    return { media, source: "IF_TYPE", detail };
  }
  for (const [pattern, media, detail] of NAME_RULES) {
    if (pattern.test(input.name)) return { media, source: "NAME", detail: mau ? `${detail} · ${mau.name}` : detail };
  }
  // A known but medium-neutral transceiver type (1000BASE-X…) is still worth showing.
  return { media: "UNKNOWN", source: mau ? "TRANSCEIVER" : null, detail: mau?.name ?? null };
}
