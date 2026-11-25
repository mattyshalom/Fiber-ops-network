/**
 * What an incident is about, for lists and labels (docs/p11-modules.md §6): its map asset, else the
 * monitored device, else its customer(s). Safe to use in the browser.
 */
type Source = {
  asset?: { code: string; name?: string } | null;
  device?: { name: string } | null;
  customers?: Array<{ customer: { accountRef: string; name?: string } }>;
};

/** Short reference: asset code, device name, or the first customer's account. */
export function incidentRef(i: Source): string {
  return i.asset?.code ?? i.device?.name ?? i.customers?.[0]?.customer.accountRef ?? "Customer";
}

/** Longer description of the place: asset name, "Monitored device", or the customer's name. */
export function incidentPlace(i: Source): string {
  if (i.asset) return i.asset.name ?? i.asset.code;
  if (i.device) return "Monitored device";
  const c = i.customers?.[0]?.customer;
  return c ? (c.name ?? c.accountRef) + ((i.customers?.length ?? 0) > 1 ? ` +${i.customers!.length - 1}` : "") : "Customer incident";
}

/** "REF · title" as used in audit labels and notifications. */
export const incidentLabel = (i: Source & { title: string }) => `${incidentRef(i)} · ${i.title}`;
