const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { crc32, withDpi, zip, cmToPx, sheetLayout, pdf } = require('../assets/js/voucher-print.js');

// A 1x1 PNG built by hand: signature + IHDR + IDAT + IEND.
function tinyPng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0))]));
}

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('withDpi adds one valid pHYs chunk at 300 dpi right after IHDR, and only once', () => {
  const png = withDpi(tinyPng());
  const buf = Buffer.from(png);
  assert.equal(buf.toString('latin1', 37, 41), 'pHYs');
  assert.equal(buf.readUInt32BE(41), 11811); // 300 dpi in pixels per metre
  assert.equal(buf[49], 1);
  assert.equal(buf.readUInt32BE(50), crc32(buf.subarray(37, 50)));
  assert.equal(withDpi(png).length, png.length);
});

test('zip stores files with names, sizes and a central directory', async () => {
  const a = new TextEncoder().encode('voucher A'), b = new Uint8Array([1, 2, 3]);
  const buf = Buffer.from(await zip([{ name: 'VCH-AAAA1111.png', bytes: a }, { name: 'VCH-BBBB2222.png', bytes: b }]).arrayBuffer());
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  assert.equal(buf.readUInt32LE(14), crc32(a));
  assert.equal(buf.toString('utf8', 30, 46), 'VCH-AAAA1111.png');
  const end = buf.length - 22;
  assert.equal(buf.readUInt32LE(end), 0x06054b50);
  assert.equal(buf.readUInt16LE(end + 10), 2);
  const cdOffset = buf.readUInt32LE(end + 16);
  assert.equal(buf.readUInt32LE(cdOffset), 0x02014b50);
  assert.equal(cdOffset + buf.readUInt32LE(end + 12), end);
});

test('print size: 15 cm at 300 dpi', () => {
  assert.equal(cmToPx(15), 1772);
});

test('A4 layout picks the orientation that fits more vouchers, centred', () => {
  const big = sheetLayout(15, 10);
  assert.deepEqual([big.landscape, big.cols, big.rows], [false, 1, 2]);
  assert.equal(big.x0, 3);
  const card = sheetLayout(8.5, 5.1);
  assert.deepEqual([card.cols * card.rows], [10]);
  const wide = sheetLayout(25, 9);
  assert.deepEqual([wide.landscape, wide.cols, wide.rows], [true, 1, 2]);
  assert.throws(() => sheetLayout(30, 30), /lebih besar dari A4/);
});

test('pdf: every xref offset points at its object, one A4 page per image', async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const buf = Buffer.from(await pdf([{ jpeg, w: 2480, h: 3508, landscape: false }, { jpeg, w: 3508, h: 2480, landscape: true }]).arrayBuffer());
  const text = buf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF'));
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.equal(text.slice(xref, xref + 4), 'xref');
  const rows = text.slice(xref).split('\n').slice(3, 11);
  rows.forEach((row, i) => assert.equal(text.slice(Number(row.slice(0, 10)), Number(row.slice(0, 10)) + String(i + 1).length + 6), (i + 1) + ' 0 obj'));
  assert.match(text, /\/Count 2/);
  assert.match(text, /\/MediaBox \[0 0 841\.89 595\.28\]/);
});
