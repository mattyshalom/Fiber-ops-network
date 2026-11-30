import { describe, expect, it } from "vitest";
import { attachmentType, cleanFileName, imageSize, isText, presentAttachment } from "@/lib/chat/attachments";

const bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)));

describe("chat attachments", () => {
  it("decides the type from the first bytes, not the name", () => {
    expect(attachmentType(bytes([0x89], "PNG\r\n\x1a\n", new Array(20).fill(0)), "x.jpg")).toBe("image/png");
    expect(attachmentType(bytes([0xff, 0xd8, 0xff, 0xe0], new Array(10).fill(0)), "photo")).toBe("image/jpeg");
    expect(attachmentType(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", new Array(20).fill(0)), "a.webp")).toBe("image/webp");
    expect(attachmentType(bytes("GIF89a", new Array(10).fill(0)), "a.gif")).toBe("image/gif");
    expect(attachmentType(bytes("%PDF-1.7\n"), "report.pdf")).toBe("application/pdf");
    expect(attachmentType(bytes([0x50, 0x4b, 0x03, 0x04], new Array(10).fill(0)), "BOQ.xlsx")).toMatch(/spreadsheetml/);
    expect(attachmentType(bytes("serial,account\nZTEG1,IFB1\n"), "onts.csv")).toBe("text/csv");
  });

  it("refuses web pages, SVG, programs and unknown files whatever they are called", () => {
    expect(attachmentType(bytes("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), "logo.svg")).toBeNull();
    expect(attachmentType(bytes("<html><script>x</script></html>"), "notes.txt")).toBeNull();
    expect(attachmentType(bytes("MZ", [0x90, 0, 3, 0]), "tool.exe")).toBeNull();
    expect(attachmentType(bytes("MZ", [0x90, 0, 3, 0]), "photo.jpg")).toBeNull();
    expect(attachmentType(bytes([0x50, 0x4b, 0x03, 0x04], new Array(10).fill(0)), "app.apk")).toBeNull();
    expect(attachmentType(bytes("plain text"), "readme.md")).toBeNull();
    expect(isText(bytes("a\tb\r\nc"))).toBe(true);
    expect(isText(bytes([0x61, 0x00, 0x62]))).toBe(false);
  });

  it("cleans file names and reads image sizes", () => {
    expect(cleanFileName("C:\\Users\\x\\Pictures\\fault <1>.jpg")).toBe("fault 1.jpg");
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("")).toBe("file");
    const png = bytes([0x89], "PNG\r\n\x1a\n", [0, 0, 0, 13], "IHDR", [0, 0, 4, 0, 0, 0, 3, 0], new Array(8).fill(0));
    expect(imageSize(png, "image/png")).toEqual({ width: 1024, height: 768 });
    const jpeg = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x02, 0x58, 0x03, 0x20], new Array(12).fill(0));
    expect(imageSize(jpeg, "image/jpeg")).toEqual({ width: 800, height: 600 });
    expect(presentAttachment({ id: "a", name: "x.pdf", type: "application/pdf", size: 3, width: null, height: null })).toMatchObject({ image: false, url: "/api/chat/attachments/a" });
  });
});
