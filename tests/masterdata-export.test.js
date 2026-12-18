'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the Excel export opens in the vendored SheetJS with its sheets and cells intact', async () => {
  const window = { document: { addEventListener() {} }, VoucherPrint: require('../assets/js/voucher-print.js') };
  vm.runInNewContext(read('assets/js/masterdata-export.js'), { window, Blob, TextEncoder });
  const blob = window.MasterDataExport.makeWorkbookBlob([
    { name: 'Master Barang', columns: ['Nama', 'Harga'], rows: [{ Nama: 'Susu & "Gula" <1>', Harga: 12500 }] },
    { name: 'Kosong', columns: ['Nama'], rows: [] }
  ]);

  const XLSX = new Function(read('assets/vendor/xlsx-0.20.3.min.js') + '\nreturn XLSX;')();
  const book = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: 'array' });
  assert.deepEqual(book.SheetNames, ['Master Barang', 'Kosong']);
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets['Master Barang']), [{ Nama: 'Susu & "Gula" <1>', Harga: 12500 }]);
});
