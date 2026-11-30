import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CliError, openCli, stripTelnet } from "@/lib/provisioning/telnet";

/** A fake OLT command line on localhost: Telnet negotiation, login, enable, paging. */
const received: string[] = [];
let server: net.Server; let port = 0;
beforeAll(async () => {
  server = net.createServer((socket) => {
    let stage = "user"; let line = "";
    socket.write(Buffer.from([255, 251, 1, 255, 251, 3, 255, 253, 24])); // WILL ECHO, WILL SGA, DO TERMINAL-TYPE
    socket.write("\r\nVSOL OLT\r\nLogin: ");
    socket.on("data", (d: Buffer) => {
      for (let i = 0; i < d.length; i++) {
        const b = d[i];
        if (b === 255) { i += 2; continue; } // the client's replies to negotiation (3 bytes each)
        if (b === 0x20 && stage === "more") { stage = "cmd"; socket.write("\r\nonu 3 online\r\nOLT# "); continue; }
        if (b === 13) {
          const l = line; line = ""; received.push(stage === "pass" || stage === "enpass" ? "<secret>" : l);
          if (stage === "user") { stage = "pass"; socket.write("\r\nPassword: "); }
          else if (stage === "pass") { if (l === "right") { stage = "enable"; socket.write("\r\nOLT> "); } else { stage = "user"; socket.write("\r\nLogin incorrect\r\nLogin: "); } }
          else if (stage === "enable" && l === "enable") { stage = "enpass"; socket.write("\r\nPassword: "); }
          else if (stage === "enpass") { stage = "cmd"; socket.write("\r\nOLT# "); }
          else if (l === "show onu") { stage = "more"; socket.write(`${l}\r\nonu 1 online\r\nonu 2 offline\r\n --More-- `); }
          else if (l === "bad") socket.write(`${l}\r\n% Unknown command.\r\nOLT# `);
          else socket.write(`${l}\r\nOLT# `);
        } else if (b !== 10) line += String.fromCharCode(b);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as net.AddressInfo).port;
});
afterAll(() => { server.close(); });

describe("Telnet client", () => {
  it("strips negotiation and answers it: echo and suppress-go-ahead accepted, the rest refused", () => {
    const { text, replies } = stripTelnet(Buffer.from([255, 251, 1, 255, 253, 24, 0x4f, 0x4b, 0x0d, 0x0a]));
    expect(text).toBe("OK\n");
    expect([...replies]).toEqual([255, 253, 1, 255, 252, 24]);
  });

  it("logs in, enables, runs commands, and pages through --More--", async () => {
    const cli = await openCli({ host: "127.0.0.1", port, username: "noc", password: "right", enablePassword: "en", timeoutMs: 3000 });
    const shown = await cli.run("show onu");
    expect(shown.split("\n").map((l) => l.trim()).filter(Boolean)).toEqual(["onu 1 online", "onu 2 offline", "onu 3 online"]);
    expect(await cli.run("bad")).toMatch(/Unknown command/);
    cli.close();
    expect(received).toEqual(["noc", "<secret>", "enable", "<secret>", "show onu", "bad"]);
  });

  it("a wrong password is an error, not a hang", async () => {
    await expect(openCli({ host: "127.0.0.1", port, username: "noc", password: "wrong", timeoutMs: 2000 })).rejects.toThrow(CliError);
  });

  it("nobody listening is an error", async () => {
    await expect(openCli({ host: "127.0.0.1", port: 1, username: "x", password: "y", timeoutMs: 1000 })).rejects.toThrow(/connect/i);
  });

  it("one command per line", async () => {
    const cli = await openCli({ host: "127.0.0.1", port, username: "noc", password: "right", timeoutMs: 3000 });
    await expect(cli.run("show onu\nwrite erase")).rejects.toThrow(/One line/);
    cli.close();
  });
});
