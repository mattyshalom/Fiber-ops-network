import { subscribe } from "@/lib/nms/live";

const HEARTBEAT_MS = 25_000;

/**
 * A server-sent-events response carrying the organization's live wake-ups
 * ("event: live", data { k: "alarm" | "state" | "maintenance" | "chat" }).
 * Browsers then fetch what changed with their normal access checks, so the
 * stream itself never carries content. A comment every 25 s keeps proxies
 * from closing an idle connection; X-Accel-Buffering stops nginx buffering.
 */
export function liveStreamResponse(request: Request, organizationId: string, eventName = "live") {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (text: string) => { if (!closed) { try { controller.enqueue(encoder.encode(text)); } catch { cleanup(); } } };
      send("retry: 5000\n: connected\n\n");
      const unsubscribe = subscribe(organizationId, (kind) => send(`event: ${eventName}\ndata: ${JSON.stringify({ k: kind })}\n\n`));
      const heartbeat = setInterval(() => send(": ping\n\n"), HEARTBEAT_MS);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try { controller.close(); } catch { /* already closed */ }
      };
      request.signal.addEventListener("abort", () => cleanup());
    },
    cancel() { cleanup(); },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
