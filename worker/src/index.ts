export interface Env {
  ALLOWED_ORIGIN?: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin") ?? "";
    const allowed = env.ALLOWED_ORIGIN ?? "http://localhost:5173";
    const cors = {
      "access-control-allow-origin": origin === allowed ? origin : allowed,
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers": "Content-Type,Authorization",
      "vary": "Origin"
    };

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return new Response(JSON.stringify({ ok: true, service: "universal-erp-api" }), {
        headers: { ...cors, "content-type": "application/json; charset=utf-8" }
      });
    }

    // TODO: Verify Firebase ID tokens with Firebase Admin/secure token verification
    // before implementing tenant-scoped business endpoints.
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { ...cors, "content-type": "application/json; charset=utf-8" }
    });
  }
};