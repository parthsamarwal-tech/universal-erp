const frontend = process.env.ERP_FRONTEND_URL || "https://universal-erp-frontend.pages.dev";
const api = process.env.ERP_API_URL || "https://universal-erp-api.parthsamarwal.workers.dev";

async function check(name, url, init, expectedStatus, validate) {
  const response = await fetch(url, init);
  const body = await response.text();
  if (response.status !== expectedStatus) {
    throw new Error(`${name}: expected HTTP ${expectedStatus}, received ${response.status}: ${body.slice(0, 300)}`);
  }
  if (validate) validate(response, body);
  console.log(`PASS ${name} (HTTP ${response.status})`);
}

await check("frontend production page", frontend, {}, 200, (response, body) => {
  if (!response.headers.get("content-type")?.includes("text/html") || !body.includes("<")) {
    throw new Error("Frontend did not return an HTML document");
  }
});
await check("Worker health endpoint", `${api}/health`, {}, 200, (_response, body) => {
  const data = JSON.parse(body);
  if (data.ok !== true || data.service !== "universal-erp-api") throw new Error("Unexpected health payload");
});
await check("session rejects anonymous access", `${api}/api/session`, {}, 401);
await check("tenant list rejects anonymous access", `${api}/api/my/tenants`, {}, 401);
await check("Worker rejects untrusted browser origin", `${api}/health`, {
  headers: { Origin: "https://untrusted.example" }
}, 403);

console.log("Production smoke checks passed. Authenticated role and cross-tenant browser E2E still require dedicated test accounts.");
