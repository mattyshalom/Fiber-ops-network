import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * RouterOS v7 REST API, used only for static-IP links (docs/p9-billing.md §3):
 * their address goes into / comes out of the `fo-suspended` address list.
 * Router side: `/ip service enable www-ssl` (or www), and a user in a group
 * with read, write, api, rest-api rights.
 */

export type RouterApi = { url: string; user: string; password: string; insecureTls: boolean };
export const SUSPENDED_LIST = "fo-suspended";

type Response = { status: number; body: unknown };
function call(api: RouterApi, method: "GET" | "PUT" | "DELETE", path: string, body?: unknown, timeoutMs = 5000): Promise<Response> {
  const url = new URL(`/rest${path}`, api.url);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, {
      method, timeout: timeoutMs,
      headers: { Authorization: `Basic ${Buffer.from(`${api.user}:${api.password}`).toString("base64")}`, Accept: "application/json", ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}) },
      ...(url.protocol === "https:" ? { rejectUnauthorized: !api.insecureTls } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed: unknown = raw;
        try { parsed = raw ? JSON.parse(raw) : null; } catch { /* plain text */ }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on("timeout", () => req.destroy(new Error(`No answer from ${url.host} within ${timeoutMs / 1000} s.`)));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function fail(res: Response, what: string): never {
  const detail = typeof res.body === "object" && res.body && "detail" in res.body ? String((res.body as { detail: unknown }).detail) : typeof res.body === "string" ? res.body.slice(0, 200) : "";
  if (res.status === 401) throw new Error(`${what}: the router refused the API user name or password.`);
  throw new Error(`${what}: router answered ${res.status}${detail ? ` (${detail})` : ""}.`);
}

type Entry = { ".id": string; address: string; list: string; comment?: string };
async function entries(api: RouterApi, address: string) {
  const res = await call(api, "GET", `/ip/firewall/address-list?list=${encodeURIComponent(SUSPENDED_LIST)}&address=${encodeURIComponent(address)}`);
  if (res.status !== 200 || !Array.isArray(res.body)) fail(res, "Reading the address list");
  return res.body as Entry[];
}

/** Put the address in fo-suspended (once). Returns what changed, in words. */
export async function suspendAddress(api: RouterApi, address: string, comment: string) {
  if ((await entries(api, address)).length) return `${address} was already in ${SUSPENDED_LIST}`;
  const res = await call(api, "PUT", "/ip/firewall/address-list", { list: SUSPENDED_LIST, address, comment: comment.slice(0, 120) });
  if (res.status !== 200 && res.status !== 201) fail(res, "Adding to the address list");
  return `${address} added to ${SUSPENDED_LIST}`;
}

/** Take the address out of fo-suspended (every copy). */
export async function restoreAddress(api: RouterApi, address: string) {
  const found = await entries(api, address);
  for (const e of found) {
    const res = await call(api, "DELETE", `/ip/firewall/address-list/${encodeURIComponent(e[".id"])}`);
    if (res.status !== 200 && res.status !== 204) fail(res, "Removing from the address list");
  }
  return found.length ? `${address} removed from ${SUSPENDED_LIST}` : `${address} was not in ${SUSPENDED_LIST}`;
}

/** Connection test for the router form: its identity and version. */
export async function routerIdentity(api: RouterApi) {
  const [identity, resource] = await Promise.all([call(api, "GET", "/system/identity"), call(api, "GET", "/system/resource")]);
  if (identity.status !== 200) fail(identity, "Connecting");
  const name = (identity.body as { name?: string })?.name ?? "?";
  const version = (resource.body as { version?: string })?.version ?? "?";
  return { name, version };
}

/**
 * Live rate of a PPPoE subscriber from the dynamic simple queue MikroTik creates
 * for the session (named "<pppoe-USERNAME>"). Bits per second as seen from the
 * customer: download = what the queue sends to them.
 */
export async function queueRate(api: RouterApi, username: string) {
  const res = await call(api, "GET", `/queue/simple?name=${encodeURIComponent(`<pppoe-${username}>`)}`, undefined, 4000);
  if (res.status !== 200 || !Array.isArray(res.body)) fail(res, "Reading the live rate");
  const q = (res.body as Array<{ rate?: string }>)[0];
  if (!q?.rate) return null;
  const [up, down] = q.rate.split("/").map((v) => Number(v));
  return Number.isFinite(up) && Number.isFinite(down) ? { upBps: up, downBps: down } : null;
}
