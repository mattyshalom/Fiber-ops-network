import net from "node:net";

/**
 * A small Telnet client for OLT command lines (T5). It answers option negotiation by refusing
 * everything except echo and suppress-go-ahead, logs in (user name, password, and "enable" when the
 * prompt ends in ">"), sends one command at a time and waits for the prompt, paging through
 * "--More--". Telnet sends the password unencrypted: use it only on the management network.
 *
 * Used only by the operation runner (lib/provisioning/runner.ts), and only when sending is on.
 */

export type CliLogin = { host: string; port: number; username: string; password: string; enablePassword?: string | null; timeoutMs?: number };

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const ECHO = 1, SGA = 3;
const PROMPT = /[\w.\-()/:@ ]*[>#]\s*$/;
// Paging: VSOL / ZTE " --More-- ", Huawei "---- More ( Press 'Q' to break ) ----".
const MORE = /-+\s*more\b[^\n]*?-+\s*$|--more--|press any key/i;
/** A question the OLT asks before acting (Huawei "(y/n)[n]:", ZTE "[yes/no]:"); approved commands are confirmed. */
const CONFIRM = /(\(y\/n\)(\[[yn]\])?|\[yes\/no\]|\(yes\/no\))\s*:?\s*$/i;
/** Huawei asks for optional parameters ("{ <cr>|desc<K> }:"): Enter takes none. */
const MORE_PARAMS = /\{\s*<cr>[^}]*\}\s*:\s*$/i;

/** Remove Telnet negotiation from received bytes; returns the text and the replies to send. */
export function stripTelnet(data: Buffer): { text: string; replies: Buffer } {
  const out: number[] = []; const replies: number[] = [];
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (b !== IAC) { out.push(b); continue; }
    const cmd = data[i + 1];
    if (cmd === IAC) { out.push(IAC); i++; continue; }
    if (cmd === DO || cmd === DONT || cmd === WILL || cmd === WONT) {
      const opt = data[i + 2];
      if (cmd === DO) replies.push(IAC, opt === SGA ? WILL : WONT, opt);
      if (cmd === WILL) replies.push(IAC, opt === ECHO || opt === SGA ? DO : DONT, opt);
      i += 2; continue;
    }
    if (cmd === SB) { const end = data.indexOf(SE, i); i = end === -1 ? data.length : end; continue; }
    i++;
  }
  // ANSI escapes and carriage returns are noise in transcripts.
  const text = Buffer.from(out).toString("latin1").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
  return { text, replies: Buffer.from(replies) };
}

export class CliError extends Error {}

export async function openCli(login: CliLogin) {
  const timeout = login.timeoutMs ?? 15_000;
  const socket = net.connect({ host: login.host, port: login.port });
  socket.setNoDelay(true);
  let buffer = ""; let closed = false; let failure: Error | null = null;
  let wake: (() => void) | null = null;
  socket.on("data", (d: Buffer) => {
    const { text, replies } = stripTelnet(d);
    if (replies.length) socket.write(replies);
    buffer += text;
    wake?.();
  });
  socket.on("error", (e) => { failure = e; wake?.(); });
  socket.on("close", () => { closed = true; wake?.(); });

  /** Wait until the received text matches; returns everything received up to then and clears it. */
  async function waitFor(pattern: RegExp, ms = timeout, onMore?: () => void) {
    const until = Date.now() + ms;
    for (;;) {
      if (onMore && MORE.test(buffer.slice(-80))) { buffer = buffer.replace(MORE, ""); onMore(); }
      if (pattern.test(buffer)) { const got = buffer; buffer = ""; return got; }
      if (failure) throw new CliError(`Connection failed: ${(failure as Error).message}`);
      if (closed) throw new CliError("The device closed the connection.");
      const left = until - Date.now();
      if (left <= 0) throw new CliError(`No answer within ${Math.round(ms / 1000)} s (waiting for ${pattern.source.slice(0, 40)}).`);
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, Math.min(left, 500)); wake = () => { clearTimeout(t); resolve(); }; });
      wake = null;
    }
  }
  const send = (line: string) => socket.write(`${line}\r\n`);

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new CliError("Could not connect within the time limit.")), timeout);
    socket.once("connect", () => { clearTimeout(t); resolve(); });
    socket.once("error", (e) => { clearTimeout(t); reject(new CliError(`Could not connect: ${e.message}`)); });
  });
  try {
    await waitFor(/(login|username|user name)\s*:\s*$/i);
    send(login.username);
    await waitFor(/password\s*:\s*$/i);
    send(login.password);
    const after = await waitFor(new RegExp(`${PROMPT.source}|(login|username)\\s*:\\s*$|incorrect|failed|denied`, "i"));
    if (!PROMPT.test(after) || /incorrect|failed|denied/i.test(after)) throw new CliError("The device refused the user name or password.");
    if (/>\s*$/.test(after)) {
      send("enable");
      const e = await waitFor(new RegExp(`${PROMPT.source}|password\\s*:\\s*$`, "i"));
      if (/password\s*:\s*$/i.test(e)) { send(login.enablePassword || login.password); await waitFor(PROMPT); }
    }
  } catch (error) { socket.destroy(); throw error; }

  return {
    /** Send one command; returns what the device printed before its next prompt (the echo removed). */
    async run(command: string) {
      if (/[\r\n]/.test(command)) throw new CliError("One line per command.");
      send(command);
      let out = "";
      const answer = new RegExp(`${PROMPT.source}|${CONFIRM.source}|${MORE_PARAMS.source}`, "i");
      for (let i = 0; i < 4; i++) {
        const got = await waitFor(answer, timeout, () => socket.write(" "));
        out += got;
        if (CONFIRM.test(got)) { socket.write(`${/yes\/no/i.test(got) ? "yes" : "y"}\r\n`); out += " [confirmed]\n"; continue; }
        if (MORE_PARAMS.test(got)) { socket.write("\r\n"); continue; }
        break;
      }
      const lines = out.split("\n");
      if (lines[0]?.trim().endsWith(command.trim())) lines.shift();
      lines.pop(); // the prompt
      return lines.join("\n").trim();
    },
    close() { try { socket.end("exit\r\n"); } catch { /* closing anyway */ } setTimeout(() => socket.destroy(), 200); },
  };
}

export type Cli = Awaited<ReturnType<typeof openCli>>;
