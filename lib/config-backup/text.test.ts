import { describe, expect, it } from "vitest";
import { diff, diffLines, maskSecrets, normalize, sha256 } from "@/lib/config-backup/text";

describe("configuration text", () => {
  it("a re-export with only a new timestamp is the same configuration", () => {
    const a = "# 2026-11-30 02:00:01 by RouterOS 7.16.1\r\n# software id = ABCD-1234\r\n/interface bridge\r\nadd name=bridge1   \r\n\r\n";
    const b = "# 2026-12-01 02:00:04 by RouterOS 7.16.1\n# software id = ABCD-1234\n/interface bridge\nadd name=bridge1\n";
    expect(normalize(a)).toBe("# software id = ABCD-1234\n/interface bridge\nadd name=bridge1");
    expect(sha256(normalize(a))).toBe(sha256(normalize(b)));
    expect(normalize("# nov/30/2026 02:00:01 by RouterOS 6.49.10\n/ip address")).toBe("/ip address");
    expect(normalize("!Current time: 2026-11-30 02:00:01\ninterface gpon 0/1")).toBe("interface gpon 0/1");
  });

  it("masks secrets in MikroTik and CLI styles, leaving the rest", () => {
    expect(maskSecrets('/ppp secret add name=ada password=Ada123 profile=10M service=pppoe')).toBe("/ppp secret add name=ada password=•••• profile=10M service=pppoe");
    expect(maskSecrets('/radius add address=10.0.0.5 secret="s3 cret" service=ppp')).toBe("/radius add address=10.0.0.5 secret=•••• service=ppp");
    expect(maskSecrets("/interface wireless security-profiles set wpa2-pre-shared-key=abcdefgh")).toBe("/interface wireless security-profiles set wpa2-pre-shared-key=••••");
    expect(maskSecrets("snmp-server community example-ro ro")).toBe("snmp-server community •••• ro");
    expect(maskSecrets("username admin password 0 Hunter2 level 15")).toBe("username admin password 0 •••• level 15");
    expect(maskSecrets("/ip address add address=10.1.1.1/24 interface=ether1")).toBe("/ip address add address=10.1.1.1/24 interface=ether1");
  });

  it("the line diff turns one text into the other with the fewest edits", () => {
    const a = ["a", "b", "c", "d", "e"]; const b = ["a", "c", "d", "x", "e", "f"];
    const d = diffLines(a, b);
    expect(d.filter((l) => l.op !== "+").map((l) => l.text)).toEqual(a);
    expect(d.filter((l) => l.op !== "-").map((l) => l.text)).toEqual(b);
    expect(d.filter((l) => l.op !== " ")).toHaveLength(3);
    expect(diffLines([], [])).toEqual([]);
    expect(diffLines([], ["x"])).toEqual([{ op: "+", text: "x", b: 1 }]);
    expect(diffLines(["x"], [])).toEqual([{ op: "-", text: "x", a: 1 }]);
  });

  it("groups changes into hunks with context, and counts them", () => {
    const before = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const after = [...before]; after[4] = "line 5 changed"; after.splice(30, 1); after.push("line 41");
    const r = diff(before.join("\n"), after.join("\n"), 2);
    expect(r).toMatchObject({ added: 2, removed: 2 });
    expect(r.hunks).toHaveLength(3);
    expect(r.hunks[0].lines.map((l) => `${l.op}${l.text}`)).toEqual([" line 3", " line 4", "-line 5", "+line 5 changed", " line 6", " line 7"]);
    expect(diff("same", "same").hunks).toEqual([]);
  });

  it("handles a large configuration quickly", () => {
    const big = Array.from({ length: 20_000 }, (_, i) => `/ip firewall filter add chain=forward comment=rule-${i}`);
    const changed = [...big]; changed[10_000] = "/ip firewall filter add chain=input"; changed.push("/system identity set name=core");
    const started = Date.now();
    expect(diff(big.join("\n"), changed.join("\n"))).toMatchObject({ added: 2, removed: 1 });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
