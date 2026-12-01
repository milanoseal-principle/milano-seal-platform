// Loopback Resend double for disposable acceptance. The application reaches it only through the
// Resend SDK's RESEND_BASE_URL override, with a per-run synthetic key; nothing leaves the machine and
// no real recipient exists (every address is @example.invalid). Webhook events are signed with a
// per-run Svix secret exactly as the real provider signs them.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

export async function startSyntheticResend() {
  const apiKey = `re_synthetic_${randomUUID().replaceAll("-", "")}`;
  const webhookSecret = `whsec_${randomBytes(24).toString("base64")}`;
  const state = { sent: [], rejected: [], dropped: [], unauthorized: 0, rejectNext: new Map(), dropNext: new Map(), emails: new Map() };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${apiKey}`) { state.unauthorized++; return send(401, { statusCode: 401, name: "missing_api_key", message: "unauthorized" }); }
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    if (req.method === "POST" && path === "/emails") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const to = (Array.isArray(body.to) ? body.to : [body.to]).map(value => String(value).toLowerCase());
      if (!to.every(address => address.endsWith("@example.invalid"))) return send(422, { statusCode: 422, name: "validation_error", message: "synthetic transport accepts only example.invalid" });
      const pending = to.map(address => state.rejectNext.get(address) ?? 0).find(count => count > 0);
      if (pending) {
        for (const address of to) state.rejectNext.set(address, Math.max(0, (state.rejectNext.get(address) ?? 0) - 1));
        state.rejected.push({ to, subject: body.subject, idempotencyKey: req.headers["idempotency-key"] ?? null });
        return send(422, { statusCode: 422, name: "validation_error", message: "synthetic rejection" });
      }
      const id = randomUUID();
      const email = { id, to, subject: body.subject, tags: body.tags ?? [], idempotencyKey: req.headers["idempotency-key"] ?? null };
      state.emails.set(id, email);
      state.sent.push(email);
      // Accepted, but the response is lost: the sender cannot know whether the provider took it.
      if (to.some(address => (state.dropNext.get(address) ?? 0) > 0)) {
        for (const address of to) state.dropNext.set(address, Math.max(0, (state.dropNext.get(address) ?? 0) - 1));
        state.dropped.push(email);
        return req.socket.destroy();
      }
      return send(200, { id });
    }
    const lookup = path.match(/^\/emails\/([0-9a-f-]{36})$/);
    if (req.method === "GET" && lookup && state.emails.has(lookup[1])) {
      const email = state.emails.get(lookup[1]);
      return send(200, { object: "email", id: email.id, to: email.to, subject: email.subject, tags: email.tags });
    }
    return send(404, { statusCode: 404, name: "not_found", message: "unsupported" });
  });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const sign = body => {
    const id = `msg_${randomUUID().replaceAll("-", "")}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const key = Buffer.from(webhookSecret.slice("whsec_".length), "base64");
    const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
    return { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` };
  };
  return {
    environment: { RESEND_API_KEY: apiKey, RESEND_BASE_URL: `http://127.0.0.1:${server.address().port}`, RESEND_WEBHOOK_SECRET: webhookSecret },
    state,
    /** The next `count` sends to this synthetic address are rejected with a definitive 422. */
    rejectNextSends(address, count = 1) { state.rejectNext.set(address.toLowerCase(), count); },
    /** The next `count` sends to this address are accepted and stored, then the connection drops before the response. */
    dropNextResponses(address, count = 1) { state.dropNext.set(address.toLowerCase(), count); },
    /** A signed provider event for a message this double accepted. */
    signedEvent(type, emailId, { svixId } = {}) {
      const body = JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: emailId } });
      const headers = sign(body);
      if (svixId) headers["svix-id"] = svixId;
      if (svixId) {
        const key = Buffer.from(webhookSecret.slice("whsec_".length), "base64");
        headers["svix-signature"] = `v1,${createHmac("sha256", key).update(`${svixId}.${headers["svix-timestamp"]}.${body}`).digest("base64")}`;
      }
      return { body, headers };
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
