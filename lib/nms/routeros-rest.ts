import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { readCliLogin } from "@/lib/provisioning/service";

/**
 * The RouterOS v7 REST API, read-only (2026-12-01). Uses the REST login saved on the device (the
 * one configuration backups use: a user in a group with read, api and rest-api rights, no write).
 * Only GET is sent from here: it reads lists such as /ip/dhcp-server/lease and /ip/pool and can
 * change nothing on the router.
 */

export type RestApi = { url: string; user: string; password: string; insecureTls: boolean };

/** The device's REST address and login, or null when no REST login is saved. */
export function routerOsApi(d: { managementIp: string; cliProtocol: string | null; cliPort: number | null; cliCredentials: string | null }): RestApi | null {
  if (!d.cliCredentials || d.cliProtocol !== "REST") return null;
  const login = readCliLogin(d.cliCredentials);
  const port = d.cliPort ?? 443;
  const host = d.managementIp.includes(":") ? `[${d.managementIp}]` : d.managementIp;
  return { url: `${port === 80 ? "http" : "https"}://${host}${port === 80 || port === 443 ? "" : `:${port}`}`, user: login.username, password: login.password, insecureTls: login.insecureTls ?? true };
}

/** GET /rest/<path>: the list RouterOS returns (objects of strings). Throws with a message for people. */
export function routerOsGet(api: RestApi, path: string, timeoutMs = 30_000): Promise<Array<Record<string, string>>> {
  const url = new URL(`/rest/${path.replace(/^\/+/, "")}`, api.url);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, {
      method: "GET", timeout: timeoutMs,
      headers: { Authorization: `Basic ${Buffer.from(`${api.user}:${api.password}`).toString("base64")}`, Accept: "application/json" },
      ...(url.protocol === "https:" ? { rejectUnauthorized: !api.insecureTls } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size > 32 * 1024 * 1024) { req.destroy(new Error("The router's answer is too large.")); return; } chunks.push(c); });
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let body: unknown = null;
        try { body = JSON.parse(raw); } catch { /* not JSON */ }
        if (res.statusCode === 401) return reject(new Error("The router refused the user name or password."));
        if (res.statusCode !== 200) return reject(new Error(`The router answered ${res.statusCode}${body && typeof body === "object" && "detail" in body ? ` (${String((body as { detail: unknown }).detail).slice(0, 160)})` : ""}.`));
        if (!Array.isArray(body)) return reject(new Error("The router's answer is not a list (RouterOS 7 with the REST API is needed)."));
        resolve(body.filter((r): r is Record<string, string> => !!r && typeof r === "object"));
      });
    });
    req.on("timeout", () => req.destroy(new Error(`No answer from ${url.host} within ${timeoutMs / 1000} s.`)));
    req.on("error", reject);
    req.end();
  });
}
