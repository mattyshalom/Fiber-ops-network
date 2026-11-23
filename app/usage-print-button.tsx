"use client";

import { Printer } from "lucide-react";

/** Opens the browser's print dialog (choose "Save as PDF" to send the statement). Hidden when printing. */
export function PrintButton() {
  return <button type="button" className="primary-button usage-print" onClick={() => window.print()}><Printer size={14} /> Print or save as PDF</button>;
}
