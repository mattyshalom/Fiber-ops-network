/**
 * A small PDF writer for billing documents (docs/p13-operations-platform-plan.md T9): A4 pages,
 * the standard Helvetica and Helvetica-Bold fonts (built into every PDF reader, so nothing is
 * embedded), text, lines and filled rectangles. Coordinates are in points from the TOP-left.
 * Text is WinAnsi: characters outside it are replaced (₦ → "NGN ", arrows → "->").
 */

const W = 595.28; const H = 841.89;

// Helvetica and Helvetica-Bold advance widths (1/1000 em) for ASCII 32–126, from the standard AFMs.
const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

const WIN_ANSI: Record<string, number> = { "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "•": 0x95, "–": 0x96, "—": 0x97, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "™": 0x99 };

/** Text as WinAnsi bytes: Latin-1 as is, a few typographic marks mapped, the rest replaced. */
export function winAnsi(text: string) {
  const s = text.replace(/₦\s?/g, "NGN ").replace(/[→⟶]/g, "->").replace(/[←]/g, "<-").replace(/×/g, "x").replace(/−/g, "-").replace(/\s/g, (c) => (c === "\n" ? "\n" : " "));
  const bytes: number[] = [];
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code >= 32 && code <= 126) bytes.push(code);
    else if (WIN_ANSI[ch] !== undefined) bytes.push(WIN_ANSI[ch]);
    else if (code >= 160 && code <= 255) bytes.push(code);
    else if (code !== 10 && code !== 13) bytes.push(63); // "?"
  }
  return bytes;
}

export function textWidth(text: string, size: number, bold = false) {
  const table = bold ? BOLD : HELV;
  return winAnsi(text).reduce((w, b) => w + (b >= 32 && b <= 126 ? table[b - 32] : 556), 0) * size / 1000;
}

/** Break text into lines no wider than `max` points (at spaces; long words are cut). */
export function wrap(text: string, max: number, size: number, bold = false) {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const tryLine = line ? `${line} ${word}` : word;
      if (textWidth(tryLine, size, bold) <= max) { line = tryLine; continue; }
      if (line) out.push(line);
      let w = word;
      while (textWidth(w, size, bold) > max && w.length > 1) {
        let cut = w.length - 1; while (cut > 1 && textWidth(w.slice(0, cut), size, bold) > max) cut--;
        out.push(w.slice(0, cut)); w = w.slice(cut);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

type TextOptions = { size?: number; bold?: boolean; align?: "left" | "right" | "center"; color?: [number, number, number] };
const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
const n = (v: number) => (Math.round(v * 100) / 100).toString();

export class PdfDocument {
  readonly width = W; readonly height = H;
  private pages: string[][] = [];
  private current: string[] = [];
  private info: { title: string; author: string };

  constructor(info: { title: string; author: string }) { this.info = info; this.addPage(); }

  addPage() { this.current = []; this.pages.push(this.current); return this; }
  get pageCount() { return this.pages.length; }

  text(value: string, x: number, y: number, o: TextOptions = {}) {
    const size = o.size ?? 10; const bold = !!o.bold;
    const w = o.align && o.align !== "left" ? textWidth(value, size, bold) : 0;
    const left = o.align === "right" ? x - w : o.align === "center" ? x - w / 2 : x;
    const [r, g, b] = o.color ?? [0.13, 0.13, 0.13];
    this.current.push(`BT ${n(r)} ${n(g)} ${n(b)} rg /${bold ? "F2" : "F1"} ${n(size)} Tf ${n(left)} ${n(H - y)} Td <${hex(winAnsi(value))}> Tj ET`);
    return this;
  }

  /** Wrapped text; returns the y after the last line. */
  paragraph(value: string, x: number, y: number, max: number, o: TextOptions & { leading?: number } = {}) {
    const size = o.size ?? 10; const leading = o.leading ?? size * 1.35;
    let yy = y;
    for (const line of wrap(value, max, size, o.bold)) { this.text(line, x, yy, o); yy += leading; }
    return yy;
  }

  line(x1: number, y1: number, x2: number, y2: number, o: { width?: number; color?: [number, number, number] } = {}) {
    const [r, g, b] = o.color ?? [0.8, 0.8, 0.8];
    this.current.push(`${n(r)} ${n(g)} ${n(b)} RG ${n(o.width ?? 0.6)} w ${n(x1)} ${n(H - y1)} m ${n(x2)} ${n(H - y2)} l S`);
    return this;
  }

  rect(x: number, y: number, w: number, h: number, fill: [number, number, number]) {
    this.current.push(`${n(fill[0])} ${n(fill[1])} ${n(fill[2])} rg ${n(x)} ${n(H - y - h)} ${n(w)} ${n(h)} re f`);
    return this;
  }

  /** The finished file. */
  toBuffer(): Buffer {
    const objects: string[] = [];
    const add = (body: string) => { objects.push(body); return objects.length; };
    const catalog = add(""); const pagesObj = add("");
    const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const kids: number[] = [];
    for (const ops of this.pages) {
      const stream = ops.join("\n");
      const content = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${n(W)} ${n(H)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
    const infoObj = add(`<< /Title <${hex(winAnsi(this.info.title))}> /Author <${hex(winAnsi(this.info.author))}> /Producer (ThinkNet FiberOps) >>`);
    let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
    const offsets: number[] = [];
    objects.forEach((body, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
    const xref = Buffer.byteLength(out, "latin1");
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }
}
