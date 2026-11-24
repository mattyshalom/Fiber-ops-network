import { describe, expect, it } from "vitest";
import { parseImportCsv, parseProps, parseRouterOsExport, planKey } from "@/lib/billing/import-parse";

const EXPORT = `# 2026-11-24 10:12:01 by RouterOS 7.16.1
# software id = ABCD-1234
/ppp profile
add name=Net-Starter rate-limit=15M/15M
/ppp secret
add comment="Ada Obi 0803 123 4567" name=ifb400 password=Secr3t! profile=Net-Starter \\
    remote-address=100.64.0.5 service=pppoe
add disabled=yes name=old.user password="has \\"quote\\" and space" profile=Net-Plus service=pppoe
add name=hotspot1 password=x service=any profile=default
/ip address
add address=10.0.0.1/24 interface=ether1
`;

describe("reading MikroTik /ppp secret export", () => {
  it("joins wrapped lines, reads quoted values, keeps only /ppp secret", () => {
    const rows = parseRouterOsExport(EXPORT);
    expect(rows.map((r) => r.username)).toEqual(["ifb400", "old.user", "hotspot1"]);
    expect(rows[0]).toMatchObject({ password: "Secr3t!", profile: "Net-Starter", staticIp: "100.64.0.5", comment: "Ada Obi 0803 123 4567", disabled: false, service: "pppoe", line: 6 });
    expect(rows[1]).toMatchObject({ password: 'has "quote" and space', disabled: true });
  });
  it("decodes MikroTik hex escapes and ignores odd tokens", () => {
    expect(parseProps('name=a comment="Caf\\C3\\A9 \\E2\\82\\A6500" password=p')).toEqual({ name: "a", comment: "Café ₦500", password: "p" });
    expect(parseProps("junk name=b")).toEqual({ name: "b" });
  });
});

describe("reading a CSV", () => {
  it("maps common column names, quotes, statuses and balances", () => {
    const { rows, unknownColumns } = parseImportCsv('﻿Account,Name,Phone,Username,Password,Plan,Static IP,Paid until,Balance,Status,Notes\r\nTN-1,"Obi, Ada",0803,ifb400,"p""w",Net Starter,,2026-12-01,"₦2,500",active,x\nTN-2,Bayo,,b2,pw2,Net Plus,41.58.1.2,,,suspended,\n');
    expect(unknownColumns).toEqual(["Notes"]);
    expect(rows[0]).toMatchObject({ line: 2, accountRef: "TN-1", name: "Obi, Ada", username: "ifb400", password: 'p"w', plan: "Net Starter", paidUntil: "2026-12-01", balanceNaira: 2500, disabled: false });
    expect(rows[1]).toMatchObject({ staticIp: "41.58.1.2", disabled: true });
  });
  it("matches plan names loosely", () => {
    expect(planKey("Net-Starter")).toBe(planKey("net starter"));
    expect(planKey("NET_POWER_PLUS")).toBe("netpowerplus");
  });
});
