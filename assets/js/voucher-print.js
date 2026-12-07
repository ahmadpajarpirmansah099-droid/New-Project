/* QR Voucher output: draw a voucher at 300 dpi, then PNG (with dpi), ZIP (stored, no compression) or print. */
(function (root) {
  const DPI = 300;
  const cmToPx = cm => Math.round(Number(cm) / 2.54 * DPI);

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // Canvas PNGs carry no physical size; a pHYs chunk right after IHDR makes print apps use 300 dpi.
  function withDpi(png, dpi = DPI) {
    for (let i = 8; i + 8 < png.length;) { // walk chunks; keep an existing pHYs
      const len = (png[i] << 24 | png[i + 1] << 16 | png[i + 2] << 8 | png[i + 3]) >>> 0;
      if (String.fromCharCode(png[i + 4], png[i + 5], png[i + 6], png[i + 7]) === 'pHYs') return png;
      i += 12 + len;
    }
    const ppm = Math.round(dpi / 0.0254);
    const chunk = new Uint8Array(21);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, 9);
    chunk.set([0x70, 0x48, 0x59, 0x73], 4);
    view.setUint32(8, ppm);
    view.setUint32(12, ppm);
    chunk[16] = 1;
    view.setUint32(17, crc32(chunk.subarray(4, 17)));
    const at = 33; // 8-byte signature + 25-byte IHDR
    const out = new Uint8Array(png.length + chunk.length);
    out.set(png.subarray(0, at));
    out.set(chunk, at);
    out.set(png.subarray(at), at + chunk.length);
    return out;
  }

  // files: [{ name, bytes: Uint8Array }]. PNGs are already compressed, so entries are stored as-is.
  function zip(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    for (const file of files) {
      const name = enc.encode(file.name), crc = crc32(file.bytes), size = file.bytes.length;
      const local = new Uint8Array(30 + name.length), l = new DataView(local.buffer);
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true);
      l.setUint32(14, crc, true); l.setUint32(18, size, true); l.setUint32(22, size, true); l.setUint16(26, name.length, true);
      local.set(name, 30);
      const entry = new Uint8Array(46 + name.length), c = new DataView(entry.buffer);
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      entry.set(name, 46);
      parts.push(local, file.bytes);
      central.push(entry);
      offset += local.length + size;
    }
    const centralSize = central.reduce((sum, e) => sum + e.length, 0);
    const end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  // ---------------------------------------------------------------- browser-only below
  let qrLib = null;
  function loadQrLib() {
    if (root.qrcode) return Promise.resolve();
    return qrLib || (qrLib = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'assets/vendor/qrcode-generator-2.0.4.js';
      s.onload = resolve;
      s.onerror = () => { qrLib = null; reject(new Error('Gagal memuat pembuat QR.')); };
      document.head.appendChild(s);
    }));
  }

  const templates = new Map();
  async function template(versionId) {
    if (!templates.has(versionId)) {
      templates.set(versionId, (async () => {
        const version = await root.VoucherService.templateVersion(versionId);
        const img = new Image();
        img.src = await root.VoucherService.templateImageUrl(version.image_path);
        await img.decode();
        return { version, img };
      })().catch(error => { templates.delete(versionId); throw error; }));
    }
    return templates.get(versionId);
  }

  // Draws the QR (and optional short code strip under it) where the template editor placed it.
  function drawQr(ctx, text, left, top, size) {
    const q = root.qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount(), cell = Math.floor(size / (n + 4)), pad = Math.floor((size - cell * n) / 2);
    ctx.fillStyle = '#fff';
    ctx.fillRect(left, top, size, size);
    ctx.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      if (q.isDark(r, c)) ctx.fillRect(left + pad + c * cell, top + pad + r * cell, cell, cell);
    }
  }

  async function render(voucher) {
    await loadQrLib();
    const { version: t, img } = await template(voucher.template_version_id);
    const W = cmToPx(t.print_width_cm), H = cmToPx(t.print_height_cm);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, W, H);
    const size = cmToPx(t.qr_size_cm), left = Math.round(W * t.qr_x_pct / 100), top = Math.round(H * t.qr_y_pct / 100);
    drawQr(ctx, voucher.token, left, top, size);
    if (t.show_short_code) {
      const strip = Math.round(size * 0.16);
      ctx.fillStyle = '#fff';
      ctx.fillRect(left, top + size, size, strip);
      ctx.fillStyle = '#111225';
      ctx.font = '700 ' + Math.round(strip * 0.72) + 'px ui-monospace, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(voucher.short_code, left + size / 2, top + size + strip / 2, size * 0.94);
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const bytes = withDpi(new Uint8Array(await blob.arrayBuffer()));
    return { bytes, widthCm: t.print_width_cm, heightCm: t.print_height_cm };
  }

  const fileName = v => v.short_code + '.png';
  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  const pngBlob = bytes => new Blob([bytes], { type: 'image/png' });

  async function downloadPng(voucher) {
    save(pngBlob((await render(voucher)).bytes), fileName(voucher));
  }

  // Returns false when the device cannot share files, so the caller can fall back to a download.
  async function share(voucher) {
    const file = new File([(await render(voucher)).bytes], fileName(voucher), { type: 'image/png' });
    if (!navigator.canShare?.({ files: [file] })) return false;
    await navigator.share({ files: [file], title: 'Voucher ' + voucher.short_code });
    return true;
  }

  // shortcut: the ZIP is built in memory, so it is split into parts of 100 vouchers (~100-300 MB max); stream it if batches grow.
  async function downloadZip(vouchers, baseName, onProgress) {
    const parts = Math.ceil(vouchers.length / 100);
    for (let p = 0; p < parts; p++) {
      const files = [];
      for (const v of vouchers.slice(p * 100, p * 100 + 100)) {
        files.push({ name: fileName(v), bytes: (await render(v)).bytes });
        onProgress?.(p * 100 + files.length, vouchers.length);
      }
      save(zip(files), baseName + (parts > 1 ? '-bagian-' + (p + 1) : '') + '.zip');
    }
  }

  async function print(vouchers, onProgress) {
    const box = document.createElement('div');
    box.className = 'vc-print';
    const urls = [];
    for (const v of vouchers) {
      const out = await render(v);
      const img = new Image();
      img.src = URL.createObjectURL(pngBlob(out.bytes));
      urls.push(img.src);
      img.alt = '';
      img.style.width = out.widthCm + 'cm';
      img.style.height = out.heightCm + 'cm';
      box.appendChild(img);
      onProgress?.(urls.length, vouchers.length);
    }
    document.body.appendChild(box);
    document.body.classList.add('vc-printing');
    await Promise.all([...box.querySelectorAll('img')].map(i => i.decode().catch(() => {})));
    const done = () => {
      document.body.classList.remove('vc-printing');
      box.remove();
      urls.forEach(u => URL.revokeObjectURL(u));
      root.removeEventListener('afterprint', done);
    };
    root.addEventListener('afterprint', done);
    root.print();
  }

  const api = { crc32, withDpi, zip, cmToPx, render, downloadPng, share, downloadZip, print };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VoucherPrint = api;
})(typeof window !== 'undefined' ? window : globalThis);
