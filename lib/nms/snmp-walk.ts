import snmp from "net-snmp";
import type { openSession } from "@/lib/nms/snmp";

/**
 * Walking an SNMP subtree with GetBulk, safely: it stops at the end of the
 * subtree, at the end of the device's data (endOfMibView), or if the device
 * stops moving forward (net-snmp's own walk can loop forever on an empty
 * subtree). A timeout keeps what was read and reports the walk as incomplete.
 */

export type Session = ReturnType<typeof openSession>;
export type Varbind = { oid: string; type: number; value: unknown };

/** Numeric OID order: -1, 0 or 1. */
export function compareOid(a: string, b: string) {
  const x = a.split(".").map(Number); const y = b.split(".").map(Number);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

function bulk(session: Session, oid: string, maxRepetitions: number) {
  return new Promise<Varbind[]>((resolve, reject) => {
    session.getBulk([oid], 0, maxRepetitions, (error: Error | null, varbinds?: unknown[]) => {
      if (error) return reject(error);
      const rows = varbinds?.[0];
      resolve((Array.isArray(rows) ? rows : varbinds ?? []) as Varbind[]);
    });
  });
}

/**
 * Walk `root`, calling `onRow` for each value. Returns how many rows were read and
 * whether the walk reached the end (false after a timeout or error: partial data).
 */
export async function walkSubtree(session: Session, root: string, onRow: (vb: Varbind) => void, options: { maxRepetitions?: number; maxRows?: number } = {}) {
  const maxRows = options.maxRows ?? 500_000;
  let current = root; let rows = 0;
  try {
    for (;;) {
      const batch = await bulk(session, current, options.maxRepetitions ?? 20);
      let moved = false; let stop = batch.length === 0;
      for (const vb of batch) {
        if (snmp.isVarbindError(vb as never) || !vb.oid.startsWith(`${root}.`) || compareOid(vb.oid, current) <= 0) { stop = true; break; }
        onRow(vb); rows++; current = vb.oid; moved = true;
        if (rows >= maxRows) return { rows, complete: false, error: "too many rows" as string | null };
      }
      if (stop || !moved) return { rows, complete: true, error: null as string | null };
    }
  } catch (error) {
    return { rows, complete: false, error: error instanceof Error ? error.message : String(error) };
  }
}
