"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A live count (docs/p12-noc.md §11): when the value changes it rolls to the new number and a "+3" or
 * "−1" chip floats up beside it, green when the change is good and red when it is bad (`upIsGood`
 * decides: ONTs online up is good, devices down up is bad). Nothing animates on the first value, and
 * with "reduce motion" the number changes at once and the chip just fades.
 */
type Delta = { id: number; value: number };
let nextId = 0;

export function LiveNumber({ value, upIsGood = true, neutral = false, format = (v: number) => v.toLocaleString("en-GB"), className = "" }: {
  value: number | null | undefined;
  upIsGood?: boolean;
  /** Changes are neither good nor bad (show the chip in a neutral colour). */
  neutral?: boolean;
  format?: (v: number) => string;
  className?: string;
}) {
  const previous = useRef<number | null>(null);
  const [shown, setShown] = useState<number | null>(value ?? null);
  const [deltas, setDeltas] = useState<Delta[]>([]);

  useEffect(() => {
    const before = previous.current;
    const after = value ?? null;
    previous.current = after;
    if (after === null || before === null || before === after) { setShown(after); return; }
    const change = after - before;
    const id = ++nextId;
    setDeltas((list) => [...list.slice(-2), { id, value: change }]);
    const clear = setTimeout(() => setDeltas((list) => list.filter((d) => d.id !== id)), 2600);
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { setShown(after); return () => clearTimeout(clear); }
    // Roll from the old number to the new one (ease-out, longer for bigger jumps, at most 1.2 s).
    const start = performance.now();
    const duration = Math.min(1200, 350 + Math.abs(change) * 40);
    let frame = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / duration);
      setShown(Math.round(before + change * (1 - Math.pow(1 - k, 3))));
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); clearTimeout(clear); setShown(after); };
  }, [value]);

  return <span className={`live-num ${className}`}>
    <span className="live-num-value">{shown === null ? "—" : format(shown)}</span>
    {deltas.map((d) => <span key={d.id} className={`live-delta ${neutral ? "neutral" : (d.value > 0) === upIsGood ? "good" : "bad"}`} aria-live="polite">
      {d.value > 0 ? `+${d.value.toLocaleString("en-GB")}` : `−${Math.abs(d.value).toLocaleString("en-GB")}`}
    </span>)}
  </span>;
}
