import { inflateRawSync } from "zlib";
import { describe, expect, it } from "vitest";
import { crc32, createZip } from "@/lib/zip";

/** Read entries back by walking local headers — independent of the writer's bookkeeping. */
function readZip(zip: Buffer) {
  const entries: Array<{ name: string; data: string; crc: number }> = [];
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const crc = zip.readUInt32LE(offset + 14);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    entries.push({ name, data: inflateRawSync(zip.subarray(start, start + compressedSize)).toString("utf8"), crc });
    offset = start + compressedSize;
  }
  const centralOffset = zip.readUInt32LE(zip.length - 22 + 16);
  return { entries, centralOffset, localEnd: offset, entryCount: zip.readUInt16LE(zip.length - 22 + 10) };
}

describe("crc32", () => {
  it("matches the standard check value", () => {
    expect(crc32(Buffer.from("123456789")).toString(16)).toBe("cbf43926");
  });
});

describe("createZip", () => {
  it("round-trips UTF-8 names and content with matching CRCs and directory offsets", () => {
    const kml = `<?xml version="1.0"?><kml><Document><name>Akute · ₦8,500</name></Document></kml>`;
    const zip = createZip([{ name: "doc.kml", data: kml }, { name: "notes/readme.txt", data: "x".repeat(5000) }]);
    const read = readZip(zip);
    expect(read.entries.map((e) => e.name)).toEqual(["doc.kml", "notes/readme.txt"]);
    expect(read.entries[0].data).toBe(kml);
    expect(read.entries[1].data).toHaveLength(5000);
    expect(read.entries[0].crc).toBe(crc32(Buffer.from(kml, "utf8")));
    expect(read.centralOffset).toBe(read.localEnd);
    expect(read.entryCount).toBe(2);
    expect(zip.length).toBeLessThan(5000); // repeated text compresses
  });
});
