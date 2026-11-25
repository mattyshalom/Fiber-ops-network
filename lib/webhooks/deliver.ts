import http from "http";
import https from "https";
import type { Prisma } from "@prisma/client";
import { AUDIT } from "@/lib/audit-events";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { decryptSecret, SIGNATURE_HEADER, signPayload } from "@/lib/webhooks/crypto";
import { nextRetryDelayMs } from "@/lib/webhooks/events";
import { checkWebhookUrl, guardedLookup } from "@/lib/webhooks/url-guard";

/**
 * Sends queued deliveries. Each row is claimed with a conditional update
 * (PENDING → SENDING) so concurrent workers never send the same delivery
 * twice. A 2xx response is success; anything else (including redirects, which
 * are never followed) is retried on the events.ts schedule, then FAILED.
 */

export const DELIVERY_TIMEOUT_MS = 5_000;
const STALE_SENDING_MS = 2 * 60_000;

export type SendResult = { ok: boolean; status: number | null; error: string | null };

export async function deliverDueWebhooks(now = new Date(), limit = 25) {
  // A worker that died mid-send leaves rows in SENDING; return them to the queue.
  await prisma.webhookDelivery.updateMany({
    where: { status: "SENDING", lastAttemptAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } },
    data: { status: "PENDING" },
  });
  const due = await prisma.webhookDelivery.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: now }, organization: moduleWhere("integrations") },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
    select: { id: true },
  });
  const results = { delivered: 0, retrying: 0, failed: 0 };
  for (const { id } of due) {
    const outcome = await deliverOne(id, now);
    if (outcome) results[outcome] += 1;
  }
  return results;
}

/** Claim and attempt one delivery now. Returns null if another worker already claimed it. */
export async function deliverOne(id: string, now = new Date()): Promise<"delivered" | "retrying" | "failed" | null> {
  const claim = await prisma.webhookDelivery.updateMany({
    where: { id, status: "PENDING" },
    data: { status: "SENDING", attempts: { increment: 1 }, lastAttemptAt: now },
  });
  if (!claim.count) return null;
  const delivery = await prisma.webhookDelivery.findUniqueOrThrow({
    where: { id },
    select: { id: true, organizationId: true, event: true, eventId: true, payload: true, attempts: true, subscription: { select: { id: true, url: true, active: true, secretEncrypted: true } } },
  });

  let result: SendResult;
  if (!delivery.subscription.active) {
    result = { ok: false, status: null, error: "The subscription is disabled." };
  } else {
    try {
      const secret = decryptSecret(delivery.subscription.secretEncrypted);
      const body = JSON.stringify(delivery.payload);
      result = await sendSigned(delivery.subscription.url, body, {
        "X-FiberOps-Event": delivery.event,
        "X-FiberOps-Event-Id": delivery.eventId,
        "X-FiberOps-Delivery": delivery.id,
        [SIGNATURE_HEADER]: signPayload(secret, body),
      });
    } catch (error) {
      result = { ok: false, status: null, error: error instanceof Error ? error.message : "Could not prepare the delivery." };
    }
  }

  if (result.ok) {
    await prisma.webhookDelivery.update({ where: { id }, data: { status: "DELIVERED", responseStatus: result.status, lastError: null, deliveredAt: new Date() } });
    return "delivered";
  }
  const delay = delivery.subscription.active ? nextRetryDelayMs(delivery.attempts) : null;
  const lastError = (result.error ?? `HTTP ${result.status}`).slice(0, 300);
  if (delay !== null) {
    await prisma.webhookDelivery.update({ where: { id }, data: { status: "PENDING", responseStatus: result.status, lastError, nextAttemptAt: new Date(Date.now() + delay) } });
    return "retrying";
  }
  await prisma.$transaction([
    prisma.webhookDelivery.update({ where: { id }, data: { status: "FAILED", responseStatus: result.status, lastError } }),
    prisma.auditEvent.create({
      data: {
        organizationId: delivery.organizationId,
        action: AUDIT.WEBHOOK_DELIVERY_FAILED,
        entityType: "WebhookSubscription",
        entityId: delivery.subscription.id,
        details: { label: `${delivery.event} to ${hostOf(delivery.subscription.url)} failed after ${delivery.attempts} attempt(s)`, deliveryId: id, event: delivery.event, attempts: delivery.attempts, lastError } as Prisma.InputJsonObject,
      },
    }),
  ]);
  return "failed";
}

/** POST a JSON body. Private targets are refused at connect time (see url-guard.ts). */
export function sendSigned(rawUrl: string, body: string, headers: Record<string, string>): Promise<SendResult> {
  const check = checkWebhookUrl(rawUrl);
  if (!check.ok) return Promise.resolve({ ok: false, status: null, error: check.reason });
  const { url } = check;
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: SendResult) => { if (!settled) { settled = true; resolve(r); } };
    const request = transport.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "User-Agent": "ThinkNet-FiberOps-Webhooks/1.0", ...headers },
      lookup: guardedLookup() as never,
      timeout: DELIVERY_TIMEOUT_MS,
    }, (response) => {
      const status = response.statusCode ?? 0;
      response.resume(); // discard the body
      response.on("end", () => finish(status >= 200 && status < 300
        ? { ok: true, status, error: null }
        : { ok: false, status, error: status >= 300 && status < 400 ? `HTTP ${status}: redirects are not followed` : `HTTP ${status}` }));
      response.on("error", () => finish({ ok: false, status, error: `HTTP ${status}: response interrupted` }));
    });
    request.on("timeout", () => { request.destroy(new Error(`No response within ${DELIVERY_TIMEOUT_MS / 1000} s`)); });
    request.on("error", (error) => finish({ ok: false, status: null, error: error.message }));
    request.end(body);
  });
}

const hostOf = (raw: string) => { try { return new URL(raw).host; } catch { return "endpoint"; } };
