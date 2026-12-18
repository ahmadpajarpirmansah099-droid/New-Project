import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { isBraked, recordFailedLogin, recordLogin } from "./brake.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const PUBLISHABLE_KEY =
  Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
  Deno.env.get("SUPABASE_ANON_KEY") ??
  "";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://barapp.site",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

// Supabase's gateway does not pass x-forwarded-for; cf-connecting-ip is set by Cloudflare and cannot be spoofed by the caller.
function clientIp(request: Request) {
  return request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip") || "";
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  if (!SUPABASE_URL || !PUBLISHABLE_KEY) {
    console.error("Auth proxy is missing its Supabase URL or publishable key.");
    return jsonResponse({ error: "auth_service_unavailable" }, 503);
  }

  let input: { email?: unknown; password?: unknown };
  try {
    input = await request.json();
  } catch {
    return jsonResponse({ error: "invalid_request" }, 400);
  }

  const email = typeof input.email === "string" ? input.email.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!email || !password || email.length > 320 || password.length > 1024) {
    return jsonResponse({ error: "invalid_request" }, 400);
  }

  const ip = clientIp(request);
  if (isBraked(ip, email)) return jsonResponse({ error: "rate_limited" }, 429);

  let authResponse: Response;
  try {
    authResponse = await fetch(SUPABASE_URL + "/auth/v1/token?grant_type=password", {
      method: "POST",
      headers: {
        apikey: PUBLISHABLE_KEY,
        Authorization: "Bearer " + PUBLISHABLE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password }),
    });
  } catch (error) {
    console.error("Supabase Auth request failed:", error);
    return jsonResponse({ error: "auth_service_unavailable" }, 503);
  }

  const responseText = await authResponse.text();
  let authPayload: Record<string, unknown> = {};
  try {
    authPayload = responseText ? JSON.parse(responseText) : {};
  } catch {
    authPayload = {};
  }

  if (!authResponse.ok) {
    const status = authResponse.status;
    const isServiceError = status >= 500;
    if (!isServiceError && status !== 429) recordFailedLogin(ip, email);
    return jsonResponse(
      { error: status === 429 ? "rate_limited" : isServiceError ? "auth_service_unavailable" : "invalid_credentials" },
      status === 429 ? 429 : isServiceError ? 503 : 401,
    );
  }

  recordLogin(ip, email);
  return jsonResponse(authPayload, 200);
});
