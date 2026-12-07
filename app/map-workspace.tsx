"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Activity, AlertTriangle, ArrowDownToLine, ArrowUpCircle, ArrowUpRight, Cable, Check, ChevronDown,
  CircleHelp, ClipboardList, Cloud, Compass, Copy, Download, Filter, FolderKanban, Gauge, GitBranch, Gavel, HandHelping, HeartPulse, History, KeyRound,
  Layers3, LayoutDashboard, LogOut, Map, MapPin, Menu, Navigation, Plus, RadioTower, Search, Settings2, ShieldCheck,
  Signal, SlidersHorizontal, Trash2, TrendingUp, Users, Webhook, X, Zap,
} from "lucide-react";
import { Award, Building2, Calculator, Hammer, Headset, PieChart, MessagesSquare, MonitorPlay, ReceiptText, UserPlus, Wallet } from "lucide-react";
import { BillingReports } from "@/app/billing-reports";
import { DepartmentHome } from "@/app/department-home";
import { UpdateBanner, UpdatesWorkspace } from "@/app/updates-workspace";
import { departmentOf, departmentWorkspaces } from "@/lib/departments";
import { BillingWorkspace } from "@/app/billing-workspace";
import { RequestsWorkspace } from "@/app/requests-workspace";
import { JobsWorkspace } from "@/app/jobs-workspace";
import { signOutHere } from "@/lib/jobs/sign-out";
import { SummaryWorkspace } from "@/app/summary-workspace";
import { canViewRequests } from "@/lib/billing/request-roles";
import { KPI_CHANGED, KpiWorkspace } from "@/app/kpi-workspace";
import { isKpiRole } from "@/lib/kpi/catalog";
import { ChatWatcher, ChatWorkspace } from "@/app/chat-workspace";
import { LiveStream } from "@/app/live-stream";
import { ConnectionsWorkspace } from "@/app/connections-workspace";
import { AssetAuditHistory, AuditHistoryWorkspace } from "@/app/audit-history";
import { IncidentsWorkspace } from "@/app/incidents-workspace";
import { IncidentReportsWorkspace } from "@/app/incident-reports";
import { DepartmentPortalWorkspace } from "@/app/department-portal";
import { AccountPasswordDialog, PasswordSetByAdminBanner } from "@/app/account-password";
import { AccountSecurityDialog } from "@/app/account-security";
import { StaffManagementWorkspace } from "@/app/staff-management";
import { IncidentSlaWorkspace } from "@/app/incident-sla-workspace";
import { OperationsOverview } from "@/app/operations-overview";
import { BOX_TYPES, RecordsWorkspace } from "@/app/records-workspace";
import { SurveysWorkspace } from "@/app/surveys-workspace";
import { InventoryWorkspace } from "@/app/inventory-workspace";
import { PopWorkspace } from "@/app/pop-workspace";
import { ClosureWorkspace } from "@/app/closure-workspace";
import { NetworkHealthWorkspace } from "@/app/network-health";
import { PlatformConsole } from "@/app/platform-console";
import { MODULES } from "@/lib/module-keys";
import { FaultLocalizationWorkspace } from "@/app/fault-localization-panel";
import { SalesForecastWorkspace } from "@/app/sales-forecast-panel";
import { WebhooksWorkspace } from "@/app/webhooks-workspace";
import { NmsWorkspace } from "@/app/nms-workspace";
import { NocWall } from "@/app/noc-wall";
import { SupportDesk } from "@/app/support-desk";
import { AccountsDesk } from "@/app/accounts-desk";
import { NmsAlertWatcher } from "@/app/nms-alert-watcher";
import { countAtRisk, HEALTH_LEVEL_LABELS, type PredictiveHealthFlags } from "@/lib/p5/map-overlay";
import { ProjectCloseoutPanel } from "@/app/project-closeout-panel";
import { ProjectProgressBar } from "@/app/project-progress-bar";
import { ThemeToggle } from "@/app/theme-toggle";
import { statusTone } from "@/app/status";
import { BOX_TYPE_COLORS, CABLE_COLORS, DEFAULT_CABLE_COLOR, MapCanvas, type CustomerMapPoint, type NetworkAsset, type OtdrFaultPoint } from "@/app/map-canvas";
import { canAnalyzeOtdr, canEditTopology, canFieldMap, canManageBilling, canManageFinance, canManageNms, canTakePayments, canOperateBilling, canOperateNms, canViewBilling, canReportIncidents, canReservePorts, canViewIncidentQueue, canViewInventory, canUseFieldJobs, isAdminRole, isFieldMapBoxType } from "@/lib/roles";

type User = { id: string; name: string; email: string; role: string; fieldMapper?: boolean };
type RegionOption = { id: string; name: string };
type ProjectSummary = {
  id: string;
  name: string;
  code: string;
  status: string;
  startDate: string | null;
  targetDate: string | null;
  regionId?: string | null;
  region?: { id?: string; name: string } | null;
  assetsCount?: number;
  _count?: { assets: number };
};
type ProjectRevision = {
  id: string;
  projectId: string;
  version: number;
  status: string;
  description: string | null;
  createdById: string | null;
  createdAt: string;
};
type ProjectApproval = {
  id: string;
  projectId: string;
  version: number;
  status: string;
  approvedById: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  approvedAtTimestamp: string | null;
};
type BoqLineItem = {
  description: string;
  unit: string;
  quantity: number;
  unitCost: number;
  notes?: string;
};
type BoqItems = {
  cables: BoqLineItem[];
  splitters: BoqLineItem[];
  closures: BoqLineItem[];
  materials: BoqLineItem[];
  permits: BoqLineItem[];
  laborHours: number;
  laborRate: number;
  laborCost: number;
  materialCost: number;
  permitCost: number;
  totalCost: number;
  currency: string;
  notes: string;
};
type ProjectBOQ = {
  id: string;
  projectId: string;
  version: number;
  items: BoqItems;
  summary?: { materialCost: number; laborCost: number; laborHours: number; totalCost: number; currency: string };
  createdById: string | null;
  createdAt: string;
};
type ProjectDetail = ProjectSummary & {
  projectRevisions: ProjectRevision[];
  projectApprovals: ProjectApproval[];
  projectBoqs: ProjectBOQ[];
};
type Project = ProjectSummary;
const ALL_MODULES = MODULES;
/** The module each screen belongs to; screens not listed are core. */
const WORKSPACE_MODULE: Partial<Record<Workspace, string>> = {
  map: "network", projects: "network", connections: "network", records: "network", surveys: "network", pop: "network", closure: "network",
  inventory: "inventory",
  incidents: "incidents", sla: "incidents", reports: "incidents", portal: "incidents",
  nms: "monitoring", wall: "monitoring", billing: "subscribers", desk: "subscribers", accounts: "subscribers", revenue: "subscribers", requests: "subscribers", chat: "chat", kpi: "kpi",
  health: "insights", faults: "insights", roi: "insights", webhooks: "integrations",
};
/**
 * Where each role lands after sign-in: its department's dashboard (lib/departments.ts; 2026-12-03).
 * Administrators land on the operations overview. Accounts lands on the financial overview, or the
 * management summary when the organization has no billing.
 */
function roleHome(role: string, modules: readonly string[]): Workspace {
  const dept = departmentOf(role);
  if (!dept) return "overview";
  if (dept.home === "accounts") return modules.includes("subscribers") ? "accounts" : "summary";
  return dept.home as Workspace;
}
type Workspace = "home" | "updates" | "revenue" | "overview" | "map" | "projects" | "connections" | "records" | "audit" | "surveys" | "incidents" | "sla" | "reports" | "portal" | "staff" | "inventory" | "pop" | "closure" | "health" | "faults" | "roi" | "webhooks" | "nms" | "chat" | "kpi" | "billing" | "requests" | "platform" | "wall" | "desk" | "accounts" | "jobs" | "summary";
const EDIT_ROLES = ["PLATFORM_ADMIN", "ORG_ADMIN", "NETWORK_PLANNER", "NOC_ENGINEER", "FIELD_SUPERVISOR"];
type CreateAsset = { type: string; geometry: GeoJSON.Geometry } | null;

const assetKinds = [
  { type: "POP", label: "PoP", layerLabel: "PoPs & offices", icon: RadioTower, color: "blue" },
  { type: "CABLE", label: "Cable", layerLabel: "Fiber cables", icon: Cable, color: "cyan" },
  { type: "FDT", label: "FDT", layerLabel: "FDTs", icon: Layers3, color: "violet" },
  { type: "FAT", label: "FAT", layerLabel: "FATs", icon: Signal, color: "green" },
  { type: "CLOSURE", label: "Closure", layerLabel: "Closures", icon: CircleHelp, color: "violet" },
  { type: "TERMINAL", label: "Terminal", layerLabel: "Terminals", icon: Signal, color: "green" },
  { type: "CUSTOMER", label: "Customer", layerLabel: "Customers", icon: Users, color: "amber" },
];

const futureOperations = [
  { label: "Commercial feasibility", icon: Compass, phase: "PHASE 2" },
];
const futureResources = [
  { label: "Integrations", icon: Cloud, phase: "PHASE 4" },
];

const NO_PREDICTIVE_HEALTH: PredictiveHealthFlags = { closures: false, customers: false };

export function MapWorkspace({ user, organization = { name: "", sampleData: false }, platformOperator = false, passwordSetByAdmin = false, twoFactorSetupRequired = false, predictiveHealth = NO_PREDICTIVE_HEALTH, otdrEnabled = false, roiEnabled = false, webhooksEnabled = false, nmsEnabled = false, chatEnabled = false, kpiEnabled = false, billingEnabled = false, modules = ALL_MODULES, grafanaUrl = null, appVersion = "", canUpdate = false }: { user: User; organization?: { name: string; sampleData: boolean; logoUrl?: string | null }; platformOperator?: boolean; passwordSetByAdmin?: boolean; twoFactorSetupRequired?: boolean; predictiveHealth?: PredictiveHealthFlags; otdrEnabled?: boolean; roiEnabled?: boolean; webhooksEnabled?: boolean; nmsEnabled?: boolean; chatEnabled?: boolean; kpiEnabled?: boolean; billingEnabled?: boolean; modules?: readonly string[]; grafanaUrl?: string | null; appVersion?: string; canUpdate?: boolean }) {
  const [showHealthOverlay, setShowHealthOverlay] = useState(false);
  const healthOverlayAvailable = predictiveHealth.closures || predictiveHealth.customers;
  const [otdrFaults, setOtdrFaults] = useState<OtdrFaultPoint[]>([]);
  const [showOtdrFaults, setShowOtdrFaults] = useState(true);
  const [mapFocus, setMapFocus] = useState<{ point: [number, number]; key: number } | null>(null);
  const [expandedLayer, setExpandedLayer] = useState<string | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [movingCustomerId, setMovingCustomerId] = useState("");
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  // Opens by itself, and cannot be closed, when the organization requires two-step sign-in for this role (T1).
  const [securityOpen, setSecurityOpen] = useState(twoFactorSetupRequired);
  // Each role lands on its own home (docs/p11-modules.md §8).
  const [workspace, setWorkspace] = useState<Workspace>(() => roleHome(user.role, modules));
  // Modules switched on for this organization (docs/p11-modules.md): menus and screens follow them.
  const networkOn = modules.includes("network");
  // Each department sees only its own screens (lib/departments.ts); administrators see everything.
  const department = useMemo(() => departmentOf(user.role), [user.role]);
  const departmentSet = useMemo(() => (department ? departmentWorkspaces(department) : null), [department]);
  const allowed = useCallback((w: Workspace) => {
    const key = WORKSPACE_MODULE[w];
    if (departmentSet && !departmentSet.has(w)) return false;
    if (!departmentSet && w === "home") return false;
    // Forecasting works on network records, so it also needs the network module (docs/p11-modules.md §3).
    if (key === "insights" && !modules.includes("network")) return false;
    return !key || modules.includes(key);
  }, [modules, departmentSet]);
  const accountsUser = user.role === "ACCOUNTS";
  // A screen that is not theirs (or switched off) sends people back to their own home.
  const home: Workspace = roleHome(user.role, modules);
  useEffect(() => { if (!allowed(workspace)) setWorkspace(home); }, [allowed, workspace, home]);
  const [accountsView, setAccountsView] = useState<"overview" | "desk">("overview");
  const [assets, setAssets] = useState<NetworkAsset[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [regions, setRegions] = useState<RegionOption[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [visibleAssetTypes, setVisibleAssetTypes] = useState(() => new Set(assetKinds.map(({ type }) => type)));
  const [selectedId, setSelectedId] = useState("");
  const [workspaceAssetId, setWorkspaceAssetId] = useState<string | null>(null);
  const [workspaceIncidentId, setWorkspaceIncidentId] = useState<string | null>(null);
  const [drawType, setDrawType] = useState<string | null>(null);
  // A cancelled "Move on map" must not turn the next customer placement into a move.
  useEffect(() => { if (!drawType) setMovingCustomerId(""); }, [drawType]);
  const [geometryEditId, setGeometryEditId] = useState<string | null>(null);
  const [pendingAsset, setPendingAsset] = useState<CreateAsset>(null);
  const [cableColor, setCableColor] = useState(DEFAULT_CABLE_COLOR);
  const [showCreate, setShowCreate] = useState(false);
  const [showCreateCustomer, setShowCreateCustomer] = useState(false);
  const [pendingCustomerLocation, setPendingCustomerLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [customers, setCustomers] = useState<CustomerMapPoint[]>([]);
  const [showCustomers, setShowCustomers] = useState(true);
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editOnOpenId, setEditOnOpenId] = useState("");

  useEffect(() => {
    if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false);
  }, []);

  const reload = useCallback(async () => {
    if (!networkOn) {
      // No network records for this organization: nothing to put on a map.
      setAssets([]); setProjects([]); setRegions([]);
      const customerResponse = await fetch("/api/customers/map");
      setCustomers(customerResponse.ok ? await customerResponse.json() : []);
      return;
    }
    const [assetResponse, projectResponse, customerResponse] = await Promise.all([fetch("/api/assets"), fetch("/api/projects"), fetch("/api/customers/map")]);
    const assetData = await assetResponse.json();
    if (!assetResponse.ok) throw new Error(assetData.error ?? "Unable to load network assets.");
    const projectData = await projectResponse.json();
    if (!projectResponse.ok) throw new Error(projectData.error ?? "Unable to load projects.");
    setAssets(assetData);
    if (Array.isArray(projectData)) {
      setProjects(projectData);
    } else {
      setProjects(Array.isArray(projectData.projects) ? projectData.projects : []);
      setRegions(Array.isArray(projectData.regions) ? projectData.regions : []);
    }
    setCustomers(customerResponse.ok ? await customerResponse.json() : []);
  }, [networkOn]);

  // Unresolved OTDR faults, refreshed whenever the map is shown.
  useEffect(() => {
    if (!otdrEnabled || workspace !== "map") return;
    let active = true;
    fetch("/api/p5/otdr/faults", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => { if (active) setOtdrFaults(Array.isArray(data) ? data : []); })
      .catch(() => { if (active) setOtdrFaults([]); });
    return () => { active = false; };
  }, [otdrEnabled, workspace]);

  /** From the layer list: show the asset's layer, fly to it and open its details. */
  function goToAsset(asset: NetworkAsset) {
    const point = assetFocusPoint(asset.geometry);
    if (!visibleAssetTypes.has(asset.type)) toggleAssetType(asset.type);
    if (point) setMapFocus({ point, key: Date.now() });
    setEditOnOpenId("");
    setSelectedId(asset.id);
  }

  function showFaultOnMap(point: [number, number]) {
    setShowOtdrFaults(true);
    setMapFocus({ point, key: Date.now() });
    navigateWorkspace("map");
  }

  function openDirectionFinder() {
    setToast("Opening direction finder...");
  }

  useEffect(() => {
    reload().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to load workspace.")).finally(() => setLoading(false));
  }, [reload]);

  const filteredAssets = useMemo(() => {
    const query = search.trim().toLowerCase();
    return assets.filter((asset) => {
      const matchesSearch = !query || [asset.name, asset.code, asset.type, asset.project?.name ?? ""].some((value) => value.toLowerCase().includes(query));
      const matchesStatus = statusFilter === "ALL" || asset.status === statusFilter;
      return matchesSearch && matchesStatus && visibleAssetTypes.has(asset.type);
    });
  }, [assets, search, statusFilter, visibleAssetTypes]);

  const selectedAsset = assets.find((asset) => asset.id === selectedId) ?? null;
  const canManage = isAdminRole(user.role);
  const canChangeAsset = (asset: NetworkAsset) => canManage || (canEditTopology(user.role) && asset.status === "PLANNED");
  // Field mapping engineers (lib/roles.ts canFieldMap): add customers and boxes, move boxes and customers.
  const fieldMapping = !canEditTopology(user.role) && canFieldMap(user.role, user.fieldMapper);
  const canMoveAsset = (asset: NetworkAsset) => canChangeAsset(asset) || (fieldMapping && isFieldMapBoxType(asset.type));
  const addKinds = canEditTopology(user.role) ? assetKinds : fieldMapping ? assetKinds.filter(({ type }) => type === "CUSTOMER" || isFieldMapBoxType(type)) : [];
  const contextAsset = contextMenu ? assets.find((asset) => asset.id === contextMenu.id) ?? null : null;
  const legacyAssetCount = assets.filter((asset) => asset.properties.legacySource === "thinknet-tracker-backup-2026-10-21").length;
  const dataLabel = legacyAssetCount > 0 ? (legacyAssetCount === assets.length ? "LEGACY IMPORT" : "LEGACY + LIVE DATA") : organization.sampleData ? "INCLUDES SAMPLE DATA" : "LIVE DATA";

  const [nmsFocus, setNmsFocus] = useState<{ deviceId: string; interfaceId?: string | null; at: number } | null>(null);
  const openNmsDevice = useCallback((deviceId: string, interfaceId?: string | null) => {
    setNmsFocus({ deviceId, interfaceId: interfaceId ?? null, at: Date.now() });
    setWorkspace("nms");
  }, []);

  // Alert messages link to /?nmsDevice=<id>: open that device once, then tidy the address bar.
  useEffect(() => {
    if (!nmsEnabled) return;
    const params = new URLSearchParams(window.location.search);
    const deviceId = params.get("nmsDevice");
    if (!deviceId || !/^[0-9a-f-]{36}$/i.test(deviceId)) return;
    openNmsDevice(deviceId);
    params.delete("nmsDevice");
    window.history.replaceState(null, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}`);
  }, [nmsEnabled, openNmsDevice]);

  // Team chat: which conversation to open, the badge counts, and the /?chat=<id> deep link from mention e-mails.
  const [chatChannelId, setChatChannelId] = useState<string | null>(null);
  const [chatCounts, setChatCounts] = useState({ unread: 0, mentions: 0 });
  const openChat = useCallback((channelId: string) => {
    setChatChannelId(channelId);
    setWorkspace("chat");
  }, []);
  useEffect(() => {
    if (!chatEnabled) return;
    const params = new URLSearchParams(window.location.search);
    const channelId = params.get("chat");
    if (!channelId || !/^[0-9a-f-]{36}$/i.test(channelId)) return;
    openChat(channelId);
    params.delete("chat");
    window.history.replaceState(null, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}`);
  }, [chatEnabled, openChat]);

  // Staff KPIs: who sees the screen, and a badge for signed appraisals I have not acknowledged.
  const kpiAppraiser = isAdminRole(user.role) || user.role === "FIELD_SUPERVISOR";
  const kpiVisible = kpiEnabled && (kpiAppraiser || isKpiRole(user.role));
  const billingVisible = billingEnabled && canViewBilling(user.role);
  const requestsVisible = billingEnabled && canViewRequests(user.role);
  // The daily billing summary links to /?open=billing; new-request alerts to /?open=requests.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const open = params.get("open");
    if (!(open === "billing" && billingVisible) && !(open === "requests" && requestsVisible)) return;
    setWorkspace(open);
    params.delete("open");
    window.history.replaceState(null, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}`);
  }, [billingVisible, requestsVisible]);
  const [kpiPending, setKpiPending] = useState(0);
  useEffect(() => {
    if (!kpiEnabled || !isKpiRole(user.role)) return;
    const check = () => { fetch("/api/kpi/me/pending", { credentials: "include" }).then((r) => (r.ok ? r.json() : { pending: [] })).then((d: { pending: string[] }) => setKpiPending(d.pending.length)).catch(() => {}); };
    check();
    window.addEventListener(KPI_CHANGED, check);
    return () => window.removeEventListener(KPI_CHANGED, check);
  }, [kpiEnabled, user.role, workspace]);

  function navigateWorkspace(next: Workspace) {
    setWorkspaceAssetId(null);
    setWorkspaceIncidentId(null);
    setWorkspace(next);
    if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false);
  }

  function openPortalIncident(incidentId: string) {
    setWorkspaceAssetId(null);
    setWorkspaceIncidentId(incidentId);
    setWorkspace("incidents");
  }

  function openSurveyWorkspace(assetId: string | null = null) {
    setWorkspaceAssetId(assetId);
    setWorkspace("surveys");
    if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false);
  }

  function openIncidentWorkspace(assetId: string | null = null) {
    setWorkspaceAssetId(assetId);
    setWorkspace("incidents");
    if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false);
  }

  function startGeometryEdit(asset: NetworkAsset) {
    setSelectedId("");
    setGeometryEditId(asset.id);
    setDrawType(asset.type);
    setToast(`Redraw the geometry for ${asset.code}.`);
  }

  async function updateGeometry(asset: NetworkAsset, geometry: GeoJSON.Geometry) {
    const response = await fetch(`/api/assets/${asset.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ geometry, version: asset.version }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Could not update asset geometry.");
    await reload();
    setToast("Asset geometry updated.");
    window.setTimeout(() => setToast(""), 2800);
  }

  function openAssetWorkspace(next: "records" | "connections", asset: NetworkAsset) {
    setWorkspaceAssetId(asset.id);
    setSelectedId("");
    setWorkspace(next);
  }

  function openPopWorkspace(assetId: string) {
    setWorkspaceAssetId(assetId);
    setSelectedId("");
    setWorkspace("pop");
  }

  function startDrawing(type: string) {
    setGeometryEditId(null);
    setVisibleAssetTypes((current) => new Set(current).add(type));
    setDrawType(type);
    setToast(type === "CABLE" ? "Draw your cable path and snap its ends to existing network assets." : type === "CUSTOMER" ? "Click the map to place the customer location." : `Choose a map location for the new ${type.toLowerCase()}.`);
  }

  function toggleAssetType(type: string) {
    const willHide = visibleAssetTypes.has(type);
    if (willHide && selectedAsset?.type === type) setSelectedId("");
    setVisibleAssetTypes((current) => {
      const next = new Set(current);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }

  function resetFilters() {
    setShowCustomers(true);
    setShowHealthOverlay(false);
    setStatusFilter("ALL");
    setSearch("");
    setVisibleAssetTypes(new Set(assetKinds.map(({ type }) => type)));
  }

  function onGeometry(geometry: GeoJSON.Geometry) {
    if (!drawType) return;
    const editTarget = geometryEditId ? assets.find((asset) => asset.id === geometryEditId) : null;
    if (geometryEditId) {
      setGeometryEditId(null);
      setDrawType(null);
      if (!editTarget) {
        setError("The asset being edited is no longer available. Reload the workspace.");
        return;
      }
      updateGeometry(editTarget, geometry).catch((reason) => setError(reason instanceof Error ? reason.message : "Could not update asset geometry."));
      return;
    }
    if (drawType === "CUSTOMER" && movingCustomerId) {
      const id = movingCustomerId;
      setMovingCustomerId(""); setDrawType(null); setToast("");
      if (geometry.type !== "Point") return;
      const [longitude, latitude] = geometry.coordinates as [number, number];
      void fetch(`/api/customers/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ latitude, longitude }) })
        .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Could not move the customer."); setToast("Customer location moved."); await reload(); setSelectedCustomerId(id); })
        .catch((reason) => setError(reason instanceof Error ? reason.message : "Could not move the customer."));
      return;
    }
    if (drawType === "CUSTOMER") {
      if (geometry.type !== "Point") {
        setError("Customer location must be a point.");
        setDrawType(null);
        return;
      }
      const [longitude, latitude] = geometry.coordinates as [number, number];
      setPendingCustomerLocation({ latitude, longitude });
      setShowCreateCustomer(true);
      setDrawType(null);
      setToast("");
      return;
    }
    setPendingAsset({ type: drawType, geometry });
    setShowCreate(true);
    setDrawType(null);
    setToast("");
  }

  async function createAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingAsset) return;
    const form = new FormData(event.currentTarget);
    const payload = {
      code: String(form.get("code")),
      name: String(form.get("name")),
      type: pendingAsset.type,
      status: String(form.get("status")),
      ownership: String(form.get("ownership")),
      projectId: String(form.get("projectId") || "") || null,
      strandCount: pendingAsset.type === "CABLE" ? Number(form.get("strandCount")) : null,
      geometry: pendingAsset.geometry,
      properties: pendingAsset.type === "CABLE" ? { synthetic: true, color: cableColor } : { synthetic: true },
    };
    const response = await fetch("/api/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error ?? "Could not create asset.");
      return;
    }
    setShowCreate(false);
    setPendingAsset(null);
    setSelectedId(data.id);
    await reload();
    setToast(`${data.code} saved to the network.`);
    window.setTimeout(() => setToast(""), 3200);
  }

  async function createCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingCustomerLocation) return;
    const form = new FormData(event.currentTarget);
    const payload = {
      accountRef: String(form.get("accountRef")),
      name: String(form.get("name")),
      phone: String(form.get("phone") || "") || undefined,
      address: String(form.get("address") || "") || undefined,
      latitude: pendingCustomerLocation.latitude,
      longitude: pendingCustomerLocation.longitude,
    };
    const response = await fetch("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error ?? "Could not create customer.");
      return;
    }
    setShowCreateCustomer(false);
    setPendingCustomerLocation(null);
    await reload();
    setToast(`${data.accountRef} · ${data.name} added to the map.`);
    window.setTimeout(() => setToast(""), 3200);
  }

  async function updateStatus(asset: NetworkAsset, status: string) {
    const response = await fetch(`/api/assets/${asset.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, version: asset.version }),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error ?? "Could not update asset.");
      return;
    }
    await reload();
    setToast("Asset status updated.");
    window.setTimeout(() => setToast(""), 2800);
  }

  async function updateAsset(asset: NetworkAsset, input: { code: string; name: string; status: string; ownership: string; projectId: string | null; color?: string }) {
    const { color, status, ...assetInput } = input;
    const response = await fetch(`/api/assets/${asset.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...assetInput,
        ...(canManage ? { status } : {}),
        ...(color ? { properties: { ...asset.properties, color } } : {}),
        version: asset.version,
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error ?? "Could not update asset.");
      return false;
    }
    await reload();
    setToast("Asset updated.");
    window.setTimeout(() => setToast(""), 2800);
    return true;
  }

  async function deleteAsset(asset: NetworkAsset) {
    const confirmed = window.confirm(`Delete ${asset.type.toLowerCase()} "${asset.code} · ${asset.name}"? Linked or operational assets cannot be deleted.`);
    if (!confirmed) return;
    const response = await fetch(`/api/assets/${asset.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: asset.version }),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error ?? "Could not delete asset.");
      return;
    }
    setSelectedId("");
    await reload();
    setToast("Asset deleted.");
    window.setTimeout(() => setToast(""), 2800);
  }

  async function signOut() {
    // Also wipes the field jobs kept on this device (after a warning when some are unsent).
    await signOutHere();
  }

  // Menu items for department menus (lib/departments.ts): label, icon, whether this person may use
  // it here (same checks as the full menu), and its badge. null = not available to them.
  const chatBadge = chatCounts.mentions > 0 ? <span className="nav-badge mention" aria-label={`${chatCounts.mentions} mentions`}>@{chatCounts.mentions}</span> : chatCounts.unread > 0 ? <span className="nav-badge" aria-label={`${chatCounts.unread} unread`}>{chatCounts.unread > 99 ? "99+" : chatCounts.unread}</span> : null;
  const kpiBadge = kpiPending > 0 ? <span className="nav-badge mention" aria-label={`${kpiPending} appraisal${kpiPending === 1 ? "" : "s"} to acknowledge`}>{kpiPending}</span> : null;
  function navFor(key: string): { label: string; icon: React.ReactNode; active: boolean; open: () => void; badge?: React.ReactNode } | null {
    const go = (w: Workspace, label: string, icon: React.ReactNode, show = true, badge?: React.ReactNode) =>
      show ? { label, icon, active: workspace === w, open: () => navigateWorkspace(w), badge } : null;
    switch (key) {
      case "home": return go("home", "Dashboard", <LayoutDashboard size={17} />);
      case "accounts:overview": return billingVisible && canManageFinance(user.role) ? { label: "Financial overview", icon: <LayoutDashboard size={17} />, active: workspace === "accounts" && accountsView === "overview", open: () => { setAccountsView("overview"); navigateWorkspace("accounts"); } } : null;
      case "accounts:desk": return billingVisible && canManageFinance(user.role) ? { label: "Daily takings & close", icon: <Calculator size={17} />, active: workspace === "accounts" && accountsView === "desk", open: () => { setAccountsView("desk"); navigateWorkspace("accounts"); } } : null;
      case "revenue": return go("revenue", "Revenue report", <TrendingUp size={17} />, billingVisible && canManageFinance(user.role));
      case "summary": return go("summary", "Management summary", <PieChart size={17} />, isAdminRole(user.role) || user.role === "ACCOUNTS");
      case "audit": return go("audit", accountsUser ? "Financial audit trail" : "Audit history", accountsUser ? <ReceiptText size={17} /> : <History size={17} />);
      case "billing": return go("billing", accountsUser ? "Customer accounts" : "Subscribers", <Wallet size={17} />, billingVisible);
      case "desk": return go("desk", "Support desk", <Headset size={17} />, billingVisible && canOperateBilling(user.role));
      case "requests": return go("requests", "Connection requests", <UserPlus size={17} />, requestsVisible);
      case "wall": return go("wall", "NOC wall", <MonitorPlay size={17} />, nmsEnabled);
      case "nms": return go("nms", "Network monitoring", <Activity size={17} />, nmsEnabled);
      case "incidents": return go("incidents", "Incidents & maintenance", <AlertTriangle size={17} />, canViewIncidentQueue(user.role));
      case "portal": return go("portal", "Team queue", <HandHelping size={17} />, canViewIncidentQueue(user.role));
      case "reports": return go("reports", "Incident reports", <Gauge size={17} />, canViewIncidentQueue(user.role));
      case "jobs": return go("jobs", "Field jobs", <Hammer size={17} />, canUseFieldJobs(user.role));
      case "inventory": return go("inventory", "Inventory", <Layers3 size={17} />, canViewInventory(user.role));
      case "map": return go("map", "Network map", <Map size={17} />);
      case "projects": return go("projects", "Projects & plans", <FolderKanban size={17} />);
      case "connections": return go("connections", "Connections", <GitBranch size={17} />);
      case "records": return go("records", "Box records", <Users size={17} />);
      case "surveys": return go("surveys", "Surveys & fieldwork", <ClipboardList size={17} />);
      case "pop": return go("pop", "POP management", <RadioTower size={17} />);
      case "closure": return go("closure", "Closure tracking", <MapPin size={17} />);
      case "health": return go("health", "Network health", <HeartPulse size={17} />);
      case "faults": return go("faults", "Fault localization", <Zap size={17} />, otdrEnabled);
      case "roi": return go("roi", "Sales forecast", <TrendingUp size={17} />, roiEnabled && canEditTopology(user.role));
      case "chat": return go("chat", "Team chat", <MessagesSquare size={17} />, chatEnabled, chatBadge);
      case "kpi": return go("kpi", "My performance", <Award size={17} />, kpiVisible, kpiBadge);
      default: return null;
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button className="icon-button sidebar-toggle" aria-label="Toggle navigation" onClick={() => setSidebarOpen(!sidebarOpen)}><Menu size={19} /></button>
          <a className="app-brand" href="#"><span className="app-brand-mark"><Cable size={18} /></span><strong>thinknet</strong><span>fiberops</span></a>
          <span className="topbar-divider" />
          {/* eslint-disable-next-line @next/next/no-img-element -- private per-organization image */}
          {organization.logoUrl && <img className="org-logo" src={organization.logoUrl} alt="" />}
          <span className="org-label" title="Your organization">{organization.name.toUpperCase()}</span>
          {organization.sampleData && <button type="button" className="demo-tag" title={isAdminRole(user.role) ? "This organization still holds the sample data it started with. Remove it under Staff management." : "This organization still holds sample data."} onClick={() => { if (isAdminRole(user.role)) setWorkspace("staff"); }}><span /><b className="demo-tag-long">SAMPLE</b>DATA</button>}
        </div>
        <div className="topbar-right">
          <span className="timezone-label">{accountsUser ? "LAGOS · NGN" : "LAGOS · WGS84"}</span>
          <ThemeToggle />
          <span className="user-avatar">{initials(user.name)}</span>
          <div className="user-info"><strong>{user.name}</strong><span>{user.role.replaceAll("_", " ")}</span></div>
          <button className="icon-button" aria-label="Change password" title="Change password" onClick={() => setPasswordDialogOpen(true)}><KeyRound size={17} /></button>
          <button className="icon-button" aria-label="Security: two-step sign-in and recent sign-ins" title="Security: two-step sign-in and recent sign-ins" onClick={() => setSecurityOpen(true)}><ShieldCheck size={17} /></button>
          <button className="icon-button" aria-label="Sign out" title="Sign out" onClick={signOut}><LogOut size={17} /></button>
        </div>
      </header>
      {passwordSetByAdmin && <PasswordSetByAdminBanner onChange={() => setPasswordDialogOpen(true)} />}
      <AccountPasswordDialog open={passwordDialogOpen} onClose={() => setPasswordDialogOpen(false)} />
      <AccountSecurityDialog open={securityOpen} required={twoFactorSetupRequired} onClose={() => { setSecurityOpen(false); if (twoFactorSetupRequired) window.location.reload(); }} />
      <div className="workspace-layout">
        {sidebarOpen && <aside className="sidebar">
          {department && department.sections.map((section, si) => {
            const items = section.items.map((key) => ({ key, nav: navFor(key) })).filter((i) => i.nav && allowed(i.key.split(":")[0] as Workspace));
            if (!items.length) return null;
            return <div key={section.label} className="nav-group">
              <div className={`sidebar-section-label ${si ? "sidebar-section-spaced" : ""}`}>{section.label}</div>
              {items.map(({ key, nav }) => <button key={key} className={`nav-item ${nav!.active ? "active" : ""}`} onClick={nav!.open}>{nav!.icon}<span>{nav!.label}</span>{nav!.badge}</button>)}
            </div>;
          })}
          {!department && <>
          <div className="sidebar-section-label">WORKSPACE</div>
          {allowed("overview") && <button className={`nav-item ${workspace === "overview" ? "active" : ""}`} onClick={() => navigateWorkspace("overview")}><LayoutDashboard size={17} /><span>Operations overview</span><span className="nav-shortcut">01</span></button>}
          {allowed("map") && <button className={`nav-item ${workspace === "map" ? "active" : ""}`} onClick={() => navigateWorkspace("map")}><Map size={17} /><span>Network map</span><span className="nav-shortcut">02</span></button>}
          {allowed("projects") && <button className={`nav-item ${workspace === "projects" ? "active" : ""}`} onClick={() => navigateWorkspace("projects")}><FolderKanban size={17} /><span>Projects & plans</span><span className="nav-shortcut">03</span></button>}
          {allowed("connections") && <button className={`nav-item ${workspace === "connections" ? "active" : ""}`} onClick={() => navigateWorkspace("connections")}><GitBranch size={17} /><span>Connections</span><span className="nav-shortcut">04</span></button>}
          {allowed("records") && <button className={`nav-item ${workspace === "records" ? "active" : ""}`} onClick={() => navigateWorkspace("records")}><Users size={17} /><span>Box records</span><span className="nav-shortcut">05</span></button>}
          {allowed("surveys") && <button className={`nav-item ${workspace === "surveys" ? "active" : ""}`} onClick={() => navigateWorkspace("surveys")}><ClipboardList size={17} /><span>Surveys & fieldwork</span><span className="nav-shortcut">06</span></button>}
          {allowed("inventory") && canViewInventory(user.role) && <button className={`nav-item ${workspace === "inventory" ? "active" : ""}`} onClick={() => navigateWorkspace("inventory")}><Layers3 size={17} /><span>Inventory</span><span className="nav-shortcut">12</span></button>}
{allowed("pop") && <button className={`nav-item ${workspace === "pop" ? "active" : ""}`} onClick={() => navigateWorkspace("pop")}><RadioTower size={17} /><span>POP management</span><span className="nav-shortcut">13</span></button>}
{allowed("closure") && <button className={`nav-item ${workspace === "closure" ? "active" : ""}`} onClick={() => navigateWorkspace("closure")}><MapPin size={17} /><span>Closure tracking</span><span className="nav-shortcut">14</span></button>}
          {allowed("health") && <button className={`nav-item ${workspace === "health" ? "active" : ""}`} onClick={() => navigateWorkspace("health")}><HeartPulse size={17} /><span>Network health</span><span className="nav-shortcut">15</span></button>}
          {allowed("kpi") && kpiVisible && <button className={`nav-item ${workspace === "kpi" ? "active" : ""}`} onClick={() => navigateWorkspace("kpi")}><Award size={17} /><span>Performance</span>{kpiPending > 0 && <span className="nav-badge mention" aria-label={`${kpiPending} appraisal${kpiPending === 1 ? "" : "s"} to acknowledge`}>{kpiPending}</span>}</button>}
          {allowed("chat") && chatEnabled && <button className={`nav-item ${workspace === "chat" ? "active" : ""}`} onClick={() => navigateWorkspace("chat")}><MessagesSquare size={17} /><span>Team chat</span>{chatCounts.mentions > 0 ? <span className="nav-badge mention" aria-label={`${chatCounts.mentions} mentions`}>@{chatCounts.mentions}</span> : chatCounts.unread > 0 ? <span className="nav-badge" aria-label={`${chatCounts.unread} unread`}>{chatCounts.unread > 99 ? "99+" : chatCounts.unread}</span> : null}</button>}
          {allowed("desk") && billingVisible && canOperateBilling(user.role) && <button className={`nav-item ${workspace === "desk" ? "active" : ""}`} onClick={() => navigateWorkspace("desk")}><Headset size={17} /><span>Support desk</span></button>}
          {allowed("accounts") && billingVisible && canManageFinance(user.role) && <button className={`nav-item ${workspace === "accounts" ? "active" : ""}`} onClick={() => navigateWorkspace("accounts")}><Calculator size={17} /><span>Accounts desk</span></button>}
          {allowed("billing") && billingVisible && <button className={`nav-item ${workspace === "billing" ? "active" : ""}`} onClick={() => navigateWorkspace("billing")}><Wallet size={17} /><span>Subscribers</span></button>}
          {allowed("requests") && requestsVisible && <button className={`nav-item ${workspace === "requests" ? "active" : ""}`} onClick={() => navigateWorkspace("requests")}><UserPlus size={17} /><span>Connection requests</span></button>}
          {allowed("summary") && (isAdminRole(user.role) || user.role === "ACCOUNTS") && <button className={`nav-item ${workspace === "summary" ? "active" : ""}`} onClick={() => navigateWorkspace("summary")}><PieChart size={17} /><span>Management summary</span></button>}
          {allowed("jobs") && canUseFieldJobs(user.role) && <button className={`nav-item ${workspace === "jobs" ? "active" : ""}`} onClick={() => navigateWorkspace("jobs")}><Hammer size={17} /><span>Field jobs</span></button>}
          {allowed("wall") && nmsEnabled && <button className={`nav-item ${workspace === "wall" ? "active" : ""}`} onClick={() => navigateWorkspace("wall")}><MonitorPlay size={17} /><span>NOC wall</span></button>}
          {allowed("nms") && nmsEnabled && <button className={`nav-item ${workspace === "nms" ? "active" : ""}`} onClick={() => navigateWorkspace("nms")}><Activity size={17} /><span>Network monitoring</span><span className="nav-shortcut">18</span></button>}
          {allowed("faults") && otdrEnabled && <button className={`nav-item ${workspace === "faults" ? "active" : ""}`} onClick={() => navigateWorkspace("faults")}><Zap size={17} /><span>Fault localization</span><span className="nav-shortcut">16</span></button>}
          {allowed("roi") && roiEnabled && canEditTopology(user.role) && <button className={`nav-item ${workspace === "roi" ? "active" : ""}`} onClick={() => navigateWorkspace("roi")}><TrendingUp size={17} /><span>Sales forecast</span><span className="nav-shortcut">17</span></button>}
          {allowed("portal") && canViewIncidentQueue(user.role) && <button className={`nav-item ${workspace === "portal" ? "active" : ""}`} onClick={() => navigateWorkspace("portal")}><HandHelping size={17} /><span>Department portal</span><span className="nav-shortcut">11</span></button>}
          {allowed("incidents") && canViewIncidentQueue(user.role) && <button className={`nav-item ${workspace === "incidents" ? "active" : ""}`} onClick={() => navigateWorkspace("incidents")}><AlertTriangle size={17} /><span>Incidents & maintenance</span><span className="nav-shortcut">07</span></button>}
          {platformOperator && <button className={`nav-item ${workspace === "platform" ? "active" : ""}`} onClick={() => navigateWorkspace("platform")}><Building2 size={17} /><span>Platform console</span></button>}
          {canUpdate && <button className={`nav-item ${workspace === "updates" ? "active" : ""}`} onClick={() => navigateWorkspace("updates")}><ArrowUpCircle size={17} /><span>Updates</span></button>}
          {allowed("staff") && isAdminRole(user.role) && <button className={`nav-item ${workspace === "staff" ? "active" : ""}`} onClick={() => navigateWorkspace("staff")}><Users size={17} /><span>Staff management</span></button>}
          {allowed("webhooks") && webhooksEnabled && isAdminRole(user.role) && <button className={`nav-item ${workspace === "webhooks" ? "active" : ""}`} onClick={() => navigateWorkspace("webhooks")}><Webhook size={17} /><span>Webhooks</span></button>}
          {allowed("sla") && canManage && <button className={`nav-item ${workspace === "sla" ? "active" : ""}`} onClick={() => navigateWorkspace("sla")}><Gauge size={17} /><span>Incident SLA targets</span><span className="nav-shortcut">09</span></button>}
          {allowed("audit") && <button className={`nav-item ${workspace === "audit" ? "active" : ""}`} onClick={() => navigateWorkspace("audit")}><History size={17} /><span>Audit history</span><span className="nav-shortcut">08</span></button>}
          {allowed("reports") && canViewIncidentQueue(user.role) && <button className={`nav-item ${workspace === "reports" ? "active" : ""}`} onClick={() => navigateWorkspace("reports")}><Gauge size={17} /><span>Incident reports</span><span className="nav-shortcut">10</span></button>}
          <div className="sidebar-section-label sidebar-section-spaced">OPERATIONS <span>COMING SOON</span></div>
          {futureOperations.map(({ label, icon: Icon, phase }) => <button className="nav-item nav-disabled" key={label} disabled title={`${label} is planned for ${phase}.`}><Icon size={17} /><span>{label}</span></button>)}
          <div className="sidebar-section-label sidebar-section-spaced">RESOURCES <span>COMING SOON</span></div>
          {futureResources.map(({ label, icon: Icon, phase }) => <button className="nav-item nav-disabled" key={label} disabled title={`${label} is planned for ${phase}.`}><Icon size={17} /><span>{label}</span></button>)}
          </>}
          <div className="sidebar-bottom">
            <div className="sidebar-health"><span className="health-dot" /><span><strong>Workspace ready</strong><small>Local database connection</small></span><ChevronDown size={14} /></div>
            <button className="nav-item nav-disabled" disabled title="Administration features are planned for a later phase."><Settings2 size={17} /><span>Administration</span></button>
            <div className="sidebar-version">FIBEROPS <span>{appVersion ? `VERSION ${appVersion}` : ""}</span></div>
          </div>
        </aside>}
        <section className="main-panel">
          {workspace === "home" && department ? <DepartmentHome userName={user.name} onOpen={(w) => navigateWorkspace(w as Workspace)} /> :
          workspace === "updates" && canUpdate ? <UpdatesWorkspace /> :
          workspace === "overview" ? <>{canUpdate && <UpdateBanner onOpen={() => navigateWorkspace("updates")} />}<OperationsOverview role={user.role} onOpenIncidents={() => navigateWorkspace("incidents")} onOpenSurveys={() => navigateWorkspace("surveys")} onOpenAudit={() => navigateWorkspace("audit")} onOpenMap={() => navigateWorkspace("map")} /></> :
          workspace === "portal" && canViewIncidentQueue(user.role) ? <DepartmentPortalWorkspace onOpenIncident={openPortalIncident} /> :
          workspace === "incidents" ? <IncidentsWorkspace assets={assets} currentUserId={user.id} role={user.role} initialAssetId={workspaceAssetId} initialIncidentId={workspaceIncidentId} /> :
          workspace === "platform" && platformOperator ? <PlatformConsole /> :
          workspace === "desk" && billingVisible && canOperateBilling(user.role) ? <SupportDesk canOperate={canOperateBilling(user.role)} canManage={canManageBilling(user.role)} canPay={canTakePayments(user.role)} canFinance={canManageFinance(user.role)} /> :
          workspace === "accounts" && billingVisible && canManageFinance(user.role) ? <AccountsDesk canOperate={canOperateBilling(user.role)} canManage={canManageBilling(user.role)} {...(accountsUser ? { view: accountsView, onView: setAccountsView } : {})} /> :
          workspace === "revenue" && billingVisible && canManageFinance(user.role) ? <div className="bill-workspace"><div className="workspace-title"><span className="eyebrow">FINANCE</span><h1>Revenue report</h1>
            <p className="bill-lead">A month&apos;s billing against collections, payments by method, revenue by plan and by router, customers gained and lost, and who has been suspended longest. Download as CSV.</p></div><BillingReports /></div> :
          workspace === "wall" && nmsEnabled ? <NocWall canNote={canOperateNms(user.role)} canManage={canManageNms(user.role)} onOpenDevice={openNmsDevice} meId={user.id} /> :
          workspace === "staff" && isAdminRole(user.role) ? <StaffManagementWorkspace modules={modules} sampleData={organization.sampleData} logoUrl={organization.logoUrl ?? null} /> :
          workspace === "webhooks" && webhooksEnabled && isAdminRole(user.role) ? <WebhooksWorkspace /> :
          workspace === "kpi" && kpiVisible ? <KpiWorkspace me={{ id: user.id, name: user.name, role: user.role }} isAppraiser={kpiAppraiser} isAdmin={isAdminRole(user.role)} hasKpi={isKpiRole(user.role)} /> :
          workspace === "chat" && chatEnabled ? <ChatWorkspace me={{ id: user.id, name: user.name, role: user.role }} initialChannelId={chatChannelId} onActiveChange={setChatChannelId} onOpenDevice={nmsEnabled ? openNmsDevice : undefined} /> :
          workspace === "requests" && requestsVisible ? <RequestsWorkspace /> :
          workspace === "jobs" && canUseFieldJobs(user.role) ? <JobsWorkspace /> :
          workspace === "summary" && (isAdminRole(user.role) || user.role === "ACCOUNTS") ? <SummaryWorkspace canExportBilling={canManageFinance(user.role) && billingVisible} /> :
          workspace === "billing" && billingVisible ? <BillingWorkspace canOperate={canOperateBilling(user.role)} canManage={canManageBilling(user.role)} canReply={canOperateBilling(user.role) || user.role === "NOC_ENGINEER"} canPay={canTakePayments(user.role)} canFinance={canManageFinance(user.role)} financeOnly={accountsUser} /> :
          workspace === "nms" && nmsEnabled ? <NmsWorkspace canOperate={canOperateNms(user.role)} canManage={canManageNms(user.role)} sites={assets} focus={nmsFocus} grafanaUrl={grafanaUrl} /> :
          workspace === "reports" && canViewIncidentQueue(user.role) ? <IncidentReportsWorkspace /> :
          workspace === "sla" && canManage ? <IncidentSlaWorkspace /> :
          workspace === "surveys" ? <SurveysWorkspace assets={assets} currentUserId={user.id} role={user.role} initialAssetId={workspaceAssetId} /> :
          workspace === "inventory" && canViewInventory(user.role) ? <InventoryWorkspace /> :
workspace === "pop" ? <PopWorkspace initialSelectedId={workspaceAssetId} /> :
workspace === "closure" ? <ClosureWorkspace /> :
          workspace === "roi" && roiEnabled && canEditTopology(user.role) ? <SalesForecastWorkspace projects={projects.map(({ id, code, name }) => ({ id, code, name }))} onOpenMap={() => navigateWorkspace("map")} /> :
          workspace === "faults" && otdrEnabled ? <FaultLocalizationWorkspace boxes={assets.filter((asset) => asset.type !== "CABLE")} canUpload={canAnalyzeOtdr(user.role)} onShowOnMap={showFaultOnMap} /> :
          workspace === "health" ? <NetworkHealthWorkspace onOpenClosures={() => navigateWorkspace("closure")} onOpenMap={() => { setShowHealthOverlay(true); navigateWorkspace("map"); }} /> :
          workspace === "audit" ? <AuditHistoryWorkspace finance={accountsUser} /> :
            workspace === "records" ? <RecordsWorkspace assets={assets} canEdit={EDIT_ROLES.includes(user.role)} canManage={canManage} canReserve={canReservePorts(user.role)} initialBoxId={workspaceAssetId} onImported={() => reload().catch((reason) => setError(reason instanceof Error ? reason.message : "Imported, but the asset list could not be refreshed."))} /> :
            workspace === "connections" ? <ConnectionsWorkspace boxes={assets.filter((asset) => asset.type !== "CABLE")} canEdit={EDIT_ROLES.includes(user.role)} canManage={canManage} initialAssetId={workspaceAssetId} /> :
            workspace === "projects" ? <ProjectsWorkspace projects={projects} assets={assets} regions={regions} user={user} onOpenMap={() => navigateWorkspace("map")} onReloadProjects={reload} /> :
              <div className="map-workspace">
                <div className="map-toolbar">
                  <div className="workspace-title"><span className="eyebrow">NETWORK OVERVIEW</span><h1>Map workspace</h1></div>
                  <div className="toolbar-actions">
                    <div className="search-box"><Search size={16} /><input aria-label="Search assets" placeholder="Search assets, IDs…" value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>⌘ K</kbd></div>
                    <div className="export-menu"><a className="soft-button export-button" href="/api/exports/assets?format=geojson"><Download size={15} /> GeoJSON</a><a className="soft-button export-button" href="/api/exports/assets?format=csv"><Download size={15} /> CSV</a><a className="soft-button export-button" href="/api/exports/assets?format=kml"><Download size={15} /> KML</a></div>
                  </div>
                </div>
                {error && <div className="error-banner" role="alert"><AlertTriangle size={16} />{error}<button onClick={() => setError("")}><X size={15} /></button></div>}
                <div className="map-stage">
                  <MapCanvas assets={filteredAssets} snapAssets={assets.filter((asset) => visibleAssetTypes.has(asset.type))} allAssets={assets} customers={showCustomers ? customers : []} healthOverlay={healthOverlayAvailable && showHealthOverlay} predictiveHealth={predictiveHealth} otdrFaults={otdrEnabled && showOtdrFaults ? otdrFaults : []} focus={mapFocus} drawType={drawType} cableColor={cableColor} pendingGeometry={showCreate ? pendingAsset?.geometry ?? null : null} onGeometry={onGeometry} onSelect={(id) => { setContextMenu(null); setEditOnOpenId(""); setSelectedCustomerId(""); setSelectedId(id); }} onSelectCustomer={(id) => { setContextMenu(null); setSelectedId(""); setSelectedCustomerId(id); }} onContextMenu={setContextMenu} />
                  <div className="map-intro-card">
                    <div className="intro-icon"><MapPin size={17} /></div>
                    <div><strong>Lagos–Ogun axis</strong><span>Alagbole · Akute · Ajuwon · Lambe</span></div>
                    <span className="demo-chip">{dataLabel}</span>
                  </div>
                  {addKinds.length > 0 && <div className="map-create-tools">
                    <span className="tools-label">ADD TO MAP</span>
                    {addKinds.map(({ type, label, icon: Icon, color }) => <button key={type} className={`map-tool ${drawType === type ? "selected" : ""}`} onClick={() => drawType === type ? setDrawType(null) : startDrawing(type)} title={type === "CABLE" ? "Draw cable between two points" : `Add ${label} at a map location`}><span className={`tool-icon ${color}`}><Icon size={15} /></span><span>{label}</span><Plus size={13} /></button>)}
                    {drawType === "CABLE" && <div className="cable-color-panel"><span className="tools-label">CABLE COLOUR</span><ColorSwatches value={cableColor} onChange={setCableColor} /></div>}
                  </div>}
                  <div className="map-side-panel">
                    <div className="map-panel-header"><span><SlidersHorizontal size={15} /> Layers & filters</span><button className="icon-button small" title="Reset filters and layers" aria-label="Reset filters and layers" onClick={resetFilters}><Filter size={14} /></button></div>
                    <label className="filter-label" htmlFor="status-filter">Deployment status</label>
                    <select id="status-filter" className="select-input compact" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                      <option value="ALL">All statuses</option><option value="PLANNED">Planned</option><option value="INSTALLED">Installed</option><option value="COMMISSIONED">Commissioned</option><option value="DAMAGED">Damaged</option><option value="RETIRED">Retired</option>
                    </select>
                    <div className="layer-list">
                      {/* Customers are not assets; they have their own toggle below. */}
                      {assetKinds.filter(({ type }) => type !== "CUSTOMER").map(({ type, layerLabel, color }) => {
                        const visible = visibleAssetTypes.has(type);
                        const layerAssets = assets.filter((asset) => asset.type === type);
                        const open = expandedLayer === type;
                        return <div key={type} className={`layer-group ${open ? "open" : ""}`}><div className="layer-row-wrap"><button type="button" className={`layer-row ${visible ? "active" : "hidden"}`} aria-pressed={visible} aria-label={`${visible ? "Hide" : "Show"} ${layerLabel}`} title={`${visible ? "Hide" : "Show"} ${layerLabel}`} onClick={() => toggleAssetType(type)}>
                          <span className={`layer-check ${visible ? "checked" : ""}`}>{visible && <Check size={11} />}</span>
                          <span className={`layer-swatch ${color}`} style={BOX_TYPE_COLORS[type] ? { background: BOX_TYPE_COLORS[type] } : undefined} />
                          <span>{layerLabel}</span>
                          <small>{layerAssets.length}</small>
                        </button>
                        <button type="button" className="layer-expand" disabled={!layerAssets.length} aria-expanded={open} aria-label={`${open ? "Hide" : "List"} ${layerLabel}`} title={layerAssets.length ? `${open ? "Hide" : "List"} ${layerLabel} and go to one` : "None yet"} onClick={() => setExpandedLayer(open ? null : type)}><ChevronDown size={12} /></button></div>
                        {open && <LayerAssetList label={layerLabel} assets={layerAssets} statusFilter={statusFilter} selectedId={selectedId} onGo={goToAsset} onToast={setToast} />}
                        </div>;
                      })}
                    </div>
                    <button type="button" className={`layer-row customer-layer ${showCustomers ? "active" : "hidden"}`} aria-pressed={showCustomers} aria-label={`${showCustomers ? "Hide" : "Show"} customers`} title="Customer locations and their path to the PoP" onClick={() => setShowCustomers((value) => !value)}>
                      <span className={`layer-check ${showCustomers ? "checked" : ""}`}>{showCustomers && <Check size={11} />}</span>
                      <span className="layer-swatch star" />
                      <span>Customers</span>
                      <small>{customers.length}</small>
                    </button>
                    {healthOverlayAvailable && <button type="button" className={`layer-row health-layer ${showHealthOverlay ? "active" : "hidden"}`} aria-pressed={showHealthOverlay} aria-label={`${showHealthOverlay ? "Hide" : "Show"} at-risk overlay`} title="Rings around closures and customers flagged by the nightly predictive-health forecasts" onClick={() => setShowHealthOverlay((value) => !value)}>
                      <span className={`layer-check ${showHealthOverlay ? "checked" : ""}`}>{showHealthOverlay && <Check size={11} />}</span>
                      <span className="layer-swatch ring" />
                      <span>At-risk overlay</span>
                      <small>{countAtRisk(filteredAssets, showCustomers ? customers : [], predictiveHealth)}</small>
                    </button>}
                    {otdrEnabled && <button type="button" className={`layer-row ${showOtdrFaults ? "active" : "hidden"}`} aria-pressed={showOtdrFaults} aria-label={`${showOtdrFaults ? "Hide" : "Show"} OTDR faults`} title="Unresolved faults located from uploaded OTDR traces" onClick={() => setShowOtdrFaults((value) => !value)}>
                      <span className={`layer-check ${showOtdrFaults ? "checked" : ""}`}>{showOtdrFaults && <Check size={11} />}</span>
                      <span className="layer-swatch otdr-fault" />
                      <span>OTDR faults</span>
                      <small>{otdrFaults.length}</small>
                    </button>}
                    {healthOverlayAvailable && showHealthOverlay && <div className="layer-legend health-legend"><span className="filter-label">AT-RISK KEY</span>{(Object.keys(HEALTH_LEVEL_LABELS) as Array<keyof typeof HEALTH_LEVEL_LABELS>).filter((level) => level !== "medium" || predictiveHealth.customers).map((level) => <div className="legend-row" key={level}><i className={`health-ring-swatch ${level}`} />{HEALTH_LEVEL_LABELS[level]}</div>)}{otdrEnabled && showOtdrFaults && <div className="legend-row"><i className="otdr-fault-swatch" />OTDR fault</div>}</div>}
                    {otdrEnabled && showOtdrFaults && !(healthOverlayAvailable && showHealthOverlay) && otdrFaults.length > 0 && <div className="layer-legend health-legend"><span className="filter-label">FAULT KEY</span><div className="legend-row"><i className="otdr-fault-swatch" />OTDR fault (unresolved)</div></div>}
                    <div className="layer-legend"><span className="filter-label">BOX KEY (FILL)</span>{[["POP", "PoP"], ["FDT", "FDT"], ["FAT", "FAT"], ["CLOSURE", "Closure / dome"], ["ODF", "ODF"]].map(([type, label]) => <div className="legend-row" key={type}><i style={{ background: BOX_TYPE_COLORS[type] }} />{label}</div>)}
                      <span className="filter-label">STATUS (RING, CABLE COLOUR)</span>{[["COMMISSIONED", "Commissioned (white ring)"], ["INSTALLED", "Installed"], ["PLANNED", "Planned"], ["DAMAGED", "Damaged"]].map(([status, label]) => <div className="legend-row" key={status}><i style={status === "COMMISSIONED" ? { background: statusColor(status) } : { background: "transparent", boxShadow: `0 0 0 2px ${statusColor(status)}` }} />{label}</div>)}</div>
                  </div>
                  <div className="map-bottom-card"><span><strong>{filteredAssets.length}</strong> assets visible</span><span className="bottom-card-divider" /><span><span className="health-dot" /> {filteredAssets.filter((asset) => asset.status === "COMMISSIONED").length} commissioned</span><span className="synthetic-caption">{dataLabel}</span></div>
                  {drawType && <div className="draw-instruction">{geometryEditId ? <>Editing asset geometry. {drawType === "CABLE" ? "Click to retrace the cable path and finish at its endpoint." : `Click to place the ${drawType.toLowerCase()} at its new location.`}</> : drawType === "CABLE" ? <><span className="draw-step">1</span> Click to trace the cable path. Click near a node or cable end to snap; finish at a connected asset where possible.</> : <>Click map to place {drawType.toLowerCase()}</>} <button onClick={() => { setDrawType(null); setGeometryEditId(null); setToast(""); }} aria-label={geometryEditId ? "Cancel geometry edit" : "Cancel placement"}><X size={14} /></button></div>}
                  {contextMenu && contextAsset && <AssetContextMenu asset={contextAsset} x={contextMenu.x} y={contextMenu.y}                   canChange={canChangeAsset(contextAsset)} canMove={canMoveAsset(contextAsset)}
                    onClose={() => setContextMenu(null)}
                    onDetails={() => { setEditOnOpenId(""); setSelectedId(contextAsset.id); setContextMenu(null); }}
                    onEdit={() => { setEditOnOpenId(contextAsset.id); setSelectedId(contextAsset.id); setContextMenu(null); }}
                    onGeometry={() => { setContextMenu(null); startGeometryEdit(contextAsset); }}
                    onDelete={() => { setContextMenu(null); void deleteAsset(contextAsset); }} />}
                  {loading && <div className="map-loading">Loading network…</div>}
                  {selectedCustomerId && customers.find((c) => c.id === selectedCustomerId) && <CustomerMapPanel key={selectedCustomerId} customer={customers.find((c) => c.id === selectedCustomerId)!} canEdit={canManage} canMove={canManage || fieldMapping}
                    onClose={() => setSelectedCustomerId("")}
                    onMove={() => { setMovingCustomerId(selectedCustomerId); setDrawType("CUSTOMER"); setToast("Click the customer's new location on the map."); }}
                    onSaved={async (message) => { setToast(message); await reload(); }}
                    onError={setError} />}
                  {selectedAsset && <AssetDrawer key={`${selectedAsset.id}-${editOnOpenId === selectedAsset.id}`} asset={selectedAsset} projects={projects} canManage={canManage} canChange={canChangeAsset(selectedAsset)} canMove={canMoveAsset(selectedAsset)} startEditing={editOnOpenId === selectedAsset.id} canCreateSurvey={canEditTopology(user.role)} canReportIncident={canReportIncidents(user.role)} onClose={() => setSelectedId("")} onStatus={updateStatus} onUpdate={updateAsset} onDelete={deleteAsset} onEditGeometry={startGeometryEdit} onOpenBoxRecords={(asset) => openAssetWorkspace("records", asset)} onOpenConnections={(asset) => openAssetWorkspace("connections", asset)} onCreateSurvey={(asset) => openSurveyWorkspace(asset.id)} onReportIncident={(asset) => openIncidentWorkspace(asset.id)} onOpenPopDetail={(asset) => openPopWorkspace(asset.id)} />}
                  {showCreate && pendingAsset && <CreateAssetModal type={pendingAsset.type} fieldMapping={fieldMapping} projects={projects} cableColor={cableColor} onCableColor={setCableColor} onCancel={() => { setShowCreate(false); setPendingAsset(null); }} onSubmit={createAsset} />}
                  {showCreateCustomer && pendingCustomerLocation && <CreateCustomerModal location={pendingCustomerLocation} onCancel={() => { setShowCreateCustomer(false); setPendingCustomerLocation(null); }} onSubmit={createCustomer}
                    onPlaceExisting={async (id, name) => {
                      const r = await fetch(`/api/customers/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pendingCustomerLocation) });
                      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Could not place the customer.");
                      setShowCreateCustomer(false); setPendingCustomerLocation(null); setToast(`${name} placed on the map.`); await reload();
                    }} />}

<div id="direction-overlay" style={{position: "absolute", top: "20px", right: "20px", zIndex: 100, background: "var(--card)", border: "1px var(--border)", borderRadius: "8px", padding: "1rem", minWidth: "200px", display: "none"}}>
  <div style={{fontSize: "0.875rem", fontWeight: 500, marginBottom: "0.75rem"}}>Directions to Asset</div>
  <div id="direction-asset-info" style={{fontSize: "0.75rem", color: "var(--muted)", marginBottom: "1rem", minHeight: "1.25rem"}}></div>
  <div>
    <span id="direction-from">From: --</span><br/>
    <span id="direction-to">To: --</span><br/>
    <span id="direction-distance">Distance: -- m</span><br/>
    <span id="direction-duration">Est. time: -- min</span>
  </div>
  <button id="direction-close" style={{width: "100%", marginTop: "0.5rem", padding: "0.5rem", background: "var(--accent)", color: "white", border: "none", borderRadius: "4px", fontSize: "0.875rem", cursor: "pointer"}}>Close</button>
</div>
                  {toast && <div className="toast-success"><Check size={16} />{toast}</div>}
                </div>
                <div className="map-footer"><span><span className="health-dot" /> {legacyAssetCount ? "LOCAL DEMO + LEGACY DATA · NOT FOR LIVE OPERATIONS" : "DEMONSTRATION NETWORK · NOT OPERATIONAL INFRASTRUCTURE"}</span><span>Basemap attribution shown on map <span className="footer-sep">·</span> Coordinates WGS84 <span className="footer-sep">·</span> Length units m / km</span></div>
              </div>}
        </section>
      </div>
      {(nmsEnabled || chatEnabled) && <LiveStream />}
      {nmsEnabled && <NmsAlertWatcher onOpenDevice={openNmsDevice} />}
      {chatEnabled && <ChatWatcher activeChannelId={workspace === "chat" ? chatChannelId : null} onCounts={setChatCounts} onOpenChannel={openChat} />}
    </main>
  );
}

type ExistingCustomer = { id: string; accountRef: string; name: string; latitude: number | null };
const squash = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Place a customer: pick one who has no location yet (billing customers), or add a new one only if they are not there. */
function CreateCustomerModal({ location, onCancel, onSubmit, onPlaceExisting }: {
  location: { latitude: number; longitude: number }; onCancel: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onPlaceExisting: (id: string, name: string) => Promise<void>;
}) {
  const accountRef = `CUST-${Date.now().toString().slice(-6)}`;
  const [all, setAll] = useState<ExistingCustomer[] | null>(null);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newName, setNewName] = useState("");
  const [newRef, setNewRef] = useState(accountRef);
  useEffect(() => { fetch("/api/customers").then((r) => (r.ok ? r.json() : [])).then((rows: ExistingCustomer[]) => { setAll(rows); if (!rows.some((c) => c.latitude === null)) setMode("new"); }).catch(() => { setAll([]); setMode("new"); }); }, []);
  const unplaced = (all ?? []).filter((c) => c.latitude === null);
  const q = squash(query);
  const shown = unplaced.filter((c) => !q || squash(c.name).includes(q) || squash(c.accountRef).includes(q)).slice(0, 50);
  // Typing a new customer that already exists (by account number or name) is how copies were made.
  const numberOf = (v: string) => v.match(/IFB[- ]?\d+/i)?.[0].replace(/[- ]/g, "").toUpperCase() ?? null;
  const twin = mode === "new" && (newName.trim().length > 3 || numberOf(newRef)) ? (all ?? []).find((c) => {
    const n = numberOf(newRef);
    return (n && (numberOf(c.name) === n || numberOf(c.accountRef) === n)) || (newName.trim().length > 3 && squash(c.name).includes(squash(newName)));
  }) : undefined;
  const place = async (c: ExistingCustomer) => {
    setBusy(true); setError("");
    try { await onPlaceExisting(c.id, c.name); } catch (e) { setError(e instanceof Error ? e.message : "Could not place the customer."); setBusy(false); }
  };
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
    <form className="asset-modal" onSubmit={onSubmit}>
      <div className="modal-header"><div><span className="eyebrow">CUSTOMER LOCATION</span><h2>Place a customer here</h2></div><button type="button" className="icon-button" onClick={onCancel} aria-label="Close"><X size={18} /></button></div>
      <div className="modal-body">
        <div className="geometry-note"><MapPin size={14} /> {location.latitude.toFixed(6)}, {location.longitude.toFixed(6)} (WGS84)</div>
        <div className="splice-tabs small" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "existing"} className={mode === "existing" ? "active" : ""} onClick={() => setMode("existing")}>Existing customer ({all ? unplaced.length : "…"} without a location)</button>
          <button type="button" role="tab" aria-selected={mode === "new"} className={mode === "new" ? "active" : ""} onClick={() => setMode("new")}>New customer</button>
        </div>
        {mode === "existing" ? <>
          <input className="text-input" placeholder="Search name or account (e.g. IFB207)" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus aria-label="Search customers without a location" />
          <ul className="place-customer-list">
            {all === null ? <li className="subtle-note">Loading…</li> : !shown.length ? <li className="subtle-note">{unplaced.length ? "Nobody matches. If they are new, use New customer." : "Every customer already has a location."}</li>
              : shown.map((c) => <li key={c.id}><span><strong>{c.name}</strong><small>{c.accountRef}</small></span>
                <button type="button" className="soft-button" disabled={busy} onClick={() => void place(c)}><MapPin size={13} /> Place here</button></li>)}
          </ul>
          {error && <div className="form-error" role="alert">{error}</div>}
        </> : <>
          <label className="field-label" htmlFor="customer-name">Customer name</label>
          <input className="text-input" id="customer-name" name="name" placeholder="e.g. John Doe" required autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} />
          <label className="field-label" htmlFor="customer-account">Account reference</label>
          <input className="text-input" id="customer-account" name="accountRef" required value={newRef} onChange={(e) => setNewRef(e.target.value)} />
          {twin && <div className="form-error" role="alert">{twin.name} ({twin.accountRef}) already exists{twin.latitude === null ? " without a location" : ""}. {twin.latitude === null ? <button type="button" className="text-action" onClick={() => void place(twin)}>Place them here instead</button> : "Check before adding a second record."}</div>}
          <label className="field-label" htmlFor="customer-phone">Phone</label>
          <input className="text-input" id="customer-phone" name="phone" placeholder="e.g. +234 800 000 0000" />
          <label className="field-label" htmlFor="customer-address">Address</label>
          <input className="text-input" id="customer-address" name="address" placeholder="e.g. 123 Main Street, Lagos" />
        </>}
      </div>
      <div className="modal-actions"><button type="button" className="soft-button" onClick={onCancel}>Cancel</button>
        {mode === "new" && <button className="primary-button" type="submit"><Check size={15} /> Save new customer</button>}</div>
    </form>
  </div>;
}

function AssetContextMenu({ asset, x, y, canChange, canMove, onClose, onDetails, onEdit, onGeometry, onDelete }: {
  asset: NetworkAsset; x: number; y: number; canChange: boolean; canMove: boolean;
  onClose: () => void; onDetails: () => void; onEdit: () => void; onGeometry: () => void; onDelete: () => void;
}) {
  useEffect(() => {
    const close = () => onClose();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", close);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", close); };
  }, [onClose]);
  return <div className="map-context-menu" role="menu" style={{ left: x, top: y }} onPointerDown={(event) => event.stopPropagation()} onContextMenu={(event) => event.preventDefault()}>
    <div className="context-menu-title"><strong>{asset.name || asset.code}</strong><span>{asset.type} · {asset.status}</span></div>
    <button type="button" role="menuitem" onClick={onDetails}><MapPin size={13} /> View details</button>
    <button type="button" role="menuitem" disabled={!canChange} onClick={onEdit}><Settings2 size={13} /> Edit details</button>
    <button type="button" role="menuitem" disabled={!canMove} onClick={onGeometry}><Compass size={13} /> {asset.type === "CABLE" ? "Re-route cable" : "Move on map"}</button>
    <button type="button" role="menuitem" className="danger-action" disabled={!canChange} onClick={onDelete}><Trash2 size={13} /> Delete from design</button>
    {!canChange && <p>{canMove ? "Field mapping: you can move this box to its real position." : "Only planned assets can be changed by planners; operational assets need an administrator."}</p>}
  </div>;
}

function ColorSwatches({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return <div className="color-swatches" role="radiogroup" aria-label="Cable colour">
    {CABLE_COLORS.map(({ value: color, label }) => <button key={color} type="button" role="radio" aria-checked={value === color} aria-label={label} title={label} className={`color-swatch ${value === color ? "selected" : ""}`} style={{ background: color }} onClick={() => onChange(color)} />)}
  </div>;
}

function CreateAssetModal({ type, fieldMapping = false, projects, cableColor, onCableColor, onCancel, onSubmit }: { type: string; fieldMapping?: boolean; projects: Project[]; cableColor: string; onCableColor: (color: string) => void; onCancel: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const prefix = { POP: "POP", CABLE: "CAB", CLOSURE: "CLS", TERMINAL: "FAT" }[type] ?? type;
  const code = `${prefix}-${Date.now().toString().slice(-5)}`;
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
    <form className="asset-modal" onSubmit={onSubmit}>
      <div className="modal-header"><div><span className="eyebrow">NEW NETWORK ASSET</span><h2>Add {type.toLowerCase()}</h2></div><button type="button" className="icon-button" onClick={onCancel} aria-label="Close"><X size={18} /></button></div>
      <div className="modal-body">
        <label className="field-label" htmlFor="asset-name">Asset name</label><input className="text-input" id="asset-name" name="name" placeholder={type === "POP" ? "e.g. Lambe PoP" : type === "CABLE" ? "e.g. Lambe distribution · 48F" : `e.g. Akute ${type.toLowerCase()} 02`} required autoFocus />
        <label className="field-label" htmlFor="asset-code">Asset identifier</label><input className="text-input" id="asset-code" name="code" defaultValue={code} required />
        {type === "CABLE" && <><label className="field-label" htmlFor="strand-count">Strand count</label><select className="select-input" id="strand-count" name="strandCount" defaultValue="24">{[4, 6, 8, 12, 24, 48, 72, 96, 144].map((count) => <option key={count} value={count}>{count} strands</option>)}</select><span className="field-label">Cable colour</span><ColorSwatches value={cableColor} onChange={onCableColor} /></>}
        <div className="form-row"><div><label className="field-label" htmlFor="asset-status">Status</label><select className="select-input" id="asset-status" name="status" defaultValue="PLANNED"><option value="PLANNED">Planned</option><option value="INSTALLED">Installed</option>{!fieldMapping && <option value="COMMISSIONED">Commissioned</option>}</select></div><div><label className="field-label" htmlFor="asset-ownership">Ownership</label><select className="select-input" id="asset-ownership" name="ownership" defaultValue="UNKNOWN"><option value="UNKNOWN">Unverified</option><option value="OWNED">Owned</option><option value="LEASED">Leased</option><option value="PARTNER">Partner</option></select></div></div>
        <label className="field-label" htmlFor="asset-project">Project</label><select className="select-input" id="asset-project" name="projectId" defaultValue=""><option value="">No project assigned</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
        <div className="geometry-note"><MapPin size={14} /> Geometry captured from your map selection. WGS84 coordinates.</div>
      </div>
      <div className="modal-actions"><button type="button" className="soft-button" onClick={onCancel}>Cancel</button><button className="primary-button" type="submit"><Check size={15} /> Save asset</button></div>
    </form>
  </div>;
}

function AssetDrawer({ asset, projects, canManage, canChange, canMove, startEditing, canCreateSurvey, canReportIncident, onClose, onStatus, onUpdate, onDelete, onEditGeometry, onOpenBoxRecords, onOpenConnections, onCreateSurvey, onReportIncident, onOpenPopDetail }: {
  asset: NetworkAsset;
  projects: Project[];
  canManage: boolean;
  canChange: boolean;
  canMove: boolean;
  startEditing: boolean;
  canCreateSurvey: boolean;
  canReportIncident: boolean;
  onClose: () => void;
  onStatus: (asset: NetworkAsset, status: string) => void;
  onUpdate: (asset: NetworkAsset, input: { code: string; name: string; status: string; ownership: string; projectId: string | null; color?: string }) => Promise<boolean>;
  onDelete: (asset: NetworkAsset) => void;
  onEditGeometry: (asset: NetworkAsset) => void;
  onOpenBoxRecords: (asset: NetworkAsset) => void;
  onOpenConnections: (asset: NetworkAsset) => void;
  onCreateSurvey: (asset: NetworkAsset) => void;
  onReportIncident: (asset: NetworkAsset) => void;
  onOpenPopDetail: (asset: NetworkAsset) => void;
}) {
  const [editing, setEditing] = useState(startEditing && canChange);
  const [saving, setSaving] = useState(false);
  const [cableColor, setCableColor] = useState(
    typeof asset.properties.color === "string" && /^#[0-9a-f]{6}$/i.test(asset.properties.color)
      ? asset.properties.color
      : DEFAULT_CABLE_COLOR,
  );
  const coords = asset.geometry.type === "Point" ? asset.geometry.coordinates : asset.geometry.type === "LineString" ? asset.geometry.coordinates[0] : null;
  const technicalDetails: { label: string; value: string }[] = [];
  const addDetail = (key: string, label: string, format: (value: string | number) => string = String) => {
    const value = asset.properties[key];
    if (typeof value === "string" || typeof value === "number") technicalDetails.push({ label, value: format(value) });
  };
  addDetail("estateName", "Estate");
  addDetail("parentFdtName", "Parent FDT");
  addDetail("splitterRatio", "Splitter ratio", (value) => `1:${value}`);
  addDetail("feedingPort", "Feeding port");
  addDetail("portCapacity", "Port capacity");
  addDetail("occupiedPorts", "Occupied ports");
  addDetail("availablePorts", "Available ports");
  addDetail("powerSource", "Power source");
  addDetail("deviceType", "Device type");
  addDetail("model", "Model");
  return <aside className="asset-drawer">
    <div className="drawer-top"><span className="drawer-type-icon"><MapPin size={16} /></span><span className="eyebrow">ASSET DETAILS</span><button className="icon-button" onClick={onClose} aria-label="Close details"><X size={17} /></button></div>
    <span className="asset-code">{asset.code}</span><h2>{asset.name}</h2>
    <div className="drawer-pills"><span className={`state-pill ${statusTone(asset.status)}`}>{asset.status}</span><span className="state-pill state-outline">{asset.ownership === "UNKNOWN" ? "Unverified ownership" : asset.ownership}</span></div>
    <div className="drawer-detail-list">
      <div><span>Asset type</span><strong>{asset.type}</strong></div>
      <div><span>Project</span><strong>{asset.project?.name ?? "Unassigned"}</strong></div>
      <div><span>Location</span><strong>{coords ? `${coords[1].toFixed(5)}°N, ${coords[0].toFixed(5)}°E` : "Route geometry"}</strong></div>
      {asset.strandCount && <div><span>Fiber count</span><strong>{asset.strandCount} strands</strong></div>}
      {technicalDetails.map(({ label, value }) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
      <div><span>Revision</span><strong>v{asset.version}</strong></div>
    </div>
    <AssetAuditHistory assetId={asset.id} />
    <div className="asset-drawer-actions">
      {asset.type === "POP" && <button type="button" className="outline-button" onClick={() => onOpenPopDetail(asset)}><RadioTower size={14} /> Open POP management</button>}
      {BOX_TYPES.includes(asset.type) && <button type="button" className="outline-button" onClick={() => onOpenBoxRecords(asset)}><Users size={14} /> Open box records</button>}
      <button type="button" className="soft-button" onClick={() => onOpenConnections(asset)}><GitBranch size={14} /> Open connections</button>
      {canCreateSurvey && <button type="button" className="soft-button" onClick={() => onCreateSurvey(asset)}><ClipboardList size={14} /> Create asset survey</button>}
      {canReportIncident && <button type="button" className="soft-button" onClick={() => onReportIncident(asset)}><AlertTriangle size={14} /> Report incident</button>}
      {canChange && <button type="button" className="soft-button" onClick={() => setEditing((value) => !value)}>{editing ? "Cancel editing" : "Edit asset"}</button>}
      {canMove && <button type="button" className="soft-button" onClick={() => onEditGeometry(asset)}><MapPin size={14} /> {canChange ? "Edit geometry" : "Move on map"}</button>}
      {canChange && <button type="button" className="soft-button danger-action" onClick={() => onDelete(asset)}><Trash2 size={14} /> Delete asset</button>}
    </div>
    {editing && canChange && <form className="asset-edit-form" onSubmit={async (event) => {
      event.preventDefault();
      setSaving(true);
      const form = new FormData(event.currentTarget);
      try {
        const saved = await onUpdate(asset, {
          code: String(form.get("code") ?? "").trim(),
          name: String(form.get("name") ?? "").trim(),
          status: String(form.get("status") ?? asset.status),
          ownership: String(form.get("ownership") ?? asset.ownership),
          projectId: String(form.get("projectId") ?? "") || null,
          ...(asset.type === "CABLE" ? { color: cableColor } : {}),
        });
        if (saved) setEditing(false);
      } finally {
        setSaving(false);
      }
    }}>
      <label className="field-label" htmlFor="edit-asset-name">Name</label><input className="text-input" id="edit-asset-name" name="name" defaultValue={asset.name} required maxLength={160} />
      <label className="field-label" htmlFor="edit-asset-code">Identifier</label><input className="text-input" id="edit-asset-code" name="code" defaultValue={asset.code} required maxLength={80} />
      <label className="field-label" htmlFor="edit-asset-project">Project</label><select className="select-input" id="edit-asset-project" name="projectId" defaultValue={asset.project?.id ?? ""}><option value="">No project assigned</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
      {asset.type === "CABLE" && <><label className="field-label" htmlFor="edit-cable-color">Cable colour</label><input id="edit-cable-color" className="text-input color-input" type="color" value={cableColor} onChange={(event) => setCableColor(event.target.value)} /></>}
      <div className="form-row">
        {canManage && <div><label className="field-label" htmlFor="edit-asset-status">Status</label><select className="select-input" id="edit-asset-status" name="status" defaultValue={asset.status}><option value="PLANNED">Planned</option><option value="INSTALLED">Installed</option><option value="COMMISSIONED">Commissioned</option><option value="DAMAGED">Damaged</option><option value="RETIRED">Retired</option></select></div>}
        <div><label className="field-label" htmlFor="edit-asset-ownership">Ownership</label><select className="select-input" id="edit-asset-ownership" name="ownership" defaultValue={asset.ownership}><option value="UNKNOWN">Unverified</option><option value="OWNED">Owned</option><option value="LEASED">Leased</option><option value="PARTNER">Partner</option></select></div>
      </div>
      <button className="primary-button full-button" type="submit" disabled={saving}>{saving ? "Saving…" : "Save asset"}</button>
    </form>}
    {asset.properties.deploymentStatusInferred === true && <div className="drawer-callout"><CircleHelp size={15} /><span>Legacy status is inferred from an existing network record. Verify it during a field survey.</span></div>}
    {asset.type === "CABLE" && <div className="drawer-callout"><Cable size={15} /><span>Geographic route saved. Fiber connections are documented separately in the Connections workspace.</span></div>}
    {canManage && <><label className="field-label drawer-status-label" htmlFor="drawer-status">Update deployment status</label>
      <select id="drawer-status" className="select-input compact" value={asset.status} onChange={(event) => onStatus(asset, event.target.value)}>
        <option value="PLANNED">Planned</option><option value="INSTALLED">Installed</option><option value="COMMISSIONED">Commissioned</option><option value="DAMAGED">Damaged</option><option value="RETIRED">Retired</option>
      </select></>}
    <div className="drawer-history"><ShieldCheck size={14} /><span>Changes are recorded in the organization audit log.</span></div>
  </aside>;
}

function projectAssetCount(project: ProjectSummary) {
  return project.assetsCount ?? project._count?.assets ?? 0;
}

function emptyBoqLine(): BoqLineItem {
  return { description: "", unit: "", quantity: 0, unitCost: 0 };
}

type BoqCategory = "cables" | "splitters" | "closures" | "materials" | "permits";

function normalizeBoqDraft(items: BoqItems | undefined): BoqItems {
  const base = items ?? { cables: [], splitters: [], closures: [], materials: [], permits: [], laborHours: 0, laborRate: 0, laborCost: 0, materialCost: 0, permitCost: 0, totalCost: 0, currency: "NGN", notes: "" };
  const normLine = (l: Partial<BoqLineItem> | undefined): BoqLineItem => ({
    description: String(l?.description ?? ""),
    unit: String(l?.unit ?? ""),
    quantity: Number.isFinite(Number(l?.quantity)) ? Math.max(0, Number(l?.quantity)) : 0,
    unitCost: Number.isFinite(Number(l?.unitCost)) ? Math.max(0, Number(l?.unitCost)) : 0,
    ...(l?.notes ? { notes: String(l.notes) } : {}),
  });
  const arr = (v: unknown) => Array.isArray(v) ? (v as Partial<BoqLineItem>[]).map(normLine) : [];
  const cables = arr(base.cables), splitters = arr(base.splitters), closures = arr(base.closures), materials = arr(base.materials), permits = arr(base.permits);
  const materialCost = [...cables, ...splitters, ...closures, ...materials].reduce((s, l) => s + l.quantity * l.unitCost, 0);
  const permitCost = permits.reduce((s, l) => s + l.quantity * l.unitCost, 0);
  const laborHours = Math.max(0, Number(base.laborHours) || 0);
  const laborRate = Math.max(0, Number(base.laborRate) || 0);
  const laborCost = laborHours * laborRate;
  return { cables, splitters, closures, materials, permits, laborHours, laborRate, laborCost, materialCost, permitCost, totalCost: materialCost + laborCost + permitCost, currency: base.currency || "NGN", notes: base.notes || "" };
}

function formatMoney(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

const BOQ_CATEGORIES: Array<{ key: BoqCategory; label: string }> = [
  { key: "cables", label: "Cables" },
  { key: "splitters", label: "Splitters" },
  { key: "closures", label: "Closures" },
  { key: "materials", label: "Other materials" },
  { key: "permits", label: "Permits & rights-of-way" },
];

function BoqEditor({ version, initial, canManage, busy, onSave }: { version: number; initial: BoqItems; canManage: boolean; busy: boolean; onSave: (version: number, items: BoqItems) => Promise<void> | void }) {
  const [draft, setDraft] = useState<BoqItems>(() => normalizeBoqDraft(initial));

  useEffect(() => {
    setDraft(normalizeBoqDraft(initial));
  }, [initial]);

  function updateLine(category: BoqCategory, index: number, field: keyof BoqLineItem, value: string) {
    setDraft((prev) => {
      const lines = [...prev[category]];
      const current = { ...lines[index] };
      if (field === "quantity" || field === "unitCost") current[field] = value === "" ? 0 : Math.max(0, Number(value) || 0);
      else current[field] = value;
      lines[index] = current;
      return normalizeBoqDraft({ ...prev, [category]: lines });
    });
  }
  function addLine(category: BoqCategory) {
    setDraft((prev) => normalizeBoqDraft({ ...prev, [category]: [...prev[category], emptyBoqLine()] }));
  }
  function removeLine(category: BoqCategory, index: number) {
    setDraft((prev) => normalizeBoqDraft({ ...prev, [category]: prev[category].filter((_, i) => i !== index) }));
  }
  function updateField(field: "laborHours" | "laborRate" | "currency" | "notes", value: string) {
    setDraft((prev) => {
      if (field === "laborHours" || field === "laborRate") return normalizeBoqDraft({ ...prev, [field]: value === "" ? 0 : Math.max(0, Number(value) || 0) });
      return normalizeBoqDraft({ ...prev, [field]: value } as BoqItems);
    });
  }

  const totals = draft;
  return <div className="boq-card">
    <div className="boq-card-head"><strong>Version v{version}</strong></div>
    <div className="boq-summary-grid">
      <div className="summary-card"><span>Material cost</span><strong>{formatMoney(totals.materialCost, totals.currency)}</strong></div>
      <div className="summary-card"><span>Labor cost</span><strong>{formatMoney(totals.laborCost, totals.currency)}</strong><small>{totals.laborHours} hrs @ {formatMoney(totals.laborRate, totals.currency)}/hr</small></div>
      <div className="summary-card"><span>Permits &amp; ROW</span><strong>{formatMoney(totals.permitCost, totals.currency)}</strong></div>
      <div className="summary-card"><span>Total cost</span><strong>{formatMoney(totals.totalCost, totals.currency)}</strong><small>{totals.currency}</small></div>
    </div>
    {BOQ_CATEGORIES.map(({ key, label }) => <div key={key} className="boq-section">
      <div className="boq-section-head"><h4>{label}</h4>{canManage && <button className="text-action" type="button" onClick={() => addLine(key)}><Plus size={13} /> Add line</button>}</div>
      {draft[key].length === 0 ? <div className="table-secondary">No {label.toLowerCase()} line items.</div> :
        <div className="table-wrap"><table><thead><tr><th>Description</th><th>Unit</th><th>Qty</th><th>Unit cost</th><th>Line total</th>{canManage && <th />}</tr></thead><tbody>
          {draft[key].map((line, idx) => <tr key={idx}>
            <td>{canManage ? <input className="text-input" value={line.description} onChange={(e) => updateLine(key, idx, "description", e.target.value)} placeholder="Description" /> : (line.description || "—")}</td>
            <td>{canManage ? <input className="text-input" value={line.unit} onChange={(e) => updateLine(key, idx, "unit", e.target.value)} placeholder="e.g. m, pcs" /> : (line.unit || "—")}</td>
            <td>{canManage ? <input className="text-input" type="number" min={0} step="any" value={line.quantity} onChange={(e) => updateLine(key, idx, "quantity", e.target.value)} /> : line.quantity}</td>
            <td>{canManage ? <input className="text-input" type="number" min={0} step="any" value={line.unitCost} onChange={(e) => updateLine(key, idx, "unitCost", e.target.value)} /> : line.unitCost}</td>
            <td>{formatMoney(line.quantity * line.unitCost, totals.currency)}</td>
            {canManage && <td><button className="text-action danger" type="button" onClick={() => removeLine(key, idx)}>Remove</button></td>}
          </tr>)}
        </tbody></table></div>}
    </div>)}
    <div className="boq-labor-grid">
      <div><label className="field-label">Labor hours</label><input className="text-input" type="number" min={0} step="any" value={totals.laborHours} readOnly={!canManage} onChange={(e) => updateField("laborHours", e.target.value)} /></div>
      <div><label className="field-label">Labor rate (per hour)</label><input className="text-input" type="number" min={0} step="any" value={totals.laborRate} readOnly={!canManage} onChange={(e) => updateField("laborRate", e.target.value)} /></div>
      <div><label className="field-label">Currency</label><input className="text-input" value={totals.currency} readOnly={!canManage} onChange={(e) => updateField("currency", e.target.value)} maxLength={10} /></div>
    </div>
    <div><label className="field-label">Notes</label><textarea className="text-input" rows={2} value={totals.notes} readOnly={!canManage} onChange={(e) => updateField("notes", e.target.value)} /></div>
    {canManage && <button className="soft-button" type="button" disabled={busy} onClick={() => void onSave(version, draft)}>Save BOQ v{version}</button>}
  </div>;
}

function ProjectsWorkspace({ projects, assets, regions, user, onOpenMap, onReloadProjects }: { projects: Project[]; assets: NetworkAsset[]; regions: RegionOption[]; user: User; onOpenMap: () => void; onReloadProjects: () => Promise<void> }) {
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectCode, setNewProjectCode] = useState("");
  const [newProjectRegionId, setNewProjectRegionId] = useState("");
  const [newProjectStatus, setNewProjectStatus] = useState("ACTIVE");
  const [newProjectStartDate, setNewProjectStartDate] = useState("");
  const [newProjectTargetDate, setNewProjectTargetDate] = useState("");
  const [newProjectAssetIds, setNewProjectAssetIds] = useState<string[]>([]);
  const [revisionDescription, setRevisionDescription] = useState("");
  const [rejectReason, setRejectReason] = useState<Record<number, string>>({});

  const canManage = canEditTopology(user.role);
  const canApprove = isAdminRole(user.role) || user.role === "NETWORK_PLANNER";

  const loadDetail = useCallback(async (projectId: string) => {
    setDetailLoading(true);
    setDetailError("");
    try {
      const response = await fetch(`/api/projects?projectId=${encodeURIComponent(projectId)}`, { credentials: "include" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Unable to load project details.");
      setDetail(data.project as ProjectDetail);
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Unable to load project details.");
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedProjectId) void loadDetail(selectedProjectId);
    else setDetail(null);
  }, [selectedProjectId, loadDetail]);

  async function postAction(payload: Record<string, unknown>) {
    setActionBusy(true);
    setActionError("");
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const issueMsg = Array.isArray(data.issues) && data.issues.length ? ` (${data.issues[0]?.message ?? "invalid input"})` : "";
        throw new Error((data.error ?? "Project action failed.") + issueMsg);
      }
      await onReloadProjects();
      if (selectedProjectId) await loadDetail(selectedProjectId);
      if (payload.action === "createProject" && data.projectId) {
        setSelectedProjectId(data.projectId);
        setShowCreate(false);
        setNewProjectName("");
        setNewProjectCode("");
        setNewProjectRegionId("");
        setNewProjectStatus("ACTIVE");
        setNewProjectStartDate("");
        setNewProjectTargetDate("");
        setNewProjectAssetIds([]);
      }
      if (payload.action === "createRevision") setRevisionDescription("");
      return data;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Project action failed.");
      return null;
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCreateProject(event: FormEvent) {
    event.preventDefault();
    await postAction({
      action: "createProject",
      name: newProjectName.trim(),
      code: newProjectCode.trim(),
      ...(newProjectRegionId ? { regionId: newProjectRegionId } : { regionId: null }),
      status: newProjectStatus,
      ...(newProjectStartDate ? { startDate: newProjectStartDate } : { startDate: null }),
      ...(newProjectTargetDate ? { targetDate: newProjectTargetDate } : { targetDate: null }),
      assetIds: newProjectAssetIds,
    });
  }

  async function handleCreateRevision(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    await postAction({ action: "createRevision", projectId: detail.id, description: revisionDescription.trim() || undefined });
  }

  async function handleApproval(version: number, status: "APPROVED" | "REJECTED") {
    if (!detail) return;
    const reason = (rejectReason[version] ?? "").trim();
    if (status === "REJECTED" && !reason) {
      setActionError("A rejection reason is required when rejecting a revision.");
      return;
    }
    await postAction({ action: "approveRevision", projectId: detail.id, version, status, ...(status === "REJECTED" ? { rejectionReason: reason } : {}) });
  }

  async function handleSaveBoq(version: number, items: BoqItems) {
    if (!detail) return;
    await postAction({ action: "createBOQ", projectId: detail.id, version, items });
  }

  const pendingVersions = detail ? detail.projectApprovals.filter((a) => a.status === "PENDING").map((a) => a.version) : [];
  const approvedCount = detail ? detail.projectApprovals.filter((a) => a.status === "APPROVED").length : 0;

  return <div className="projects-page">
    <div className="section-heading">
      <div><span className="eyebrow">NETWORK DELIVERY</span><h1>Projects & plans</h1><p>Manage project records, revision workflow, approval gates, and BOQ cost tracking before work joins operational network records.</p></div>
      {canManage && <button className="soft-button" onClick={() => setShowCreate((v) => !v)}><Plus size={15} /> {showCreate ? "Cancel" : "New project"}</button>}
    </div>

    {showCreate && canManage && <section className="panel">
      <div className="panel-heading"><div className="mini-icon blue"><Plus size={17} /></div><div><h2>Create project</h2><p>Set region and schedule, and optionally assign existing assets (PoP, FDT, FAT, Closure, Cable, Terminal, etc.) to the project.</p></div></div>
      <form className="asset-form" onSubmit={handleCreateProject}>
        <div className="boq-labor-grid">
          <div><label className="field-label" htmlFor="new-project-name">Name</label>
          <input className="text-input" id="new-project-name" value={newProjectName} onChange={(e) => setNewProjectName(e.target.value)} required maxLength={160} /></div>
          <div><label className="field-label" htmlFor="new-project-code">Code</label>
          <input className="text-input" id="new-project-code" value={newProjectCode} onChange={(e) => setNewProjectCode(e.target.value)} required maxLength={80} /></div>
          <div><label className="field-label" htmlFor="new-project-status">Status</label>
          <select className="select-input" id="new-project-status" value={newProjectStatus} onChange={(e) => setNewProjectStatus(e.target.value)}>
            <option value="PLANNED">Planned</option><option value="ACTIVE">Active</option><option value="ON_HOLD">On hold</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option>
          </select></div>
          <div><label className="field-label" htmlFor="new-project-region">Region</label>
          <select className="select-input" id="new-project-region" value={newProjectRegionId} onChange={(e) => setNewProjectRegionId(e.target.value)}>
            <option value="">No region</option>
            {regions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></div>
          <div><label className="field-label" htmlFor="new-project-start">Start date</label>
          <input className="text-input" id="new-project-start" type="date" value={newProjectStartDate} onChange={(e) => setNewProjectStartDate(e.target.value)} /></div>
          <div><label className="field-label" htmlFor="new-project-target">Target date</label>
          <input className="text-input" id="new-project-target" type="date" value={newProjectTargetDate} onChange={(e) => setNewProjectTargetDate(e.target.value)} /></div>
        </div>
        <div>
          <label className="field-label" htmlFor="new-project-assets">Inherit existing assets (optional)</label>
          <select className="select-input" id="new-project-assets" multiple size={Math.min(8, Math.max(4, assets.length || 4))} value={newProjectAssetIds} onChange={(e) => setNewProjectAssetIds(Array.from(e.target.selectedOptions, (o) => o.value))}>
            {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.type} · {asset.code} · {asset.name}{asset.project ? ` (currently: ${asset.project.name})` : ""}</option>)}
          </select>
          <small className="table-secondary">Select existing assets (PoP, dome/closure, FDT, FAT, cable, terminal, etc.) to assign to this project on creation. Hold Ctrl/Cmd to select multiple. Assets already linked to another project will be reassigned.</small>
        </div>
        <button className="primary-button" type="submit" disabled={actionBusy || !newProjectName.trim() || !newProjectCode.trim()}>{actionBusy ? "Creating…" : `Create project${newProjectAssetIds.length ? ` & assign ${newProjectAssetIds.length} asset(s)` : ""}`}</button>
      </form>
    </section>}

    <div className="project-summary-row"><div className="summary-card"><span>ACTIVE PROJECTS</span><strong>{projects.filter((project) => project.status === "ACTIVE").length}</strong><small>In this organization</small></div><div className="summary-card"><span>LINKED ASSETS</span><strong>{assets.filter((asset) => asset.project).length}</strong><small>Assigned to projects</small></div><div className="summary-card"><span>PLANNED ASSETS</span><strong>{assets.filter((asset) => asset.status === "PLANNED").length}</strong><small>Not yet installed</small></div></div>

    {actionError && <div className="banner danger"><AlertTriangle size={16} /> {actionError}</div>}

    <section className="panel project-list-panel"><div className="panel-heading project-header"><div className="mini-icon blue"><FolderKanban size={17} /></div><div><h2>Projects</h2><p>Select a project to manage revisions, approval gates, and BOQ cost tracking.</p></div></div>
      {projects.length === 0 ? <div className="empty-state">No projects yet.{canManage ? " Create one above to get started." : ""}</div> :
        <div className="table-wrap"><table><thead><tr><th>Project</th><th>Region</th><th>Status</th><th>Schedule</th><th>Assets</th><th /></tr></thead><tbody>{projects.map((project) => <tr key={project.id} className={selectedProjectId === project.id ? "selected-row" : ""}><td><button className="text-action" onClick={() => setSelectedProjectId(project.id)}><strong>{project.name}</strong></button><small className="table-secondary">{project.code}</small></td><td>{project.region?.name ?? "—"}</td><td><span className={`state-pill ${statusTone(project.status)}`}>{project.status}</span></td><td>{project.startDate || project.targetDate ? `${formatProjectDate(project.startDate)} – ${formatProjectDate(project.targetDate)}` : "—"}</td><td>{projectAssetCount(project)}</td><td><button className="text-action" onClick={onOpenMap}>View assets <ArrowUpRight size={13} /></button></td></tr>)}</tbody></table></div>}
    </section>

    {selectedProjectId && <section className="panel">
      <div className="panel-heading project-header"><div className="mini-icon violet"><History size={17} /></div><div><h2>Project detail</h2><p>Versioned revisions, approval gates, and BOQs (scoped to this organization).</p></div><button className="text-action" onClick={() => { setSelectedProjectId(null); setDetail(null); setDetailError(""); }}>Close</button></div>
      {detailLoading && <div className="empty-state">Loading project details…</div>}
      {detailError && <div className="banner danger"><AlertTriangle size={16} /> {detailError}</div>}
      {detail && !detailLoading && <>
        <div className="project-detail-meta"><strong>{detail.name}</strong> <small className="table-secondary">{detail.code}</small> <span className={`state-pill ${statusTone(detail.status)}`}>{detail.status}</span></div>
        <div className="project-summary-row">
          <div className="summary-card"><span>REVISIONS</span><strong>{detail.projectRevisions.length}</strong><small>{detail.projectRevisions.filter((r) => r.status === "SUBMITTED").length} submitted</small></div>
          <div className="summary-card"><span>APPROVALS</span><strong>{approvedCount}</strong><small>{pendingVersions.length} pending gate(s)</small></div>
          <div className="summary-card"><span>BOQ TOTAL (latest)</span><strong>{detail.projectBoqs.length ? formatMoney(detail.projectBoqs[detail.projectBoqs.length - 1].items.totalCost, detail.projectBoqs[detail.projectBoqs.length - 1].items.currency) : "—"}</strong><small>{detail.projectBoqs.length ? `v${detail.projectBoqs[detail.projectBoqs.length - 1].version}` : "No BOQ"}</small></div>
        </div>

        <section className="panel-section">
          <h3 className="section-heading"><span className="eyebrow">Revision workflow</span></h3>
          <p className="table-secondary">Submitting a revision creates the next version with a paired pending approval gate (server-versioned).</p>
          {canManage && <form className="inline-form" onSubmit={handleCreateRevision}>
            <input className="text-input" placeholder="Revision description (optional)" value={revisionDescription} onChange={(e) => setRevisionDescription(e.target.value)} maxLength={2000} />
            <button className="soft-button" type="submit" disabled={actionBusy}>{actionBusy ? "Working…" : "Submit new revision"}</button>
          </form>}
          {detail.projectRevisions.length === 0 ? <div className="empty-state">No revisions recorded.</div> :
            <div className="table-wrap"><table><thead><tr><th>Version</th><th>Status</th><th>Description</th><th>Created</th></tr></thead><tbody>{detail.projectRevisions.map((rev) => <tr key={rev.id}><td>v{rev.version}</td><td><span className={`state-pill ${statusTone(rev.status)}`}>{rev.status}</span></td><td>{rev.description ?? "—"}</td><td>{new Date(rev.createdAt).toLocaleString()}</td></tr>)}</tbody></table></div>}
        </section>

        <section className="panel-section">
          <h3 className="section-heading"><span className="eyebrow">Approval gates</span></h3>
          {!canApprove && pendingVersions.length > 0 && <div className="drawer-callout"><ShieldCheck size={15} /><span>Pending approvals require an administrator or network planner to decide.</span></div>}
          {detail.projectApprovals.length === 0 ? <div className="empty-state">No approvals recorded.</div> :
            <div className="table-wrap"><table><thead><tr><th>Version</th><th>Status</th><th>Decided</th><th>Reason</th>{canApprove && <th>Action</th>}</tr></thead><tbody>{detail.projectApprovals.map((ap) => <tr key={ap.id}><td>v{ap.version}</td><td><span className={`state-pill ${statusTone(ap.status)}`}>{ap.status}</span></td><td>{ap.approvedAtTimestamp ? new Date(ap.approvedAtTimestamp).toLocaleString() : "—"}</td><td>{ap.rejectionReason ?? "—"}</td>{canApprove && <td>{ap.status === "PENDING" ? <div className="inline-actions"><input className="text-input" placeholder="Reason (if rejecting)" value={rejectReason[ap.version] ?? ""} onChange={(e) => setRejectReason((prev) => ({ ...prev, [ap.version]: e.target.value }))} /><button className="text-action" disabled={actionBusy} onClick={() => void handleApproval(ap.version, "APPROVED")}>Approve</button><button className="text-action danger" disabled={actionBusy} onClick={() => void handleApproval(ap.version, "REJECTED")}>Reject</button></div> : <span className="table-secondary">Decided</span>}</td>}</tr>)}</tbody></table></div>}
        </section>

        <section className="panel-section">
          <h3 className="section-heading"><span className="eyebrow">BOQ & cost tracking</span></h3>
          <p className="table-secondary">Structured line items with server-calculated material, labor, and total costs per revision version.</p>
          {detail.projectBoqs.length === 0 ? <div className="empty-state">No BOQs recorded.</div> :
            <div className="boq-list">{detail.projectBoqs.map((boq) => <BoqEditor key={boq.id} version={boq.version} initial={boq.items} canManage={canManage} busy={actionBusy} onSave={handleSaveBoq} />)}</div>}
          {!canManage && <div className="drawer-callout"><ShieldCheck size={15} /><span>BOQ edits require a topology-editor role.</span></div>}
        </section>

        <section className="panel-section">
          <ProjectProgressBar projectId={selectedProjectId} />
        </section>

        <section className="panel-section">
          <h3 className="section-heading"><span className="eyebrow">Project closeout</span></h3>
          <ProjectCloseoutPanel projectId={selectedProjectId} />
        </section>
      </>}
    </section>}

    <div className="project-footnote"><ArrowDownToLine size={15} /> Export assets as GeoJSON, CSV, or KML from the network map. Phase 3: revision workflow, approval gates, and BOQ cost tracking are managed per version via the Projects API.</div>
  </div>;
}

function formatProjectDate(value: string | null) {
  return value ? new Date(value).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "Not set";
}

function initials(name: string) {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}
function statusColor(status: string) {
  return `var(--map-status-${status.toLowerCase()}, #9ba8b7)`;
}

/** A point to fly to: the point itself, or the middle vertex of a line (cables), or a polygon's first ring vertex. */
function assetFocusPoint(geometry: GeoJSON.Geometry): [number, number] | null {
  const pick = (coords: number[][]) => (coords.length ? coords[Math.floor(coords.length / 2)] : null);
  const c = geometry.type === "Point" ? geometry.coordinates
    : geometry.type === "LineString" ? pick(geometry.coordinates)
    : geometry.type === "MultiLineString" ? pick(geometry.coordinates.flat())
    : geometry.type === "Polygon" ? pick(geometry.coordinates[0] ?? [])
    : null;
  return c && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? [c[0], c[1]] : null;
}

/** "lat, lng" (the order people type into phones and Google Maps). */
const fmtLatLng = (p: [number, number] | number[] | null | undefined) => (p && p.length >= 2 ? `${Number(p[1]).toFixed(6)}, ${Number(p[0]).toFixed(6)}` : "—");

/** Length of a line in metres (haversine), for the cable summary. */
function lineLengthM(coords: number[][]) {
  let m = 0;
  for (let i = 1; i < coords.length; i += 1) {
    const [lng1, lat1] = coords[i - 1], [lng2, lat2] = coords[i];
    const r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
    m += 2 * 6371000 * Math.asin(Math.sqrt(h));
  }
  return m;
}

const LAYER_LIST_LIMIT = 200;

function csvCell(v: string) { return /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v; }

/** The assets of one layer with their coordinates: click to go to one, hover for a summary, copy coordinates, get directions, export. */
function LayerAssetList({ label, assets, statusFilter, selectedId, onGo, onToast }: {
  label: string; assets: NetworkAsset[]; statusFilter: string; selectedId: string; onGo: (asset: NetworkAsset) => void; onToast: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [hover, setHover] = useState<{ asset: NetworkAsset; top: number; right: number } | null>(null);
  const q = query.trim().toLowerCase();
  const shown = assets
    .filter((a) => (statusFilter === "ALL" || a.status === statusFilter) && (!q || a.code.toLowerCase().includes(q) || a.name.toLowerCase().includes(q)))
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  const otherStatus = assets.filter((a) => statusFilter !== "ALL" && a.status !== statusFilter).length;
  const showCard = (asset: NetworkAsset, el: HTMLElement) => { const r = el.getBoundingClientRect(); setHover({ asset, top: r.top, right: window.innerWidth - r.left + 10 }); };
  const copy = async (a: NetworkAsset) => {
    const text = fmtLatLng(assetFocusPoint(a.geometry));
    try { await navigator.clipboard.writeText(text); onToast(`Copied ${a.code}: ${text}`); } catch { onToast(`${a.code}: ${text}`); }
  };
  const exportCsv = () => {
    const rows = [["Code", "Name", "Type", "Status", "Latitude", "Longitude", "Length (m)"]];
    for (const a of shown) {
      const p = assetFocusPoint(a.geometry);
      const len = a.geometry.type === "LineString" ? String(Math.round(lineLengthM(a.geometry.coordinates))) : "";
      rows.push([a.code, a.name, String(a.properties?.equipmentType ?? a.type), a.status, p ? p[1].toFixed(6) : "", p ? p[0].toFixed(6) : "", len]);
    }
    const blob = new Blob(["﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement("a"), { href: url, download: `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-coordinates.csv` });
    link.click();
    URL.revokeObjectURL(url);
  };
  return <div className="layer-assets">
    <div className="layer-assets-tools">
      {assets.length > 6 && <input className="text-input layer-assets-search" placeholder="Find code or name" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={`Find in ${label}`} />}
      <button type="button" className="icon-button small" title={`Download ${label} with coordinates (CSV)`} aria-label={`Download ${label} as CSV`} disabled={!shown.length} onClick={exportCsv}><ArrowDownToLine size={12} /></button>
    </div>
    <ul onMouseLeave={() => setHover(null)}>
      {shown.slice(0, LAYER_LIST_LIMIT).map((a) => {
        const point = assetFocusPoint(a.geometry);
        return <li key={a.id} className={a.id === selectedId ? "selected" : ""} onMouseEnter={(e) => showCard(a, e.currentTarget)}>
          <button type="button" className="layer-asset" onClick={() => onGo(a)} onFocus={(e) => showCard(a, e.currentTarget)} onBlur={() => setHover(null)}>
            <i style={{ background: statusColor(a.status) }} aria-hidden />
            <span className="layer-asset-code">{a.code}</span>
            <span className="layer-asset-coord">{fmtLatLng(point)}</span>
          </button>
          {point && <span className="layer-asset-actions">
            <button type="button" title="Copy coordinates" aria-label={`Copy coordinates of ${a.code}`} onClick={() => void copy(a)}><Copy size={11} /></button>
            <a href={`https://www.google.com/maps/dir/?api=1&destination=${point[1]},${point[0]}`} target="_blank" rel="noreferrer" title="Directions (Google Maps)" aria-label={`Directions to ${a.code}`}><Navigation size={11} /></a>
          </span>}
        </li>;
      })}
    </ul>
    {shown.length > LAYER_LIST_LIMIT && <p className="layer-assets-note">Showing {LAYER_LIST_LIMIT} of {shown.length}: type to narrow.</p>}
    {!shown.length && <p className="layer-assets-note">{q ? "Nothing matches." : "None with this status."}</p>}
    {otherStatus > 0 && !q && <p className="layer-assets-note">{otherStatus} more with other statuses (see Deployment status).</p>}
    {hover && <AssetHoverCard asset={hover.asset} top={hover.top} right={hover.right} />}
  </div>;
}

function AssetHoverCard({ asset, top, right }: { asset: NetworkAsset; top: number; right: number }) {
  const g = asset.geometry;
  const line = g.type === "LineString" ? g.coordinates : null;
  const p = asset.properties ?? {};
  const pop = (p.pop && typeof p.pop === "object" ? p.pop : {}) as Record<string, unknown>;
  const rows: Array<[string, string]> = [["Type", String(p.equipmentType ?? asset.type).replaceAll("_", " ")]];
  rows.push(["Status", asset.status.charAt(0) + asset.status.slice(1).toLowerCase()]);
  if (line) {
    rows.push(["From", fmtLatLng(line[0])], ["To", fmtLatLng(line[line.length - 1])], ["Length", `${Math.round(lineLengthM(line)).toLocaleString("en-GB")} m`]);
  } else {
    rows.push(["Location", fmtLatLng(assetFocusPoint(g))]);
  }
  if (asset.strandCount) rows.push(["Strands", String(asset.strandCount)]);
  if (typeof pop.siteType === "string") rows.push(["Site", pop.siteType.replaceAll("_", " ").toLowerCase()]);
  if (typeof pop.readiness === "string") rows.push(["Readiness", pop.readiness.replaceAll("_", " ").toLowerCase()]);
  if (asset.project) rows.push(["Project", `${asset.project.code} · ${asset.project.name}`]);
  if (asset.ownership && asset.ownership !== "OWNED") rows.push(["Ownership", asset.ownership.replaceAll("_", " ").toLowerCase()]);
  return <div className="asset-hover-card" role="tooltip" style={{ top: Math.max(8, Math.min(top - 6, window.innerHeight - 240)), right }}>
    <strong><i style={{ background: statusColor(asset.status) }} aria-hidden />{asset.code}</strong>
    {asset.name !== asset.code && <span className="asset-hover-name">{asset.name}</span>}
    <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <span className="asset-hover-hint">Click to go to it on the map</span>
  </div>;
}

/** A customer clicked on the map: details, where they are served from, edit and move the pin. */
function CustomerMapPanel({ customer, canEdit, canMove, onClose, onMove, onSaved, onError }: {
  customer: CustomerMapPoint; canEdit: boolean; canMove: boolean; onClose: () => void; onMove: () => void; onSaved: (message: string) => Promise<void>; onError: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ accountRef: customer.accountRef, name: customer.name, address: customer.address ?? "" });
  const save = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/customers/${customer.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountRef: f.accountRef.trim(), name: f.name.trim(), address: f.address.trim() || null }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Could not save the customer.");
      setEditing(false);
      await onSaved("Customer updated.");
    } catch (e) { onError(e instanceof Error ? e.message : "Could not save the customer."); } finally { setBusy(false); }
  };
  const path: Record<string, string> = { CONNECTED: "Traced to the PoP", INCOMPLETE: "Path incomplete in the records", AMBIGUOUS: "Path ambiguous", UNASSIGNED: "Not linked to a FAT or splitter port" };
  return <aside className="asset-drawer customer-map-panel" aria-label={`Customer ${customer.name}`}>
    <div className="drawer-header"><div><span className="eyebrow">CUSTOMER</span><h2>{customer.name}</h2><p>{customer.accountRef}</p></div>
      <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
    {editing ? <div className="customer-map-form">
      <label><span className="field-label">Account</span><input className="text-input" value={f.accountRef} maxLength={60} onChange={(e) => setF({ ...f, accountRef: e.target.value })} /></label>
      <label><span className="field-label">Name</span><input className="text-input" value={f.name} maxLength={160} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label><span className="field-label">Address</span><input className="text-input" value={f.address} maxLength={300} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
      <div className="customer-map-actions"><button type="button" className="primary-button" disabled={busy || !f.name.trim() || !f.accountRef.trim()} onClick={() => void save()}>Save</button>
        <button type="button" className="text-action" onClick={() => setEditing(false)}>Cancel</button></div>
    </div> : <dl className="customer-map-facts">
      <div><dt>Address</dt><dd>{customer.address || "—"}</dd></div>
      <div><dt>Location</dt><dd>{customer.latitude.toFixed(6)}, {customer.longitude.toFixed(6)}</dd></div>
      <div><dt>Served by</dt><dd>{customer.fat ? `${customer.fat.code}${customer.splitter ? ` · ${customer.splitter}` : ""}${customer.portNumber ? ` · port ${customer.portNumber}` : ""}` : "Not linked yet: link a FAT or splitter port in Box records"}</dd></div>
      <div><dt>Path</dt><dd>{path[customer.status] ?? customer.status}{customer.chain.length > 1 ? ` (${customer.chain.map((b) => b.code).join(" → ")})` : ""}</dd></div>
      <div><dt>Account status</dt><dd>{customer.customerStatus.toLowerCase()}</dd></div>
    </dl>}
    {(canEdit || canMove) && !editing && <div className="customer-map-actions">
      {canEdit && <button type="button" className="soft-button" onClick={() => setEditing(true)}>Edit details</button>}
      {canMove && <button type="button" className="soft-button" onClick={onMove}><Compass size={13} /> Move on map</button>}
    </div>}
    {!canEdit && <p className="subtle-note">{canMove ? "Field mapping: you can move this customer to their real location. Administrators edit their details." : "Administrators can edit customers and move them on the map."}</p>}
    <p className="subtle-note">Phone, e-mail and billing details are edited under Subscribers.</p>
  </aside>;
}
