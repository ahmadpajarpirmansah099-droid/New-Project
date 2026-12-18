'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'supabase/functions/barang-masuk-sync/rows.mjs')).href);

const payload = {
  active_scope_id: 's',
  masterItems: [
    { id: 'aj', scope_id: 's', status: 'active', nama_barang: 'Apple Juice (Diamond)', konversi_satuan: [{ unit: 'ML', factor: 1 }, { unit: 'LITER', factor: 1000 }] },
    { id: 'old', scope_id: 's', status: 'inactive', nama_barang: 'Sirup Lavender', konversi_satuan: [{ unit: 'ML', factor: 1 }] },
    { id: 'x1', scope_id: 's', status: 'active', nama_barang: 'Es Batu', konversi_satuan: [{ unit: 'GR', factor: 1 }] },
    { id: 'x2', scope_id: 's', status: 'active', nama_barang: 'es batu', konversi_satuan: [{ unit: 'GR', factor: 1 }] },
    { id: 'other', scope_id: 'old-scope', status: 'active', nama_barang: 'Kopi Lama', konversi_satuan: [{ unit: 'GR', factor: 1 }] }
  ]
};
const row = (over) => ({ 'ID Pesan': 'msg-1', 'Nama Barang': 'Apple Juice (Diamond)', Jumlah: '30', Satuan: 'liter',
  Tanggal: '2026-12-18', 'Pesan Asli': 'jus apel 30l/3ctn', ...over });

test('an ok Sheet row becomes one Barang Masuk line in the Master unit', async () => {
  const { catalogByName, receiptFromRow } = await load();
  const { input, error } = receiptFromRow(row({ Jumlah: '1,5' }), catalogByName(payload));
  assert.equal(error, undefined);
  assert.deepEqual(input, { type: 'receipt', start: '2026-12-18', end: '2026-12-18',
    lines: [{ key: 'm:aj', qty: '1.5', unit: 'LITER', invoice_total: '', note: 'WA: jus apel 30l/3ctn' }] });
});

test('a row with only a package count uses Jumlah Kemasan and Kemasan', async () => {
  const { catalogByName, receiptFromRow } = await load();
  const byName = catalogByName({ active_scope_id: 's', masterItems: [{ id: 'fm', scope_id: 's', status: 'active', nama_barang: 'Freshmilk',
    konversi_satuan: [{ unit: 'ML', factor: 1 }, { unit: 'KARTON', factor: 12000 }] }] });
  const base = { 'ID Pesan': 'm', 'Nama Barang': 'Freshmilk', Tanggal: '2026-12-18', 'Pesan Asli': 'susu 1ctn' };
  assert.deepEqual(receiptFromRow({ ...base, Jumlah: '', Satuan: '', 'Jumlah Kemasan': '1', Kemasan: 'Karton' }, byName).input.lines[0],
    { key: 'm:fm', qty: '1', unit: 'KARTON', invoice_total: '', note: 'WA: susu 1ctn' });
  // Contents win when both pairs are usable; an unknown contents unit falls back to the package pair.
  assert.equal(receiptFromRow({ ...base, Jumlah: '500', Satuan: 'ml', 'Jumlah Kemasan': '1', Kemasan: 'Karton' }, byName).input.lines[0].unit, 'ML');
  assert.equal(receiptFromRow({ ...base, Jumlah: '1', Satuan: 'Liter', 'Jumlah Kemasan': '1', Kemasan: 'Karton' }, byName).input.lines[0].unit, 'KARTON');
  assert.match(receiptFromRow({ ...base, Jumlah: '', 'Jumlah Kemasan': '' }, byName).error, /jumlah kosong/);
  assert.match(receiptFromRow({ ...base, Jumlah: '3', Satuan: '' }, byName).error, /satuan ""/);
});

test('rows the bot cannot match safely are refused with a reason', async () => {
  const { catalogByName, receiptFromRow } = await load();
  const byName = catalogByName(payload);
  assert.match(receiptFromRow(row({ 'Nama Barang': 'Sirup Lavender' }), byName).error, /tidak ada di Master/);
  assert.match(receiptFromRow(row({ 'Nama Barang': 'Kopi Lama' }), byName).error, /tidak ada di Master/);
  assert.match(receiptFromRow(row({ 'Nama Barang': 'ES BATU', Satuan: 'gr' }), byName).error, /lebih dari satu/);
  assert.match(receiptFromRow(row({ Satuan: 'ctn' }), byName).error, /satuan/);
  assert.match(receiptFromRow(row({ Jumlah: '0' }), byName).error, /jumlah/);
  assert.match(receiptFromRow(row({ Tanggal: '18/12/2026' }), byName).error, /tanggal/);
  assert.match(receiptFromRow(row({ 'ID Pesan': '' }), byName).error, /ID Pesan/);
});

test('the same Sheet row always gets the same request id', async () => {
  const { requestId } = await load();
  const a = await requestId(row());
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(await requestId(row({ 'Nama Barang': ' apple juice (diamond) ' })), a);
  assert.notEqual(await requestId(row({ 'Nama Barang': 'Es Batu' })), a);
  assert.notEqual(await requestId(row({ 'ID Pesan': 'msg-2' })), a);
});
