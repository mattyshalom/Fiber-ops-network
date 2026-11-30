import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { colName, crc32, workbook, zip } from "@/lib/xlsx/writer";

/** Read back the files of a ZIP from its central directory. */
function unzip(buf: Buffer) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10); let p = buf.readUInt32LE(end + 16);
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const size = buf.readUInt32LE(p + 20); const nameLen = buf.readUInt16LE(p + 28); const extra = buf.readUInt16LE(p + 30); const comment = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42); const name = buf.subarray(p + 46, p + 46 + nameLen).toString();
    const localName = buf.readUInt16LE(offset + 26); const localExtra = buf.readUInt16LE(offset + 28);
    const data = inflateRawSync(buf.subarray(offset + 30 + localName + localExtra, offset + 30 + localName + localExtra + size));
    expect(crc32(data)).toBe(buf.readUInt32LE(p + 16));
    files[name] = data.toString("utf8");
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

describe("xlsx writer", () => {
  it("CRC-32 and column names", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    expect([0, 25, 26, 27, 701, 702].map(colName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
  });

  it("zips files that read back byte for byte", () => {
    const files = unzip(zip([{ name: "a.txt", data: Buffer.from("hello ".repeat(100)) }, { name: "dir/b.xml", data: Buffer.from("<x/>") }]));
    expect(files).toEqual({ "a.txt": "hello ".repeat(100), "dir/b.xml": "<x/>" });
  });

  it("a workbook has its parts; values are typed; text is escaped; sheet names are made valid and unique", () => {
    const files = unzip(workbook([
      { name: "Stock: now/today", columns: [{ header: "Item" }, { header: "Qty" }, { header: "Value" }, { header: "When" }], rows: [["Cable <1> & \"drop\"", 75, { money: 375.5 }, new Date("2026-11-30T00:00:00Z")]] },
      { name: "Stock: now/today", columns: [{ header: "X" }], rows: [] },
    ]));
    expect(Object.keys(files).sort()).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
    expect(files["xl/workbook.xml"]).toContain('<sheet name="Stock  now today" sheetId="1"');
    expect(files["xl/workbook.xml"]).toContain('<sheet name="Stock  now today 2" sheetId="2"');
    const sheet = files["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain("Cable &lt;1&gt; &amp; &quot;drop&quot;");
    expect(sheet).toContain('<c r="B2"><v>75</v></c>');
    expect(sheet).toContain('<c r="C2" s="3"><v>375.5</v></c>');
    expect(sheet).toContain('<c r="D2" s="2"><v>46356</v></c>'); // 2026-11-30 as an Excel date
    expect(sheet).toContain('<autoFilter ref="A1:D2"/>');
  });
});
