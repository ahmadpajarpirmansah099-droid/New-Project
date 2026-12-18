// Turns one "ok" row of the WA bot's Sheet into a Stock Opname Barang Masuk input.
// Plain JS so node's tests and the Deno function share it.

const norm = (value) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

// Active Master Barang of the division, by lower-case name. A name used twice is marked ambiguous.
export function catalogByName(payload) {
  const byName = new Map();
  for (const item of payload?.masterItems || []) {
    if (item.status !== 'active' || (item.scope_id ?? null) !== (payload.active_scope_id ?? null)) continue;
    const key = norm(item.nama_barang);
    byName.set(key, byName.has(key) ? null : item);
  }
  return byName;
}

// Returns { input } ready for stock_opname_bot_receipt, or { error } with a reason for the Sheet.
export function receiptFromRow(row, byName) {
  const name = String(row['Nama Barang'] ?? '').trim();
  if (!String(row['ID Pesan'] ?? '').trim()) return { error: 'baris tanpa ID Pesan' };
  if (!byName.has(norm(name))) return { error: 'barang "' + name + '" tidak ada di Master Barang aktif' };
  const item = byName.get(norm(name));
  if (!item) return { error: 'nama "' + name + '" dipakai lebih dari satu barang di Master' };
  const unit = (item.konversi_satuan || []).find((u) => norm(u.unit) === norm(row['Satuan']))?.unit;
  if (!unit) return { error: 'satuan "' + row['Satuan'] + '" tidak ada di konversi ' + item.nama_barang };
  const qty = Number(String(row['Jumlah'] ?? '').trim().replace(',', '.'));
  if (!Number.isFinite(qty) || qty <= 0) return { error: 'jumlah "' + row['Jumlah'] + '" tidak valid' };
  const day = String(row['Tanggal'] ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: 'tanggal "' + day + '" tidak valid' };
  const note = ('WA: ' + String(row['Pesan Asli'] ?? '').trim()).slice(0, 200);
  return { input: { type: 'receipt', start: day, end: day,
    lines: [{ key: 'm:' + item.id, qty: String(qty), unit, invoice_total: '', note }] } };
}

// The same Sheet row always maps to the same request id, so saving it twice is a no-op in the database.
export async function requestId(row) {
  const text = 'barang-masuk-sync|' + String(row['ID Pesan']).trim() + '|' + norm(row['Nama Barang']);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  hash[6] = (hash[6] & 0x0f) | 0x50; // version 5-style name-based id
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = Array.from(hash.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}
