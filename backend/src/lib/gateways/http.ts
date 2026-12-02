import https from "https";

/** Errors that mean the gateway was never reached (or never answered), as opposed to an answer we did not like. */
export const NETWORK = ["GW_DOWN", "GW_TIMEOUT", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"];
export const isNetworkError = (e: unknown) => NETWORK.includes((e as NodeJS.ErrnoException)?.code ?? "");

/**
 * Connections to the gateways are kept open for a short while and used again. Opening a secure
 * connection was most of the wait on every call (several seconds on some connections).
 */
const keepOpen = new https.Agent({ keepAlive: true, maxSockets: 20, maxFreeSockets: 6, timeout: 30_000 });

/**
 * One HTTPS call to a payment gateway.
 *
 * Node's built-in fetch gives up connecting after 10 seconds, and from some connections
 * (this shop's, for ShurjoPay: about 8 seconds just to open the connection) that is not
 * enough, so a payment failed at random. This waits up to 40 seconds and tries once more
 * if the connection itself could not be made. It only retries when nothing reached the
 * gateway, so a payment is never started twice.
 */
export function gatewayCall(
  url: string,
  opts: { method?: "GET" | "POST"; headers?: Record<string, string>; json?: unknown; form?: string } = {},
): Promise<{ status: number; body: any }> {
  const once = () => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const u = new URL(url);
    const data = opts.form ?? (opts.json === undefined ? "" : JSON.stringify(opts.json));
    const req = https.request({
      agent: keepOpen, hostname: u.hostname, path: u.pathname + u.search, method: opts.method ?? (data ? "POST" : "GET"), timeout: 40_000,
      headers: {
        ...(opts.form ? { "Content-Type": "application/x-www-form-urlencoded" } : data ? { "Content-Type": "application/json" } : {}),
        ...(data ? { "Content-Length": String(Buffer.byteLength(data)) } : {}),
        ...opts.headers,
      },
    }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => { let body: unknown = text; try { body = JSON.parse(text); } catch { /* not JSON: keep the text */ } resolve({ status: res.statusCode ?? 0, body }); });
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("The payment service took too long to answer"), { code: "GW_TIMEOUT" })));
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
  return once().catch((e: NodeJS.ErrnoException) => {
    const notReached = NETWORK.includes(e.code ?? "");
    if (!notReached) throw e;
    return once();
  });
}
