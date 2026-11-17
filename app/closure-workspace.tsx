"use client";
import { useEffect, useState } from "react";

type Closure = { id: string; code: string; name: string; status: string; properties: unknown };

export function ClosureWorkspace() {
  const [items, setItems] = useState<Closure[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    fetch("/api/closures").then((r) => r.json()).then((d) => { setItems(Array.isArray(d) ? d : []); setLoading(false); });
  }, []);
  if (loading) return <div>Loading closures…</div>;
  return (
    <div className="space-y-2">
      <h2 className="text-lg font-semibold">Closure Tracking</h2>
      <table className="w-full text-sm">
        <thead><tr><th>Code</th><th>Name</th><th>Status</th><th>Utilization</th></tr></thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.id}><td>{c.code}</td><td>{c.name}</td><td>{c.status}</td><td>—</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}