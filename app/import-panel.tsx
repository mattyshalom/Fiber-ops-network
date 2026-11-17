"use client";

import { useMemo, useRef, useState } from "react";
import { Download, FileUp, LoaderCircle, RefreshCw, Upload, X } from "lucide-react";
import {
  CANONICAL_IMPORT_COLUMNS,
  IMPORT_COLUMN_LABELS,
  REQUIRED_IMPORT_COLUMNS,
  type CanonicalImportColumn,
  type ImportColumnMap,
} from "@/lib/staged-import";

type Format = "CSV" | "GEOJSON" | "KML";

type PreviewRow = {
  row: number;
  code: string;
  name: string;
  type: string;
  status: string;
  ownership: string;
  strandCount: number | null;
  tubeCount: number | null;
  color: string | null;
  latitude: number | null;
  longitude: number | null;
  route: [number, number][] | null;
  projectCode: string | null;
};

type RowIssue = { row: number; message: string };

type Preview = {
  format: Format;
  rowCount: number;
  valid: PreviewRow[];
  issues: RowIssue[];
  duplicates: { row: number; code: string }[];
  sourceKeys: string[];
  detectedColumns: ImportColumnMap;
  crs: { assumed: string; note: string };
  fileName: string | null;
  existingConflicts: { row: number; code: string }[];
};

type ApplyResult = { created: number; skipped: number; issues: RowIssue[] };

const FORMATS: Format[] = ["CSV", "GEOJSON", "KML"];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_ISSUES_SHOWN = 25;
const MAX_ROWS_SHOWN = 12;
const AUTO = "";
const NOT_MAPPED = "__none__";
const requiredColumns = new Set<string>(REQUIRED_IMPORT_COLUMNS);

function detectFormat(name: string): Format | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".csv")) return "CSV";
  if (lower.endsWith(".geojson") || lower.endsWith(".json")) return "GEOJSON";
  if (lower.endsWith(".kml")) return "KML";
  return null;
}

function formatLocation(row: PreviewRow) {
  if (row.route && row.route.length > 0) return `${row.route.length} route vertices`;
  if (row.latitude === null || row.longitude === null) return "—";
  return `${row.latitude.toFixed(5)}, ${row.longitude.toFixed(5)}`;
}

/**
 * Staged asset import: upload, preview, remap source columns, then apply.
 *
 * Only what the server previewed can be applied, so a mapping change disables
 * Apply until the file is previewed again. Coordinates are always stored as
 * WGS84, so the preview states that assumption and Apply requires confirming it.
 */
export function StagedImportPanel({ onImported }: { onImported?: () => void | Promise<void> }) {
  const [format, setFormat] = useState<Format>("CSV");
  const [fileName, setFileName] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [overrides, setOverrides] = useState<ImportColumnMap>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewedSignature, setPreviewedSignature] = useState("");
  const [crsConfirmed, setCrsConfirmed] = useState(false);
  const [confirmDuplicates, setConfirmDuplicates] = useState(false);
  const [busy, setBusy] = useState<"" | "preview" | "apply">("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<ApplyResult | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const signature = useMemo(
    () => JSON.stringify({ format, fileName, columns: overrides }),
    [format, fileName, overrides],
  );
  const mappingStale = preview !== null && previewedSignature !== signature;

  async function post<T>(body: unknown): Promise<T> {
    const response = await fetch("/api/imports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error((data as { error?: string } | null)?.error ?? "The import request failed.");
    return data as T;
  }

  async function stage(text: string, nextFormat: Format, nextFileName: string | null, nextOverrides: ImportColumnMap) {
    setBusy("preview");
    setError("");
    setResult(null);
    try {
      const data = await post<Preview>({
        action: "PREVIEW",
        format: nextFormat,
        fileName: nextFileName ?? undefined,
        content: text,
        columns: nextOverrides,
      });
      setPreview(data);
      setPreviewedSignature(JSON.stringify({ format: nextFormat, fileName: nextFileName, columns: nextOverrides }));
      setCrsConfirmed(false);
      setConfirmDuplicates(false);
    } catch (reason) {
      setPreview(null);
      setError(reason instanceof Error ? reason.message : "The file could not be previewed.");
    } finally {
      setBusy("");
    }
  }

  async function loadFile(file: File) {
    setError("");
    setResult(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setError("Files must be 5 MB or smaller.");
      return;
    }
    const detected = detectFormat(file.name);
    if (!detected) {
      setError(`"${file.name}" is not a .csv, .geojson, or .kml file.`);
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setError("That file could not be read.");
      return;
    }
    setContent(text);
    setFileName(file.name);
    setFormat(detected);
    setOverrides({});
    await stage(text, detected, file.name, {});
  }

  function setMapping(column: CanonicalImportColumn, value: string) {
    setOverrides((current) => {
      const next = { ...current };
      if (value === AUTO) delete next[column];
      else next[column] = value === NOT_MAPPED ? null : value;
      return next;
    });
  }

  function mappingValue(column: CanonicalImportColumn) {
    if (column in overrides) return overrides[column] === null ? NOT_MAPPED : overrides[column] ?? AUTO;
    return preview?.detectedColumns[column] ?? AUTO;
  }

  async function apply() {
    if (!preview) return;
    setBusy("apply");
    setError("");
    try {
      const data = await post<ApplyResult>({
        action: "APPLY",
        format,
        fileName: fileName ?? undefined,
        content,
        columns: overrides,
        confirmDuplicates,
        confirmCrs: crsConfirmed,
      });
      setResult(data);
      setPreview(null);
      setPreviewedSignature("");
      setContent("");
      setFileName(null);
      setOverrides({});
      setCrsConfirmed(false);
      setConfirmDuplicates(false);
      if (fileInput.current) fileInput.current.value = "";
      // The assets are already committed; a failed refresh must not be reported
      // as a failed import.
      try {
        await onImported?.();
      } catch {
        /* the list can be reloaded by hand */
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The import could not be applied.");
    } finally {
      setBusy("");
    }
  }

  function reset() {
    setPreview(null);
    setPreviewedSignature("");
    setContent("");
    setFileName(null);
    setOverrides({});
    setCrsConfirmed(false);
    setConfirmDuplicates(false);
    setResult(null);
    setError("");
    if (fileInput.current) fileInput.current.value = "";
  }

  const issuesShown = preview?.issues.slice(0, MAX_ISSUES_SHOWN) ?? [];
  const rowsShown = preview?.valid.slice(0, MAX_ROWS_SHOWN) ?? [];
  const canApply =
    Boolean(preview) &&
    !busy &&
    !mappingStale &&
    crsConfirmed &&
    (preview?.valid.length ?? 0) > 0 &&
    ((preview?.duplicates.length ?? 0) === 0 || confirmDuplicates);

  return (
    <section className="panel import-panel">
      <div className="panel-heading">
        <div className="mini-icon blue"><FileUp size={17} /></div>
        <div>
          <h2>Bulk asset import</h2>
          <p>Stage a CSV, GeoJSON, or KML file, check every row, then apply — nothing is written until you apply.</p>
        </div>
        <a className="soft-button" style={{ marginLeft: "auto" }} href="/api/imports" download>
          <Download size={14} /> CSV template
        </a>
      </div>

      {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError("")} aria-label="Dismiss"><X size={15} /></button></div>}
      {result && <div className="import-result" role="status">
        <strong>Imported {result.created} asset{result.created === 1 ? "" : "s"}.</strong>
        {result.skipped > 0 && <span> {result.skipped} row{result.skipped === 1 ? "" : "s"} skipped.</span>}
        {result.issues.length > 0 && <span> {result.issues.length} row issue{result.issues.length === 1 ? "" : "s"} were recorded.</span>}
      </div>}

      <div className="import-controls">
        <input
          ref={fileInput}
          type="file"
          accept=".csv,.geojson,.json,.kml,text/csv,application/geo+json,application/vnd.google-earth.kml+xml"
          className="visually-hidden"
          id="import-file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void loadFile(file);
          }}
        />
        <label className="soft-button" htmlFor="import-file" aria-disabled={busy !== ""}><Upload size={14} /> Choose file</label>
        <select className="select-input" aria-label="File format" value={format} onChange={(event) => setFormat(event.target.value as Format)} disabled={busy !== ""}>
          {FORMATS.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
        {fileName && <span className="import-file-name" title={fileName}>{fileName}</span>}
        {busy === "preview" && <span className="subtle-note"><LoaderCircle size={13} className="spin" /> Reading file…</span>}
        {preview && <button className="text-action" onClick={reset} disabled={busy !== ""}>Clear</button>}
      </div>

      {!preview && !result && <div className="empty-state">
        Choose a file to stage it. Rows are validated one by one — nothing is saved until you confirm the coordinate reference and apply.
      </div>}

      {preview && <>
        <div className="import-summary">
          <span><strong>{preview.rowCount}</strong> rows read</span>
          <span><strong>{preview.valid.length}</strong> ready</span>
          <span className={preview.issues.length > 0 ? "import-summary-bad" : ""}><strong>{preview.issues.length}</strong> issues</span>
          <span className={preview.duplicates.length > 0 ? "import-summary-bad" : ""}><strong>{preview.duplicates.length}</strong> duplicate codes</span>
          <span className={preview.existingConflicts.length > 0 ? "import-summary-bad" : ""}><strong>{preview.existingConflicts.length}</strong> already imported</span>
        </div>

        {preview.sourceKeys.length > 0 && <details className="import-mapping" open={preview.valid.length === 0 || mappingStale}>
          <summary>Column mapping ({preview.sourceKeys.length} source field{preview.sourceKeys.length === 1 ? "" : "s"})</summary>
          <p className="subtle-note">Point each asset field at the column that carries it. Fields marked * are required. Change a mapping, then preview again before applying.</p>
          <div className="import-mapping-grid">
            {CANONICAL_IMPORT_COLUMNS.map((column) => {
              const value = mappingValue(column);
              const unresolved = requiredColumns.has(column) && (value === AUTO || value === NOT_MAPPED);
              return <label key={column} className={`import-mapping-row ${unresolved ? "import-mapping-missing" : ""}`}>
                <span>{IMPORT_COLUMN_LABELS[column]}{requiredColumns.has(column) ? " *" : ""}</span>
                <select className="select-input" value={value} disabled={busy !== ""} onChange={(event) => setMapping(column, event.target.value)}>
                  <option value={AUTO}>Auto-detect</option>
                  <option value={NOT_MAPPED}>Not imported</option>
                  {preview.sourceKeys.map((key) => <option key={key} value={key}>{key}</option>)}
                </select>
              </label>;
            })}
          </div>
          <button className="soft-button" disabled={busy !== ""} onClick={() => void stage(content, format, fileName, overrides)}>
            <RefreshCw size={14} /> Preview with this mapping
          </button>
        </details>}

        {rowsShown.length > 0 && <div className="table-wrap"><table>
          <thead><tr><th>Row</th><th>Code</th><th>Name</th><th>Type</th><th>Status</th><th>Location</th><th>Project</th></tr></thead>
          <tbody>{rowsShown.map((row) => <tr key={`${row.row}-${row.code}`}>
            <td>{row.row}</td>
            <td><strong>{row.code}</strong></td>
            <td>{row.name}{row.strandCount !== null && <small>{row.strandCount} strands{row.tubeCount ? ` · ${row.tubeCount} tubes` : ""}</small>}</td>
            <td>{row.type}</td>
            <td>{row.status}</td>
            <td>{formatLocation(row)}</td>
            <td>{row.projectCode ?? "—"}</td>
          </tr>)}</tbody>
        </table></div>}
        {preview.valid.length > MAX_ROWS_SHOWN && <p className="subtle-note">Showing the first {MAX_ROWS_SHOWN} of {preview.valid.length} ready rows. All {preview.valid.length} will be applied.</p>}

        {(preview.issues.length > 0 || preview.duplicates.length > 0 || preview.existingConflicts.length > 0) && <div className="import-issues">
          {preview.issues.length > 0 && <>
            <h3>Rows that cannot be imported</h3>
            <ul>{issuesShown.map((issue, index) => <li key={`${issue.row}-${index}`}><span>{issue.row === 0 ? "File" : `Row ${issue.row}`}</span>{issue.message}</li>)}</ul>
            {preview.issues.length > MAX_ISSUES_SHOWN && <p className="subtle-note">Showing the first {MAX_ISSUES_SHOWN} of {preview.issues.length} issues.</p>}
            <p className="subtle-note">Rows with issues are left out. Fix the file and stage it again to include them.</p>
          </>}
          {preview.duplicates.length > 0 && <p className="subtle-note">Duplicate codes in the file: {preview.duplicates.map((duplicate) => `${duplicate.code} (row ${duplicate.row})`).join(", ")}.</p>}
          {preview.existingConflicts.length > 0 && <p className="incomplete-note">These codes already exist in this organization and cannot be imported again: {preview.existingConflicts.map((conflict) => conflict.code).join(", ")}.</p>}
        </div>}

        <div className="import-apply">
          <label className="import-checkbox">
            <input type="checkbox" checked={crsConfirmed} onChange={(event) => setCrsConfirmed(event.target.checked)} disabled={busy !== ""} />
            <span>I confirm the file&apos;s coordinates are {preview.crs.assumed} longitude/latitude. {preview.crs.note}</span>
          </label>
          {preview.duplicates.length > 0 && <label className="import-checkbox">
            <input type="checkbox" checked={confirmDuplicates} onChange={(event) => setConfirmDuplicates(event.target.checked)} disabled={busy !== ""} />
            <span>Apply only the first occurrence of each duplicated code.</span>
          </label>}
          {mappingStale && <p className="incomplete-note">Your mapping changed. Preview the file again to review these rows before applying.</p>}
          {preview.existingConflicts.length > 0 && <p className="subtle-note">Rows whose codes already exist are rejected on apply; remove them from the file to import the rest.</p>}
          <button className="primary-button" disabled={!canApply} onClick={() => void apply()}>
            {busy === "apply" ? <><LoaderCircle size={15} className="spin" /> Applying…</> : <>Apply {preview.valid.length} row{preview.valid.length === 1 ? "" : "s"}</>}
          </button>
        </div>
      </>}
    </section>
  );
}
