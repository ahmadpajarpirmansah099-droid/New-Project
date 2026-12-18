import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { catalogByName, receiptFromRow, requestId } from "./rows.mjs";

// Bot Barang Masuk for Bar Lazy Jennie: reads the "ok" rows of the WA bot's Sheet and records each
// one as a Stock Opname Barang Masuk. Called by the WA bot right after it writes the Sheet, and
// every 15 minutes as a fallback. Deployed with --no-verify-jwt; the x-sync-key header guards it.

const DIVISION_ID = "b2dbd223-85da-4c72-bec0-a33e29a91600"; // Bar, Lazy Jennie
const BOT_EMAIL = "bot-barang-masuk@barapp.site";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
const SYNC_KEY = Deno.env.get("BARANG_MASUK_SYNC_KEY") ?? "";
const SHEET_URL = Deno.env.get("BARANG_MASUK_SHEET_URL") ?? "";
const SHEET_KEY = Deno.env.get("BARANG_MASUK_SHEET_KEY") ?? "";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

function sameSecret(a: string, b: string) {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function supabase(path: string, init: RequestInit = {}) {
  const response = await fetch(SUPABASE_URL + path, {
    ...init,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: "Bearer " + SERVICE_ROLE_KEY, "Content-Type": "application/json", ...init.headers },
  });
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { ok: response.ok, status: response.status, body };
}

async function sheet(action: string, extra: Record<string, unknown> = {}) {
  const response = await fetch(SHEET_URL, {
    method: "POST",
    body: JSON.stringify({ action, key: SHEET_KEY, ...extra }),
  });
  const body = await response.json();
  if (!body?.ok) throw new Error("Sheet " + action + " gagal: " + (body?.error || response.status));
  return body;
}

// One-time: a bot account that can never sign in, linked to Bar Lazy Jennie only.
async function setup() {
  const password = crypto.randomUUID() + crypto.randomUUID(); // thrown away; the account is banned anyway
  const created = await supabase("/auth/v1/admin/users", {
    method: "POST",
    body: JSON.stringify({ email: BOT_EMAIL, password, email_confirm: true, ban_duration: "876000h",
      user_metadata: { display_name: "Bot Barang Masuk" } }),
  });
  if (!created.ok) return json({ ok: false, error: "akun bot gagal dibuat", detail: created.body?.msg || created.status }, 500);
  const linked = await supabase("/rest/v1/rpc/stock_opname_bot_link", {
    method: "POST",
    body: JSON.stringify({ division: DIVISION_ID, bot: created.body.id }),
  });
  if (!linked.ok) return json({ ok: false, error: "akun bot gagal dihubungkan", detail: linked.body?.message }, 500);
  return json({ ok: true, bot: created.body.id });
}

async function sync() {
  const { rows } = await sheet("barapp_rows");
  if (!rows?.length) return json({ ok: true, saved: 0, failed: 0, retry: 0 });

  const master = await supabase("/rest/v1/workspace_module_state?select=payload&division_id=eq." + DIVISION_ID +
    "&module_key=eq.master_data:" + DIVISION_ID);
  if (!master.ok || !master.body?.[0]) throw new Error("Master Barang tidak terbaca");
  const byName = catalogByName(master.body[0].payload);

  const updates: { _tab: string; _row: number; value: string }[] = [];
  let saved = 0, failed = 0, retry = 0;
  for (const row of rows) {
    const mark = (value: string) => updates.push({ _tab: row._tab, _row: row._row, value });
    const built = receiptFromRow(row, byName);
    if (built.error) { mark("Gagal: " + built.error); failed++; continue; }
    const request = await requestId(row);
    let result = { ok: false, status: 0, body: null as any };
    // Another save between reading the revision and writing is retried; the request id keeps it single.
    for (let attempt = 0; attempt < 3; attempt++) {
      result = await supabase("/rest/v1/rpc/stock_opname_bot_receipt", {
        method: "POST",
        body: JSON.stringify({ division: DIVISION_ID, request, input: built.input }),
      });
      if (result.ok || !String(result.body?.message || "").startsWith("Data berubah")) break;
    }
    const time = new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "short" });
    if (result.ok) { mark("Masuk BarApp " + time); saved++; }
    else if (result.status >= 500 || String(result.body?.message || "").startsWith("Data berubah")) retry++; // left blank: next run tries again
    else { mark("Gagal: " + (result.body?.message || "error " + result.status)); failed++; }
  }
  if (updates.length) await sheet("barapp_mark", { updates });
  return json({ ok: true, saved, failed, retry });
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !SYNC_KEY || !SHEET_URL || !SHEET_KEY) {
    console.error("barang-masuk-sync is missing a secret.");
    return json({ error: "not_configured" }, 503);
  }
  if (!sameSecret(request.headers.get("x-sync-key") ?? "", SYNC_KEY)) return json({ error: "forbidden" }, 403);
  let body: { action?: string } = {};
  try { body = await request.json(); } catch { /* empty body means sync */ }
  try {
    return body.action === "setup" ? await setup() : await sync();
  } catch (error) {
    console.error("barang-masuk-sync failed:", error);
    return json({ ok: false, error: String((error as Error)?.message || error).slice(0, 200) }, 500);
  }
});
