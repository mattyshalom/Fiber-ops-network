export function statusTone(status: string): string {
  switch (status) {
    case "COMMISSIONED":
    case "CONNECTED":
    case "ACTIVE":
    case "PASS":
      return "status-success";
    case "INSTALLED":
      return "status-info";
    case "DAMAGED":
    case "FAIL":
      return "status-danger";
    case "PROPOSED":
    case "AMBIGUOUS":
    case "WARNING":
      return "status-warning";
    default:
      return "status-neutral";
  }
}
