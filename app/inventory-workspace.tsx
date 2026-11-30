"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, Archive, ArchiveRestore, ArrowDownToLine, ArrowLeftRight, ArrowUpRight, Boxes, CircleHelp, ClipboardList, FileSpreadsheet, PackagePlus, Pencil, Plus, RefreshCw, Trash2, Truck, Warehouse, X } from "lucide-react";

type Balance = { quantity: string; reservedQuantity: string; availableQuantity: string; location: { id: string; code: string; name: string } };
type InventoryItem = {
  id: string; sku: string; name: string; category: string; unit: string; description: string | null;
  serialized: boolean; trackLot: boolean; reorderLevel: string; isActive: boolean; balances: Balance[];
  unitCostKobo?: number | null; warrantyMonths?: number | null; supplierId?: string | null; supplier?: { id: string; name: string } | null;
};
type Supplier = { id: string; name: string; contactName: string | null; phone: string | null; email: string | null; notes: string | null; isActive: boolean };
type Location = { id: string; code: string; name: string; type: string; isActive: boolean; popAsset: { id: string; code: string; name: string } | null; assignedUser?: { id: string; displayName: string } | null };
type Pop = { id: string; code: string; name: string };
type Reference = { id: string; title?: string; name?: string; code?: string; status?: string; asset?: { code: string } | null; device?: { name: string } | null };
type Movement = {
  id: string; type: string; quantity: string; serialNumber: string | null; lotCode: string | null; notes: string | null; createdAt: string;
  item: { sku: string; name: string; unit: string }; fromLocation: { code: string; name: string } | null;
  toLocation: { code: string; name: string } | null; actor: { displayName: string } | null;
  incident: { title: string } | null; survey: { title: string } | null; project: { code: string; name: string } | null;
};
type Reservation = {
  id: string; quantity: string; serialNumber: string | null; lotCode: string | null; createdAt: string;
  item: { sku: string; name: string; unit: string }; location: { code: string; name: string };
  reservedBy: { displayName: string }; incident: { title: string } | null; survey: { title: string } | null; project: { code: string; name: string } | null;
};
type InventoryData = {
  canManage: boolean; canIssue: boolean; items: InventoryItem[]; locations: Location[]; movements: Movement[];
  reservations: Reservation[]; projects: Reference[]; incidents: Reference[]; surveys: Reference[]; pops: Pop[];
  suppliers?: Supplier[];
};
type MovementMode = "RECEIPT" | "TRANSFER" | "ISSUE" | "RETURN" | "ADJUSTMENT" | "RESERVE";

const movementLabels: Record<string, string> = {
  RECEIPT: "Receipt", TRANSFER: "Transfer", ISSUE: "Issue", RETURN: "Return", ADJUSTMENT: "Adjustment",
};
const locationTypes = ["WAREHOUSE", "FIELD_STORE", "POP", "OTHER"];
const numberValue = (value: string) => Number(value || 0);
const dateLabel = (value: string) => new Date(value).toLocaleString();

export function InventoryWorkspace() {
  const [data, setData] = useState<InventoryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<InventoryItem | null>(null);
  const [editingLocation, setEditingLocation] = useState<Location | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<MovementMode>("RECEIPT");
  const [selectedItemId, setSelectedItemId] = useState("");
  const [locationType, setLocationType] = useState("WAREHOUSE");
  const [adjustmentDirection, setAdjustmentDirection] = useState("INCREASE");
  const [quantity, setQuantity] = useState("");

  const reload = useCallback(async () => {
    const response = await fetch("/api/inventory");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Unable to load inventory.");
    setData(result);
    setSelectedItemId((current) => result.items.some((item: InventoryItem) => item.id === current)
      ? current
      : result.items.find((item: InventoryItem) => item.isActive)?.id ?? "");
  }, []);

  useEffect(() => {
    reload().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to load inventory."))
      .finally(() => setLoading(false));
  }, [reload]);

  const activeItems = useMemo(() => data?.items.filter((item) => item.isActive) ?? [], [data]);
  const activeLocations = useMemo(() => data?.locations.filter((location) => location.isActive) ?? [], [data]);
  const selectedItem = activeItems.find((item) => item.id === selectedItemId);
  // Why a stock action would be refused, said before it is sent.
  const selectedOnHand = selectedItem ? selectedItem.balances.reduce((n, b) => n + numberValue(b.availableQuantity), 0) : 0;
  const stockHints = [
    selectedItem && mode !== "RECEIPT" && mode !== "RETURN" && selectedOnHand <= 0 ? `No ${selectedItem.name} is in stock yet: record a Receipt into a location first.` : null,
    mode === "TRANSFER" && activeLocations.length < 2 ? "A transfer needs two locations: add your main store (e.g. a warehouse) under \"Add stock location\", receive stock there, then transfer it to the PoP." : null,
    selectedItem?.serialized ? "This item is serialized: each action moves one unit and needs its serial number. If it is cable or another bulk material, untick Serialized with Edit (possible until stock has moved)." : null,
    selectedItem?.trackLot ? "This item is lot-tracked: every action needs its lot / batch code." : null,
    mode === "ISSUE" ? "Issue takes stock out to a job: link the project, incident or survey below so it is accounted to it." : null,
  ].filter((h): h is string => !!h);
  const stockTotals = useMemo(() => (data?.items ?? []).map((item) => {
    const quantity = item.balances.reduce((total, balance) => total + numberValue(balance.quantity), 0);
    const reserved = item.balances.reduce((total, balance) => total + numberValue(balance.reservedQuantity), 0);
    const available = item.balances.reduce((total, balance) => total + numberValue(balance.availableQuantity), 0);
    return { item, quantity, reserved, available, low: numberValue(item.reorderLevel) > 0 && available <= numberValue(item.reorderLevel) };
  }), [data]);
  const lowStockCount = stockTotals.filter(({ low }) => low).length;
  const totalUnits = stockTotals.reduce((total, entry) => total + entry.quantity, 0);

  const [restocking, setRestocking] = useState(false);

  async function post(payload: Record<string, unknown>, successMessage: string) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Inventory update failed.");
      await reload();
      setNotice(successMessage);
      window.setTimeout(() => setNotice(""), 3500);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Inventory update failed.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function createItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const saved = await post({
      action: "CREATE_ITEM",
      sku: form.get("sku"),
      name: form.get("name"),
      category: form.get("category"),
      unit: form.get("unit"),
      description: form.get("description"),
      serialized: form.get("serialized") === "on",
      trackLot: form.get("trackLot") === "on",
      reorderLevel: form.get("reorderLevel") || "0",
      ...(Number(form.get("openingQuantity")) > 0 ? { openingQuantity: String(form.get("openingQuantity")), openingLocationId: String(form.get("openingLocationId") || "") || undefined, openingLotCode: String(form.get("openingLotCode") || "").trim() || undefined } : {}),
    }, Number(form.get("openingQuantity")) > 0 ? "Inventory item created with its opening stock." : "Inventory item created. Record a Receipt to add its stock.");
    if (saved) formElement.reset();
  }

  async function createLocation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const saved = await post({
      action: "CREATE_LOCATION",
      code: form.get("code"),
      name: form.get("name"),
      type: form.get("type"),
      popAssetId: form.get("popAssetId") || null,
    }, "Stock location created.");
    if (saved) formElement.reset();
  }

  async function createStockAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const item = activeItems.find((entry) => entry.id === form.get("itemId"));
    if (!item) {
      setError("Select an active inventory item.");
      return;
    }
    const type = String(form.get("mode")) as MovementMode;
    const quantity = item.serialized ? "1" : String(form.get("quantity") || "");
    const refs = {
      incidentId: String(form.get("incidentId") || "") || null,
      surveyId: String(form.get("surveyId") || "") || null,
      projectId: String(form.get("projectId") || "") || null,
      serialNumber: String(form.get("serialNumber") || "").trim() || null,
      lotCode: String(form.get("lotCode") || "").trim() || null,
      notes: String(form.get("notes") || "").trim() || null,
      ...(type === "RECEIPT" ? {
        supplierId: String(form.get("supplierId") || "") || null,
        purchaseRef: String(form.get("purchaseRef") || "").trim() || null,
        unitCostKobo: form.get("unitCost") ? Math.round(Number(form.get("unitCost")) * 100) : null,
      } : {}),
    };
    const payload = type === "RESERVE"
      ? {
        action: "RESERVE",
        itemId: item.id,
        locationId: form.get("locationId"),
        quantity,
        ...refs,
      }
      : {
        action: "MOVEMENT",
        itemId: item.id,
        type,
        quantity,
        fromLocationId: type === "TRANSFER" || type === "ISSUE" || type === "ADJUSTMENT" && form.get("adjustmentDirection") === "DECREASE"
          ? form.get("fromLocationId") : null,
        toLocationId: type === "RECEIPT" || type === "RETURN" || type === "TRANSFER" || type === "ADJUSTMENT" && form.get("adjustmentDirection") === "INCREASE"
          ? form.get("toLocationId") : null,
        ...refs,
      };
    const label = type === "RESERVE" ? "Stock reserved." : `${movementLabels[type]} recorded.`;
    const saved = await post(payload, label);
    if (saved) {
      formElement.reset();
      setSelectedItemId(item.id);
      setQuantity(item.serialized ? "1" : "");
    }
  }

  async function handleReservation(reservationId: string, operation: "ISSUE" | "RELEASE") {
    const success = await post({ action: "RESERVATION_ACTION", reservationId, operation },
      operation === "ISSUE" ? "Reserved stock issued." : "Reservation released.");
    if (success) setError("");
  }

  const manager = data?.canManage ?? false;
  const isReserve = mode === "RESERVE";
  const showSource = mode === "TRANSFER" || mode === "ISSUE" || mode === "ADJUSTMENT" && adjustmentDirection === "DECREASE";
  const showDestination = mode === "RECEIPT" || mode === "RETURN" || mode === "TRANSFER" || mode === "ADJUSTMENT" && adjustmentDirection === "INCREASE";
  const optionsForMode: MovementMode[] = manager
    ? ["RECEIPT", "TRANSFER", "ISSUE", "RETURN", "ADJUSTMENT", "RESERVE"]
    : ["ISSUE", "RETURN", "RESERVE"];

  return <div className="inventory-page">
    <div className="section-heading">
      <div><span className="eyebrow">MATERIALS & EQUIPMENT</span><h1>Inventory</h1><p>Track bulk materials, serialized equipment, reservations, and auditable stock movements.</p></div>
      <div className="health-actions">
        <a className="soft-button" href="/api/inventory/export" title="Stock, value, serials and warranty, movements and suppliers"><FileSpreadsheet size={14} /> Export to Excel</a>
        <button className="soft-button" type="button" onClick={() => { setLoading(true); reload().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to load inventory.")).finally(() => setLoading(false)); }} disabled={loading}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>
    </div>
    {error && <div className="error-banner" role="alert"><AlertTriangle size={15} />{error}<button type="button" onClick={() => setError("")}>Dismiss</button></div>}
    {notice && <div className="inventory-notice" role="status">{notice}</div>}
    <div className="inventory-summary">
      <div className="summary-card"><span>CATALOG ITEMS</span><strong>{data?.items.length ?? "—"}</strong><small>Active and archived inventory</small></div>
      <div className="summary-card"><span>ON-HAND UNITS</span><strong>{totalUnits.toLocaleString()}</strong><small>All tracked stock locations</small></div>
      <div className="summary-card"><span>LOW STOCK</span><strong className={lowStockCount ? "inventory-warning-value" : ""}>{lowStockCount}</strong><small>At or below reorder level</small></div>
      <div className="summary-card"><span>OPEN RESERVATIONS</span><strong>{data?.reservations.length ?? "—"}</strong><small>Held for field or project work</small></div>
    </div>

    <LowStockAlerts canManage={manager} />
    {manager && <SuppliersPanel suppliers={data?.suppliers ?? []} onChanged={reload} />}
    {manager && <section className="panel inventory-restock-cta">
      <div className="panel-heading"><div className="mini-icon green"><PackagePlus size={17} /></div><div><h2>Receive a delivery</h2><p>Restock in one go: every item you already stock is listed, just type how much arrived. Add any new item in the same place.</p></div>
        <button type="button" className="primary-button" disabled={!activeLocations.length} onClick={() => setRestocking(true)}><PackagePlus size={15} /> Restock</button></div>
      {!activeLocations.length && <p className="subtle-note">Add a stock location first.</p>}
    </section>}
    {restocking && data && <RestockModal items={activeItems} locations={activeLocations} suppliers={(data.suppliers ?? []).filter((s) => s.isActive)} onClose={() => setRestocking(false)}
      onDone={async (message) => { setRestocking(false); await reload(); setNotice(message); window.setTimeout(() => setNotice(""), 5000); }} />}

    {manager && <div className="inventory-admin-grid">
      <section className="panel inventory-form-panel">
        <div className="panel-heading"><div className="mini-icon blue"><Boxes size={17} /></div><div><h2>Add catalog item</h2><p>Define bulk stock or serialized equipment.</p></div></div>
        <form className="inventory-form" onSubmit={createItem}>
          <div className="form-row"><div><label className="field-label" htmlFor="inventory-sku">SKU / identifier</label><input id="inventory-sku" name="sku" className="text-input" required maxLength={40} /></div><div><label className="field-label" htmlFor="inventory-name">Item name</label><input id="inventory-name" name="name" className="text-input" required minLength={2} maxLength={120} /></div></div>
          <div className="form-row"><div><label className="field-label" htmlFor="inventory-category">Category</label><input id="inventory-category" name="category" className="text-input" placeholder="Fiber, electronics…" required maxLength={60} /></div><div><label className="field-label" htmlFor="inventory-unit">Unit of measure</label><input id="inventory-unit" name="unit" className="text-input" placeholder="m, pcs, roll, box" required maxLength={20} pattern="[^0-9].*" title="The unit (m, pcs…), not the quantity: record the quantity as opening stock below" /></div></div>
          <div className="form-row"><div><label className="field-label" htmlFor="inventory-reorder">Reorder level</label><input id="inventory-reorder" name="reorderLevel" className="text-input" type="number" min="0" step="0.001" defaultValue="0" /></div><div><label className="field-label" htmlFor="inventory-description">Description</label><input id="inventory-description" name="description" className="text-input" maxLength={2000} /></div></div>
          <div className="inventory-checkbox-row"><label title="Only for equipment with its own serial number (ONTs, routers, OLT cards): each unit is received and moved one at a time"><input type="checkbox" name="serialized" /> Serialized equipment</label><label title="Every stock action then needs a lot / batch code"><input type="checkbox" name="trackLot" /> Track lot / batch</label></div>
          <p className="table-secondary">Cable, closures, FAT/FDT boxes and racks are usually <strong>bulk</strong>: leave both unticked. Serialized items move one unit at a time with a serial number.</p>
          <fieldset className="inventory-opening"><legend className="field-label">Opening stock (optional, bulk items)</legend>
            <div className="form-row"><div><label className="field-label" htmlFor="inventory-opening-qty">Quantity</label><input id="inventory-opening-qty" name="openingQuantity" className="text-input" type="number" min="0" step="0.001" placeholder="e.g. 3000" /></div>
              <div><label className="field-label" htmlFor="inventory-opening-location">Received at</label><select id="inventory-opening-location" name="openingLocationId" className="select-input" defaultValue=""><option value="">Choose location</option>{activeLocations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}</select></div></div>
            <div><label className="field-label" htmlFor="inventory-opening-lot">Lot / batch code (only if lot-tracked)</label><input id="inventory-opening-lot" name="openingLotCode" className="text-input" maxLength={100} /></div>
          </fieldset>
          <button className="primary-button" type="submit" disabled={saving}><Plus size={14} /> Create item</button>
        </form>
      </section>
      <section className="panel inventory-form-panel">
        <div className="panel-heading"><div className="mini-icon blue"><Warehouse size={17} /></div><div><h2>Add stock location</h2><p>Organize warehouses, field stores, and PoPs.</p></div></div>
        <form className="inventory-form" onSubmit={createLocation}>
          <div className="form-row"><div><label className="field-label" htmlFor="inventory-location-code">Location code</label><input id="inventory-location-code" name="code" className="text-input" required maxLength={32} /></div><div><label className="field-label" htmlFor="inventory-location-name">Location name</label><input id="inventory-location-name" name="name" className="text-input" required minLength={2} maxLength={120} /></div></div>
          <label className="field-label" htmlFor="inventory-location-type">Location type</label>
          <select id="inventory-location-type" name="type" className="select-input" value={locationType} onChange={(event) => setLocationType(event.target.value)}>{locationTypes.map((type) => <option key={type} value={type}>{type.replaceAll("_", " ")}</option>)}</select>
          {locationType === "POP" && <><label className="field-label" htmlFor="inventory-location-pop">Linked PoP</label><select id="inventory-location-pop" name="popAssetId" className="select-input" required defaultValue=""><option value="">Select PoP</option>{data?.pops.map((pop) => <option key={pop.id} value={pop.id}>{pop.code} · {pop.name}</option>)}</select></>}
          <div className="inventory-form-spacer" />
          <button className="primary-button" type="submit" disabled={saving}><Plus size={14} /> Create location</button>
        </form>
      </section>
    </div>}

    <section className="panel inventory-action-panel">
      <div className="panel-heading"><div className="mini-icon blue"><ArrowLeftRight size={17} /></div><div><h2>{manager ? "Record stock action" : "Request or record stock"}</h2><p>Every operation updates the stock ledger and is recorded in the audit history.</p></div></div>
      {!data?.canIssue && !manager
        ? <div className="empty-state">Your role can view stock but cannot issue, reserve, or return inventory.</div>
        : <form className="inventory-form stock-action-form" onSubmit={createStockAction}>
          <div className="form-row inventory-action-primary-row">
            <div><label className="field-label" htmlFor="stock-action-mode">Action</label><select id="stock-action-mode" name="mode" className="select-input" value={mode} onChange={(event) => setMode(event.target.value as MovementMode)}>{optionsForMode.map((option) => <option key={option} value={option}>{option === "RESERVE" ? "Reserve stock" : movementLabels[option]}</option>)}</select></div>
            <div><label className="field-label" htmlFor="stock-action-item">Item</label><select id="stock-action-item" name="itemId" className="select-input" value={selectedItemId} onChange={(event) => {
              const nextId = event.target.value;
              setSelectedItemId(nextId);
              setQuantity(activeItems.find((item) => item.id === nextId)?.serialized ? "1" : "");
            }} required><option value="">Select item</option>{activeItems.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}</select></div>
            <div><label className="field-label" htmlFor="stock-action-quantity">Quantity {selectedItem ? `(${selectedItem.unit})` : ""}</label><input id="stock-action-quantity" name="quantity" className="text-input" type="number" min="0.001" step="0.001" required disabled={selectedItem?.serialized} value={selectedItem?.serialized ? "1" : quantity} onChange={(event) => setQuantity(event.target.value)} /></div>
            {showSource && <div><label className="field-label" htmlFor="stock-action-source">{mode === "ADJUSTMENT" ? "Decrease at location" : "From location"}</label><select id="stock-action-source" name="fromLocationId" className="select-input" required><option value="">Select location</option>{activeLocations.map((location) => <option key={location.id} value={location.id}>{location.code} · {location.name}</option>)}</select></div>}
            {showDestination && <div><label className="field-label" htmlFor="stock-action-destination">{mode === "ADJUSTMENT" ? "Increase at location" : "To location"}</label><select id="stock-action-destination" name="toLocationId" className="select-input" required><option value="">Select location</option>{activeLocations.map((location) => <option key={location.id} value={location.id}>{location.code} · {location.name}</option>)}</select></div>}
            {isReserve && <div><label className="field-label" htmlFor="stock-action-location">Reserve at location</label><select id="stock-action-location" name="locationId" className="select-input" required><option value="">Select location</option>{activeLocations.map((location) => <option key={location.id} value={location.id}>{location.code} · {location.name}</option>)}</select></div>}
          </div>
          {mode === "ADJUSTMENT" && <div className="inventory-inline-fields"><div><label className="field-label" htmlFor="stock-adjustment-direction">Adjustment direction</label><select id="stock-adjustment-direction" name="adjustmentDirection" className="select-input" value={adjustmentDirection} onChange={(event) => setAdjustmentDirection(event.target.value)}><option value="INCREASE">Increase stock</option><option value="DECREASE">Decrease stock</option></select></div></div>}
          {(selectedItem?.serialized || selectedItem?.trackLot) && <div className="form-row">
            {selectedItem?.serialized && <div><label className="field-label" htmlFor="stock-action-serial">Serial number</label><input id="stock-action-serial" name="serialNumber" className="text-input" required maxLength={120} /></div>}
            {mode === "RECEIPT" && <>
              <div><label className="field-label" htmlFor="stock-action-supplier">Supplier</label><select id="stock-action-supplier" name="supplierId" className="select-input" defaultValue={selectedItem?.supplierId ?? ""}><option value="">—</option>{(data?.suppliers ?? []).filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
              <div><label className="field-label" htmlFor="stock-action-ref">Invoice / order no.</label><input id="stock-action-ref" name="purchaseRef" className="text-input" maxLength={80} /></div>
              <div><label className="field-label" htmlFor="stock-action-cost">Cost of one (₦)</label><input id="stock-action-cost" name="unitCost" className="text-input" type="number" min="0" step="0.01" placeholder={selectedItem?.unitCostKobo ? String(selectedItem.unitCostKobo / 100) : ""} /></div>
            </>}
            {selectedItem?.trackLot && <div><label className="field-label" htmlFor="stock-action-lot">Lot / batch code</label><input id="stock-action-lot" name="lotCode" className="text-input" required maxLength={100} /></div>}
          </div>}
          <div className="form-row inventory-reference-row">
            <div><label className="field-label" htmlFor="stock-action-incident">Incident</label><select id="stock-action-incident" name="incidentId" className="select-input"><option value="">No incident link</option>{data?.incidents.map((incident) => <option key={incident.id} value={incident.id}>{incident.asset?.code ? `${incident.asset.code} · ` : incident.device?.name ? `${incident.device.name} · ` : ""}{incident.title}</option>)}</select></div>
            <div><label className="field-label" htmlFor="stock-action-survey">Survey</label><select id="stock-action-survey" name="surveyId" className="select-input"><option value="">No survey link</option>{data?.surveys.map((survey) => <option key={survey.id} value={survey.id}>{survey.asset?.code ? `${survey.asset.code} · ` : ""}{survey.title}</option>)}</select></div>
            <div><label className="field-label" htmlFor="stock-action-project">Project</label><select id="stock-action-project" name="projectId" className="select-input"><option value="">No project link</option>{data?.projects.map((project) => <option key={project.id} value={project.id}>{project.code} · {project.name}</option>)}</select></div>
          </div>
          <label className="field-label" htmlFor="stock-action-notes">Notes</label><input id="stock-action-notes" name="notes" className="text-input" maxLength={1000} placeholder="Optional movement details" />
          {stockHints.length > 0 && <ul className="inventory-hints">{stockHints.map((h) => <li key={h}><CircleHelp size={13} aria-hidden /> {h}</li>)}</ul>}
          <button className="primary-button" type="submit" disabled={saving || loading || activeItems.length === 0 || activeLocations.length === 0}>
            {mode === "RESERVE" ? <ClipboardList size={14} /> : mode === "ISSUE" ? <ArrowUpRight size={14} /> : <ArrowDownToLine size={14} />}
            {saving ? "Saving…" : mode === "RESERVE" ? "Reserve stock" : `Record ${movementLabels[mode]?.toLowerCase()}`}
          </button>
        </form>}
      {mode === "ADJUSTMENT" && <div className="subtle-note inventory-help"><CircleHelp size={13} /> Adjustments record a one-sided increase or decrease; serialized stock must use individual receipts, issues, and returns.</div>}
      {isReserve && <div className="subtle-note inventory-help"><CircleHelp size={13} /> Reservations hold available stock for your selected incident, survey, or project. You can issue or release an open reservation below.</div>}
    </section>

    <section className="panel inventory-table-panel">
      <div className="panel-heading"><div className="mini-icon blue"><Warehouse size={17} /></div><div><h2>Balances by location</h2><p>Use location-level available stock to plan transfers and field issues.</p></div></div>
      {data?.items.some((item) => item.balances.length > 0) ? <div className="table-wrap"><table className="inventory-table"><thead><tr><th>Item</th><th>Location</th><th>On hand</th><th>Reserved</th><th>Available</th></tr></thead><tbody>{data.items.flatMap((item) => item.balances.map((balance) => <tr key={`${item.id}:${balance.location.id}`}>
        <td><strong>{item.name}</strong><small className="table-secondary">{item.sku}</small></td>
        <td>{balance.location.code} · {balance.location.name}</td>
        <td>{balance.quantity} {item.unit}</td><td>{balance.reservedQuantity} {item.unit}</td><td><strong>{balance.availableQuantity} {item.unit}</strong></td>
      </tr>))}</tbody></table></div> : <div className="empty-state">Stock balances will appear here after a receipt is recorded.</div>}
    </section>

    <section className="panel inventory-table-panel">
      <div className="panel-heading"><div className="mini-icon blue"><Boxes size={17} /></div><div><h2>Stock by item</h2><p>On-hand, reserved, and available quantities across active locations.</p></div></div>
      {loading ? <div className="empty-state">Loading inventory…</div> : stockTotals.length === 0
        ? <div className="empty-state">No catalog items yet. Inventory managers can add the first item above.</div>
        : <div className="table-wrap"><table className="inventory-table"><thead><tr><th>Item</th><th>Category</th><th>Tracking</th><th>On hand</th><th>Reserved</th><th>Available</th><th>Reorder</th>{manager && <th />}</tr></thead><tbody>{stockTotals.map(({ item, quantity, reserved, available, low }) => <tr key={item.id} className={item.isActive ? "" : "inventory-archived-row"}>
          <td><strong>{item.name}</strong>{!item.isActive && <span className="state-pill state-gray inventory-archived-pill">Archived</span>}<small className="table-secondary">{item.sku}</small></td><td>{item.category}</td>
          <td><span className={`state-pill ${item.serialized ? "state-blue" : "state-gray"}`}>{item.serialized ? "Serialized" : "Bulk"}{item.trackLot ? " · Lot" : ""}</span></td>
          <td>{quantity.toLocaleString()} {item.unit}</td><td>{reserved.toLocaleString()} {item.unit}</td>
          <td><strong className={low ? "inventory-warning-value" : ""}>{available.toLocaleString()} {item.unit}</strong>{low && <small className="inventory-low-label">Low stock</small>}</td>
          <td>{numberValue(item.reorderLevel).toLocaleString()} {item.unit}</td>
          {manager && <td className="inventory-row-actions"><button type="button" className="text-action" onClick={() => setEditing(item)} aria-label={`Edit ${item.name}`}><Pencil size={12} /> Edit</button></td>}
        </tr>)}</tbody></table></div>}
      {editing && <EditItem key={editing.id} item={editing} suppliers={data?.suppliers ?? []} onHand={stockTotals.find((t) => t.item.id === editing.id)?.quantity ?? 0} saving={saving}
        onClose={() => setEditing(null)}
        onSave={async (payload, message) => { if (await post({ action: "UPDATE_ITEM", itemId: editing.id, ...payload }, message)) setEditing(null); }} />}
    </section>

    <section className="panel inventory-table-panel">
      <div className="panel-heading"><div className="mini-icon blue"><ClipboardList size={17} /></div><div><h2>Open reservations</h2><p>Reservations reduce available stock until issued or released.</p></div></div>
      {data?.reservations.length ? <div className="table-wrap"><table className="inventory-table"><thead><tr><th>Item</th><th>Quantity</th><th>Location</th><th>Reserved by</th><th>Reference</th><th /></tr></thead><tbody>{data.reservations.map((reservation) => <tr key={reservation.id}>
        <td><strong>{reservation.item.name}</strong><small className="table-secondary">{reservation.item.sku}{reservation.serialNumber ? ` · SN ${reservation.serialNumber}` : ""}</small></td>
        <td>{reservation.quantity} {reservation.item.unit}</td><td>{reservation.location.code} · {reservation.location.name}</td><td>{reservation.reservedBy.displayName}</td>
        <td>{reservation.incident?.title ?? reservation.survey?.title ?? reservation.project?.code ?? "—"}</td>
        <td className="inventory-row-actions">{(manager || data.canIssue) && <><button type="button" className="soft-button" disabled={saving} onClick={() => handleReservation(reservation.id, "ISSUE")}>Issue</button><button type="button" className="soft-button" disabled={saving} onClick={() => handleReservation(reservation.id, "RELEASE")}>Release</button></>}</td>
      </tr>)}</tbody></table></div> : <div className="empty-state">No open reservations.</div>}
    </section>

    <section className="panel inventory-table-panel">
      <div className="panel-heading"><div className="mini-icon blue"><ArrowLeftRight size={17} /></div><div><h2>Recent stock movements</h2><p>Latest 100 movements in this organization.</p></div></div>
      {data?.movements.length ? <div className="table-wrap"><table className="inventory-table"><thead><tr><th>When</th><th>Movement</th><th>Item</th><th>Quantity</th><th>Route</th><th>Reference / serial</th><th>Recorded by</th></tr></thead><tbody>{data.movements.map((movement) => <tr key={movement.id}>
        <td>{dateLabel(movement.createdAt)}</td><td><span className="state-pill state-gray">{movementLabels[movement.type] ?? movement.type}</span></td>
        <td><strong>{movement.item.name}</strong><small className="table-secondary">{movement.item.sku}</small></td><td>{movement.quantity} {movement.item.unit}</td>
        <td>{movement.fromLocation?.code ?? "—"} → {movement.toLocation?.code ?? "—"}</td>
        <td>{movement.serialNumber ? `SN ${movement.serialNumber}` : movement.incident?.title ?? movement.survey?.title ?? movement.project?.code ?? movement.lotCode ?? "—"}</td>
        <td>{movement.actor?.displayName ?? "—"}</td>
      </tr>)}</tbody></table></div> : <div className="empty-state">No stock movements recorded yet.</div>}
    </section>

    <section className="panel inventory-table-panel">
      <div className="panel-heading"><div className="mini-icon blue"><Warehouse size={17} /></div><div><h2>Stock locations</h2><p>Stores and PoPs in your organization{manager ? " · Edit to correct or archive one" : ""}.</p></div></div>
      {data?.locations.length ? <div className="inventory-location-grid">{data.locations.map((location) => {
        const itemCount = data.items.reduce((count, item) => count + item.balances.filter((balance) => balance.location.id === location.id && numberValue(balance.quantity) > 0).length, 0);
        return <div className={`inventory-location-card ${location.isActive ? "" : "inventory-location-archived"}`} key={location.id}><div className="inventory-location-icon"><Warehouse size={16} /></div><div><strong>{location.name}{!location.isActive && <span className="state-pill state-gray inventory-archived-pill">Archived</span>}</strong><span>{location.code} · {location.type.replaceAll("_", " ")}</span><small>{location.popAsset ? `${location.popAsset.code} · ${location.popAsset.name}` : `${itemCount} stocked item${itemCount === 1 ? "" : "s"}`}</small></div>{manager && <button type="button" className="text-action inventory-location-edit" onClick={() => setEditingLocation(location)} aria-label={`Edit ${location.name}`}><Pencil size={12} /> Edit</button>}</div>;
      })}</div> : <div className="empty-state">No stock locations yet. Inventory managers can add a warehouse, field store, or PoP location.</div>}
      {editingLocation && <EditLocation key={editingLocation.id} location={editingLocation} pops={data?.pops ?? []} holders={(data as { holders?: Array<{ id: string; displayName: string }> } | null)?.holders ?? []} types={locationTypes} saving={saving}
        holding={data?.items.some((item) => item.balances.some((b) => b.location.id === editingLocation.id && (numberValue(b.quantity) > 0 || numberValue(b.reservedQuantity) > 0))) ?? false}
        onClose={() => setEditingLocation(null)}
        onSave={async (payload, message) => { if (await post({ action: "UPDATE_LOCATION", locationId: editingLocation.id, ...payload }, message)) setEditingLocation(null); }} />}
    </section>
  </div>;
}

/**
 * Correct a catalog item created with a mistake. Serial / lot tracking can change only before any
 * stock has moved; archiving needs nothing on hand or reserved (the server checks both).
 */
function EditItem({ item, suppliers = [], onHand, saving, onClose, onSave }: {
  item: InventoryItem; suppliers?: Supplier[]; onHand: number; saving: boolean; onClose: () => void;
  onSave: (payload: Record<string, unknown>, message: string) => Promise<void>;
}) {
  const [f, setF] = useState({ sku: item.sku, name: item.name, category: item.category, unit: item.unit, description: item.description ?? "", reorderLevel: String(Number(item.reorderLevel)), serialized: item.serialized, trackLot: item.trackLot,
    unitCost: item.unitCostKobo ? String(item.unitCostKobo / 100) : "", warrantyMonths: item.warrantyMonths ? String(item.warrantyMonths) : "", supplierId: item.supplierId ?? "" });
  const moved = item.balances.length > 0; // stock has moved through a location
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (f.unit.trim() !== item.unit && onHand > 0 && !window.confirm(`${onHand.toLocaleString()} ${item.unit} are already in stock. Change the unit to "${f.unit.trim()}"? The quantities themselves will not be converted.`)) return;
    await onSave({ sku: f.sku.trim(), name: f.name.trim(), category: f.category.trim(), unit: f.unit.trim(), description: f.description.trim() || null, reorderLevel: f.reorderLevel || "0", serialized: f.serialized, trackLot: f.trackLot,
      unitCostKobo: f.unitCost ? Math.round(Number(f.unitCost) * 100) : null, warrantyMonths: f.warrantyMonths ? Number(f.warrantyMonths) : null, supplierId: f.supplierId || null }, "Inventory item updated.");
  };
  const toggleArchive = () => {
    if (item.isActive && !window.confirm(`Archive ${item.name}? It disappears from stock actions but stays on record and can be restored.`)) return;
    void onSave({ isActive: !item.isActive }, item.isActive ? "Inventory item archived." : "Inventory item restored.");
  };
  return <div className="nms-chart-modal" role="dialog" aria-modal="true" aria-label={`Edit ${item.name}`} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="nms-chart-modal-box inventory-edit">
      <div className="nms-chart-modal-bar"><h2><Pencil size={15} aria-hidden /> Edit catalog item</h2><button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
      <form className="inventory-form" onSubmit={(e) => void submit(e)}>
        <div className="form-row"><div><label className="field-label" htmlFor="edit-sku">SKU / identifier</label><input id="edit-sku" className="text-input" required maxLength={40} value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="edit-name">Item name</label><input id="edit-name" className="text-input" required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div></div>
        <div className="form-row"><div><label className="field-label" htmlFor="edit-category">Category</label><input id="edit-category" className="text-input" required minLength={2} maxLength={60} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="edit-unit">Unit</label><input id="edit-unit" className="text-input" required maxLength={20} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></div></div>
        <div className="form-row"><div><label className="field-label" htmlFor="edit-reorder">Reorder level</label><input id="edit-reorder" className="text-input" type="number" min="0" step="0.001" value={f.reorderLevel} onChange={(e) => setF({ ...f, reorderLevel: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="edit-description">Description</label><input id="edit-description" className="text-input" maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div></div>
        <div className="form-row"><div><label className="field-label" htmlFor="edit-cost">Cost of one (₦)</label><input id="edit-cost" className="text-input" type="number" min="0" step="0.01" value={f.unitCost} onChange={(e) => setF({ ...f, unitCost: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="edit-warranty">Warranty (months from purchase)</label><input id="edit-warranty" className="text-input" type="number" min="0" max="240" value={f.warrantyMonths} onChange={(e) => setF({ ...f, warrantyMonths: e.target.value })} /></div></div>
        <div className="form-row"><div><label className="field-label" htmlFor="edit-supplier">Usual supplier</label><select id="edit-supplier" className="select-input" value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })}><option value="">—</option>{suppliers.filter((s) => s.isActive || s.id === f.supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div><div /></div>
        <div className="inventory-checkbox-row">
          <label title={moved ? "Stock has already moved for this item" : undefined}><input type="checkbox" checked={f.serialized} disabled={moved} onChange={(e) => setF({ ...f, serialized: e.target.checked })} /> Serialized equipment</label>
          <label title={moved ? "Stock has already moved for this item" : undefined}><input type="checkbox" checked={f.trackLot} disabled={moved} onChange={(e) => setF({ ...f, trackLot: e.target.checked })} /> Track lot / batch</label>
        </div>
        {moved && <p className="table-secondary">Stock has already moved for this item, so serial and lot tracking are fixed. If they are wrong, archive this item once its stock is zero and create a new one.</p>}
        <div className="inventory-edit-actions">
          <button className="primary-button" type="submit" disabled={saving}><Pencil size={14} /> Save changes</button>
          <button className="soft-button" type="button" onClick={toggleArchive} disabled={saving}>{item.isActive ? <><Archive size={14} /> Archive item</> : <><ArchiveRestore size={14} /> Restore item</>}</button>
          <button className="text-action" type="button" onClick={onClose}>Cancel</button>
        </div>
        <p className="table-secondary">Every change is recorded in the audit history with the old and new values.</p>
      </form>
    </div>
  </div>;
}

/** Correct a stock location; archive it once it holds nothing (the server checks again). */
function EditLocation({ location, pops, holders = [], types, holding, saving, onClose, onSave }: {
  location: Location; pops: Pop[]; holders?: Array<{ id: string; displayName: string }>; types: readonly string[]; holding: boolean; saving: boolean; onClose: () => void;
  onSave: (payload: Record<string, unknown>, message: string) => Promise<void>;
}) {
  const [f, setF] = useState({ code: location.code, name: location.name, type: location.type, popAssetId: location.popAsset?.id ?? "", assignedUserId: location.assignedUser?.id ?? "" });
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await onSave({ code: f.code.trim(), name: f.name.trim(), type: f.type, popAssetId: f.type === "POP" ? f.popAssetId || null : null, assignedUserId: f.type === "FIELD_STORE" ? f.assignedUserId || null : null }, "Stock location updated.");
  };
  const toggleArchive = () => {
    if (location.isActive && !window.confirm(`Archive ${location.name}? It disappears from stock actions but stays on record and can be restored.`)) return;
    void onSave({ isActive: !location.isActive }, location.isActive ? "Stock location archived." : "Stock location restored.");
  };
  return <div className="nms-chart-modal" role="dialog" aria-modal="true" aria-label={`Edit ${location.name}`} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="nms-chart-modal-box inventory-edit">
      <div className="nms-chart-modal-bar"><h2><Pencil size={15} aria-hidden /> Edit stock location</h2><button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
      <form className="inventory-form" onSubmit={(e) => void submit(e)}>
        <div className="form-row"><div><label className="field-label" htmlFor="edit-location-code">Location code</label><input id="edit-location-code" className="text-input" required maxLength={32} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="edit-location-name">Name</label><input id="edit-location-name" className="text-input" required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div></div>
        <div className="form-row"><div><label className="field-label" htmlFor="edit-location-type">Type</label>
          <select id="edit-location-type" className="select-input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{types.map((t) => <option key={t} value={t}>{t.replaceAll("_", " ")}</option>)}</select></div>
          {f.type === "POP" ? <div><label className="field-label" htmlFor="edit-location-pop">Linked PoP</label>
            <select id="edit-location-pop" className="select-input" required value={f.popAssetId} onChange={(e) => setF({ ...f, popAssetId: e.target.value })}><option value="">Select PoP</option>{pops.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></div>
            : f.type === "FIELD_STORE" ? <div><label className="field-label" htmlFor="edit-location-holder">Technician&apos;s van / bag of</label>
            <select id="edit-location-holder" className="select-input" value={f.assignedUserId} onChange={(e) => setF({ ...f, assignedUserId: e.target.value })}><option value="">Nobody</option>{holders.map((h) => <option key={h.id} value={h.id}>{h.displayName}</option>)}</select>
            <p className="table-secondary">Their job materials are taken from here.</p></div> : <div />}</div>
        <div className="inventory-edit-actions">
          <button className="primary-button" type="submit" disabled={saving}><Pencil size={14} /> Save changes</button>
          <button className="soft-button" type="button" onClick={toggleArchive} disabled={saving || (location.isActive && holding)} title={location.isActive && holding ? "Move its stock out first" : undefined}>{location.isActive ? <><Archive size={14} /> Archive location</> : <><ArchiveRestore size={14} /> Restore location</>}</button>
          <button className="text-action" type="button" onClick={onClose}>Cancel</button>
        </div>
        {location.isActive && holding && <p className="table-secondary">This location still holds or has reserved stock: transfer or issue it out (and release reservations) before archiving.</p>}
        <p className="table-secondary">Every change is recorded in the audit history with the old and new values.</p>
      </form>
    </div>
  </div>;
}

type NewRow = { key: number; sku: string; name: string; category: string; unit: string; quantity: string };

/** Restock: every active item with how much is here, type only what arrived; new items in the same request. */
function RestockModal({ items, locations, suppliers = [], onClose, onDone }: { items: InventoryItem[]; locations: Location[]; suppliers?: Supplier[]; onClose: () => void; onDone: (message: string) => Promise<void> }) {
  const [supplierId, setSupplierId] = useState("");
  const [purchaseRef, setPurchaseRef] = useState("");
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [locationId, setLocationId] = useState((locations.find((l) => l.type === "WAREHOUSE") ?? locations[0])?.id ?? "");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [lots, setLots] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<NewRow[]>([]);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const categories = useMemo(() => [...new Set(items.map((i) => i.category))].sort(), [items]);
  const q = query.trim().toLowerCase();
  const bulk = items.filter((i) => !i.serialized).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const shown = bulk.filter((i) => !q || i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q) || i.category.toLowerCase().includes(q));
  const serialized = items.filter((i) => i.serialized);
  const hereOf = (i: InventoryItem) => numberValue(i.balances.find((b) => b.location.id === locationId)?.quantity ?? "0");
  const lines = Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([itemId, quantity]) => ({ itemId, quantity: quantity.trim(), ...(lots[itemId]?.trim() ? { lotCode: lots[itemId].trim() } : {}), ...(costs[itemId] ? { unitCostKobo: Math.round(Number(costs[itemId]) * 100) } : {}) }));
  const newItems = rows.filter((r) => r.name.trim() || r.sku.trim() || Number(r.quantity) > 0);
  const lotMissing = lines.some((l) => items.find((i) => i.id === l.itemId)?.trackLot && !l.lotCode);
  const newIncomplete = newItems.some((r) => !r.sku.trim() || r.name.trim().length < 2 || !r.category.trim() || !r.unit.trim() || /^\d/.test(r.unit.trim()) || !(Number(r.quantity) > 0));
  const skuClash = newItems.find((r) => items.some((i) => i.sku.toLowerCase() === r.sku.trim().toLowerCase()));
  const nameClash = newItems.find((r) => r.name.trim() && items.some((i) => i.name.toLowerCase() === r.name.trim().toLowerCase()));
  const addRow = () => setRows([...rows, { key: Date.now(), sku: "", name: "", category: categories[0] ?? "", unit: "pcs", quantity: "" }]);
  const setRow = (key: number, patch: Partial<NewRow>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async () => {
    setBusy(true); setError("");
    try {
      const r = await fetch("/api/inventory/restock", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId, notes: notes.trim() || undefined, supplierId: supplierId || null, purchaseRef: purchaseRef.trim() || null, lines, newItems: newItems.map((n) => ({ sku: n.sku.trim(), name: n.name.trim(), category: n.category.trim(), unit: n.unit.trim(), quantity: n.quantity.trim() })) }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "Restock failed.");
      await onDone(`Received ${body.received} item${body.received === 1 ? "" : "s"}${body.created ? ` and added ${body.created} new item${body.created === 1 ? "" : "s"}` : ""} at ${body.location}.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Restock failed."); setBusy(false); }
  };

  return <div className="nms-chart-modal" role="dialog" aria-modal="true" aria-label="Restock" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="nms-chart-modal-box inventory-restock">
      <div className="nms-chart-modal-bar"><h2><PackagePlus size={15} aria-hidden /> Receive a delivery</h2><button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
      <div className="inventory-restock-head">
        <label><span className="field-label">Received at</span><select className="select-input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}</select></label>
        <label><span className="field-label">Find an item</span><input className="text-input" value={query} placeholder="Name, SKU or category" onChange={(e) => setQuery(e.target.value)} /></label>
        <label><span className="field-label">Supplier</span><select className="select-input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label><span className="field-label">Invoice / order no.</span><input className="text-input" value={purchaseRef} maxLength={80} onChange={(e) => setPurchaseRef(e.target.value)} /></label>
        <label><span className="field-label">Note (waybill…)</span><input className="text-input" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} /></label>
      </div>
      <div className="table-wrap inventory-restock-table"><table className="inventory-table">
        <thead><tr><th>Item</th><th>Category</th><th>Here now</th><th>Received</th><th>Cost of one (₦)</th></tr></thead>
        <tbody>{shown.map((i) => <tr key={i.id} className={Number(qty[i.id]) > 0 ? "filled" : ""}>
          <td><strong>{i.name}</strong><small className="table-secondary">{i.sku}</small></td>
          <td>{i.category}</td>
          <td>{hereOf(i).toLocaleString("en-GB")} {i.unit}</td>
          <td><div className="inventory-restock-qty"><input className="text-input" inputMode="decimal" placeholder="0" aria-label={`Received ${i.name}`} value={qty[i.id] ?? ""} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value.replace(/[^0-9.]/g, "") })} /><span>{i.unit}</span></div>
            {i.trackLot && Number(qty[i.id]) > 0 && <input className="text-input inventory-restock-lot" placeholder="Lot / batch code" value={lots[i.id] ?? ""} onChange={(e) => setLots({ ...lots, [i.id]: e.target.value })} />}</td>
          <td>{Number(qty[i.id]) > 0 && <input className="text-input inventory-restock-cost" inputMode="decimal" placeholder={i.unitCostKobo ? String(i.unitCostKobo / 100) : "optional"} aria-label={`Cost of one ${i.name}`} value={costs[i.id] ?? ""} onChange={(e) => setCosts({ ...costs, [i.id]: e.target.value.replace(/[^0-9.]/g, "") })} />}</td>
        </tr>)}
          {!shown.length && <tr><td colSpan={4} className="table-secondary">{bulk.length ? "Nothing matches: add it below as a new item." : "No items yet: add them below."}</td></tr>}
        </tbody>
      </table></div>
      {serialized.length > 0 && <p className="subtle-note">Serialized equipment ({serialized.map((i) => i.name).slice(0, 4).join(", ")}{serialized.length > 4 ? "…" : ""}) is received one unit at a time with its serial number in Record stock action.</p>}

      <h3 className="inventory-restock-sub">Not in the list? Add new items</h3>
      {rows.map((r) => <div className="inventory-restock-new" key={r.key}>
        <input className="text-input" placeholder="SKU" value={r.sku} maxLength={60} onChange={(e) => setRow(r.key, { sku: e.target.value })} aria-label="New item SKU" />
        <input className="text-input" placeholder="Name" value={r.name} maxLength={160} onChange={(e) => setRow(r.key, { name: e.target.value })} aria-label="New item name" />
        <input className="text-input" placeholder="Category" list="restock-categories" value={r.category} maxLength={80} onChange={(e) => setRow(r.key, { category: e.target.value })} aria-label="New item category" />
        <input className="text-input" placeholder="Unit (m, pcs…)" list="restock-units" value={r.unit} maxLength={20} onChange={(e) => setRow(r.key, { unit: e.target.value })} aria-label="New item unit" />
        <input className="text-input" placeholder="Qty" inputMode="decimal" value={r.quantity} onChange={(e) => setRow(r.key, { quantity: e.target.value.replace(/[^0-9.]/g, "") })} aria-label="New item quantity" />
        <button type="button" className="icon-button small" aria-label="Remove row" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}><Trash2 size={13} /></button>
      </div>)}
      <datalist id="restock-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id="restock-units">{["m", "pcs", "roll", "box", "drum", "pair", "set"].map((u) => <option key={u} value={u} />)}</datalist>
      <button type="button" className="text-action" onClick={addRow}><Plus size={13} /> Add a new item</button>
      {skuClash && <p className="form-error">SKU {skuClash.sku} is already in the list above: type its quantity there instead.</p>}
      {!skuClash && nameClash && <p className="subtle-note">&quot;{nameClash.name}&quot; looks like an item you already stock: use the list above unless it is really different.</p>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      <div className="inventory-edit-actions">
        <button type="button" className="primary-button" disabled={busy || !locationId || (!lines.length && !newItems.length) || lotMissing || newIncomplete || !!skuClash} onClick={() => void submit()}>
          <PackagePlus size={14} /> Receive {lines.length} item{lines.length === 1 ? "" : "s"}{newItems.length ? ` + ${newItems.length} new` : ""}</button>
        <button type="button" className="text-action" onClick={onClose}>Cancel</button>
        {lotMissing && <span className="form-error">Enter the lot code for lot-tracked items.</span>}
        {newIncomplete && <span className="form-error">Complete each new item: SKU, name, category, unit (m, pcs…) and quantity.</span>}
      </div>
    </div>
  </div>;
}

type AlertView = { enabled: boolean; at: string; toManagers: boolean; groupIds: string[]; recipients: number; groups: Array<{ id: string; title: string | null }>; low: Array<{ id: string; name: string; sku: string; available: number; reorderLevel: number; unit: string; supplier: string | null }> };

/** Low stock now, and the daily Telegram message (T11). */
function LowStockAlerts({ canManage }: { canManage: boolean }) {
  const [v, setV] = useState<AlertView | null>(null);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState("");
  const load = useCallback(() => fetch("/api/inventory/alerts", { credentials: "include" }).then((r) => r.ok ? r.json() : null).then(setV).catch(() => setV(null)), []);
  useEffect(() => { void load(); }, [load]);
  if (!v) return null;
  const save = async (patch: Partial<AlertView>) => {
    const next = { enabled: v.enabled, at: v.at, toManagers: v.toManagers, groupIds: v.groupIds, ...patch };
    const r = await fetch("/api/inventory/alerts", { method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
    const d = await r.json().catch(() => ({}));
    setMsg(r.ok ? "Saved." : (d as { error?: string }).error ?? "Unable to save."); await load();
  };
  return <section className="panel inventory-alerts">
    <div className="panel-heading"><div className={`mini-icon ${v.low.length ? "orange" : "green"}`}><AlertTriangle size={17} /></div>
      <div><h2>{v.low.length ? `${v.low.length} item${v.low.length === 1 ? "" : "s"} low on stock` : "Nothing is low on stock"}</h2>
        <p>{v.enabled ? `A Telegram message lists low items every day at ${v.at} (${v.recipients} chat${v.recipients === 1 ? "" : "s"}).` : "Daily low-stock message: off."} Items are low when what is available is at or under their reorder level.</p></div>
      <button type="button" className="text-action" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Close" : v.low.length ? "Show" : "Settings"}</button></div>
    {open && <>
      {v.low.length > 0 && <div className="table-wrap"><table className="inventory-table"><thead><tr><th>Item</th><th>Available</th><th>Reorder at</th><th>Supplier</th></tr></thead>
        <tbody>{v.low.map((l) => <tr key={l.id}><td><strong>{l.name}</strong><small className="table-secondary">{l.sku}</small></td><td className="inventory-warning-value">{l.available.toLocaleString()} {l.unit}</td><td>{l.reorderLevel.toLocaleString()} {l.unit}</td><td>{l.supplier ?? "—"}</td></tr>)}</tbody></table></div>}
      {canManage && <div className="form-row inventory-alerts-form">
        <label className="inventory-checkbox-row"><input type="checkbox" checked={v.enabled} onChange={(e) => void save({ enabled: e.target.checked })} /> Send the daily low-stock message</label>
        <div><label className="field-label" htmlFor="low-stock-at">At</label><input id="low-stock-at" className="text-input" type="time" value={v.at} onChange={(e) => void save({ at: e.target.value })} /></div>
        <label className="inventory-checkbox-row"><input type="checkbox" checked={v.toManagers} onChange={(e) => void save({ toManagers: e.target.checked })} /> To inventory managers who connected Telegram</label>
        {v.groups.length > 0 && <div><span className="field-label">And Telegram groups</span>{v.groups.map((g) => <label key={g.id} className="inventory-checkbox-row"><input type="checkbox" checked={v.groupIds.includes(g.id)} onChange={(e) => void save({ groupIds: e.target.checked ? [...v.groupIds, g.id] : v.groupIds.filter((x) => x !== g.id) })} /> {g.title ?? "Group"}</label>)}</div>}
        {msg && <p className="table-secondary">{msg}</p>}
      </div>}
    </>}
  </section>;
}

/** Who stock is bought from (T11). */
function SuppliersPanel({ suppliers, onChanged }: { suppliers: Supplier[]; onChanged: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<{ id?: string; name: string; contactName: string; phone: string; email: string; notes: string } | null>(null);
  const [error, setError] = useState("");
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setError("");
    const body = { ...(form.id ? { id: form.id } : {}), name: form.name.trim(), contactName: form.contactName.trim() || null, phone: form.phone.trim() || null, email: form.email.trim() || null, notes: form.notes.trim() || null };
    const r = await fetch("/api/inventory/suppliers", { method: form.id ? "PATCH" : "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setError((d as { error?: string }).error ?? "Unable to save."); return; }
    setForm(null); await onChanged();
  };
  const archive = async (s: Supplier) => {
    await fetch("/api/inventory/suppliers", { method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: s.id, isActive: !s.isActive }) });
    await onChanged();
  };
  return <section className="panel inventory-suppliers">
    <div className="panel-heading"><div className="mini-icon"><Truck size={17} /></div><div><h2>Suppliers ({suppliers.filter((s) => s.isActive).length})</h2><p>Who you buy from: chosen when stock is received, shown on serials with their warranty.</p></div>
      <button type="button" className="text-action" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Close" : "Show"}</button></div>
    {open && <>
      {suppliers.length > 0 && <div className="table-wrap"><table className="inventory-table"><thead><tr><th>Name</th><th>Contact</th><th>Phone</th><th>E-mail</th><th /></tr></thead>
        <tbody>{suppliers.map((s) => <tr key={s.id} className={s.isActive ? "" : "archived"}><td><strong>{s.name}</strong>{s.notes && <small className="table-secondary">{s.notes}</small>}</td><td>{s.contactName ?? "—"}</td><td>{s.phone ?? "—"}</td><td>{s.email ?? "—"}</td>
          <td><button type="button" className="text-action" onClick={() => setForm({ id: s.id, name: s.name, contactName: s.contactName ?? "", phone: s.phone ?? "", email: s.email ?? "", notes: s.notes ?? "" })}>Edit</button>
            <button type="button" className="text-action" onClick={() => void archive(s)}>{s.isActive ? "Archive" : "Restore"}</button></td></tr>)}</tbody></table></div>}
      {!form && <button type="button" className="soft-button" onClick={() => setForm({ name: "", contactName: "", phone: "", email: "", notes: "" })}><Plus size={14} /> Add supplier</button>}
      {form && <form className="inventory-form" onSubmit={(e) => void save(e)}>
        <div className="form-row"><div><label className="field-label" htmlFor="sup-name">Name</label><input id="sup-name" className="text-input" required minLength={2} maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="sup-contact">Contact person</label><input id="sup-contact" className="text-input" maxLength={120} value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} /></div></div>
        <div className="form-row"><div><label className="field-label" htmlFor="sup-phone">Phone</label><input id="sup-phone" className="text-input" maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
          <div><label className="field-label" htmlFor="sup-email">E-mail</label><input id="sup-email" className="text-input" type="email" maxLength={160} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div></div>
        <div><label className="field-label" htmlFor="sup-notes">Notes</label><input id="sup-notes" className="text-input" maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
        {error && <div className="form-error">{error}</div>}
        <div className="inventory-edit-actions"><button className="primary-button" type="submit">Save supplier</button><button className="text-action" type="button" onClick={() => setForm(null)}>Cancel</button></div>
      </form>}
    </>}
  </section>;
}
