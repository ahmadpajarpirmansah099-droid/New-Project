/* QR Voucher UI: developer page (#page-vouchers) and the scan popup (#vcPopup) used by the guest and reservation forms.
   Markup follows the design session's qr-voucher-markup.md; every action is a data-vc attribute handled at the bottom. */
(function () {
  const svc = () => window.VoucherService;
  const out = () => window.VoucherPrint;
  const $ = id => document.getElementById(id);
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fail = (error, fallback) => { console.error(error); toast(error?.message || fallback || 'Terjadi kesalahan. Coba lagi.', 'error'); };
  const wide = () => matchMedia('(min-width: 900px)').matches;
  const chev = '<span class="so-picker-chevron" aria-hidden="true"></span>';
  const closeBtn = '<button class="close" type="button" data-vc="sheet-close" aria-label="Tutup">✕</button>';
  const ICON = {
    qr: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3M21 21v.01M12 7v3a2 2 0 0 1-2 2H7M3 12h.01M12 3h.01M12 16v.01M16 12h1M21 12v.01M12 21v-1"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="16" height="10" x="4" y="11" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'
  };
  const STATUS = { active: 'Aktif', bound: 'Terikat', redeemed: 'Terpakai', expired: 'Kedaluwarsa', voided: 'Dibatalkan' };
  const PHONE_OK = phone => /^(\+?62|0)\d{8,13}$/.test(String(phone || '').replace(/[\s-]/g, ''));

  // ---------------------------------------------------------------- dates (outlet time, Asia/Jakarta)
  const TZ = 'Asia/Jakarta';
  const keyOf = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
  const todayKey = () => keyOf(new Date());
  const startIso = key => key + 'T00:00:00+07:00';
  const endIso = key => { const d = new Date(startIso(key)); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString(); };
  const lastKey = untilIso => keyOf(new Date(Date.parse(untilIso) - 1)); // valid_until is exclusive
  const fmtKey = key => key ? new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(key + 'T00:00:00Z')) : '—';
  const fmtDay = iso => iso ? fmtKey(keyOf(new Date(iso))) : '—';
  const fmtUntil = iso => iso ? fmtKey(lastKey(iso)) : '—';
  const fmtAt = iso => iso ? new Intl.DateTimeFormat('id-ID', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '—';
  const fmtRange = (from, until) => fmtDay(from) + ' – ' + fmtUntil(until);

  // ---------------------------------------------------------------- small dialogs (same look as Stock Opname pickers)
  function dialog(title, content, footer = '') {
    const d = document.createElement('dialog');
    d.className = 'so-picker-dialog';
    d.setAttribute('aria-label', title);
    d.innerHTML = '<header><h2>' + h(title) + '</h2><button type="button" data-picker-close>Tutup</button></header><div class="so-picker-content">' + content + '</div>' + footer;
    document.body.appendChild(d);
    d.showModal();
    d.addEventListener('close', () => d.remove(), { once: true });
    d.querySelector('[data-picker-close]').addEventListener('click', () => d.close());
    d.addEventListener('click', ev => { if (ev.target === d) d.close(); });
    return d;
  }
  function pickChoice(title, options, current) {
    return new Promise(resolve => {
      const d = dialog(title, '<div class="so-choice-list">' + options.map((o, i) => '<button type="button" data-i="' + i + '" class="' + (o.value === current ? 'is-selected' : '') + '"><span>' + h(o.label) + '</span><span class="so-choice-check">' + (o.value === current ? '✓' : '') + '</span></button>').join('') + '</div>');
      let picked;
      d.querySelector('.so-choice-list').addEventListener('click', ev => {
        const b = ev.target.closest('[data-i]');
        if (b) { picked = options[Number(b.dataset.i)]; d.close(); }
      });
      d.addEventListener('close', () => resolve(picked), { once: true });
    });
  }
  function pickDate(title, current) {
    return new Promise(resolve => {
      let selected = current || todayKey();
      const cursor = new Date(selected + 'T12:00:00Z');
      cursor.setUTCDate(1);
      const d = dialog(title, '<div class="so-calendar-nav"><button type="button" data-month="-1" aria-label="Bulan sebelumnya">‹</button><strong class="so-calendar-title"></strong><button type="button" data-month="1" aria-label="Bulan berikutnya">›</button></div><div class="so-calendar-grid"></div><p class="so-calendar-selected"></p>',
        '<footer><button type="button" data-cancel>Batal</button><button type="button" class="so-primary" data-apply>Gunakan tanggal</button></footer>');
      const draw = () => {
        const y = cursor.getUTCFullYear(), m = cursor.getUTCMonth(), first = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7, days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
        let cells = '<span>Sen</span><span>Sel</span><span>Rab</span><span>Kam</span><span>Jum</span><span>Sab</span><span>Min</span>' + '<span class="so-calendar-empty"></span>'.repeat(first);
        for (let day = 1; day <= days; day++) {
          const value = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
          cells += '<button type="button" data-date="' + value + '" class="' + (value === selected ? 'is-selected' : '') + '">' + day + '</button>';
        }
        d.querySelector('.so-calendar-title').textContent = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(cursor);
        d.querySelector('.so-calendar-grid').innerHTML = cells;
        d.querySelector('.so-calendar-selected').textContent = fmtKey(selected);
      };
      draw();
      let result = null;
      d.addEventListener('click', ev => {
        const t = ev.target.closest('button');
        if (!t) return;
        if (t.dataset.month) { cursor.setUTCMonth(cursor.getUTCMonth() + Number(t.dataset.month)); draw(); }
        else if (t.dataset.date) { selected = t.dataset.date; draw(); }
        else if (t.hasAttribute('data-apply')) { result = selected; d.close(); }
        else if (t.hasAttribute('data-cancel')) d.close();
      });
      d.addEventListener('close', () => resolve(result), { once: true });
    });
  }
  // A reason sheet for audited corrections. Resolves with the trimmed reason, or null when cancelled.
  function askReason(title, lead, facts, confirmLabel, extra = '') {
    return new Promise(resolve => {
      openSheet('<div class="sheet-head"><h2>' + h(title) + '</h2>' + closeBtn + '</div><p class="vc-lead">' + h(lead) + '</p>' + facts + extra +
        '<div class="field flt"><label class="flt-label" for="vcReason">Alasan (wajib)</label><textarea id="vcReason" placeholder=" " rows="2" maxlength="300"></textarea></div>' +
        '<div class="sheet-actions"><button type="button" class="secondary" data-vc="sheet-close">Kembali</button><button type="button" class="primary vc-danger" id="vcReasonOk" disabled>' + h(confirmLabel) + '</button></div>');
      const input = $('vcReason'), ok = $('vcReasonOk');
      input.addEventListener('input', () => { ok.disabled = !input.value.trim(); });
      ok.addEventListener('click', () => { const reason = input.value.trim(); pendingReason = null; closeSheet(); resolve(reason); });
      pendingReason = resolve; // the close button and backdrop resolve null through closeReasonSheet
      input.focus();
    });
  }
  let pendingReason = null;
  function closeReasonSheet() { if (pendingReason) { pendingReason(null); pendingReason = null; } closeSheet(); }

  // ---------------------------------------------------------------- developer page state
  const S = { tab: 'list', filters: {}, anim: null, rowsFresh: false, tplFilter: 'active', catFilter: 'active', rows: [], total: 0, cats: [], batches: [], templates: [], selected: null, batchForm: null, editor: null, busy: false };
  const page = () => $('page-vouchers');
  const TABS = [['list', 'Daftar'], ['batch', 'Batch'], ['template', 'Template'], ['category', 'Kategori']];
  const head = () => '<div class="so-head"><div><h1>QR Voucher</h1><p>' + h(window.AppAuth?.getContext()?.workspaceName || '') + ' · hanya developer</p></div></div>' +
    '<div class="vc-tabs" role="tablist" aria-label="Bagian QR Voucher">' + TABS.map(([k, label]) => '<button type="button" role="tab" data-vc="tab" data-v="' + k + '" aria-selected="' + (S.tab === k) + '">' + label + '</button>').join('') + '</div>';
  const select = (label, value, attrs) => '<button class="vc-select" type="button" ' + attrs + '><span><small>' + h(label) + '</small><b>' + h(value) + '</b></span>' + chev + '</button>';
  const chip = (status, text) => '<span class="vc-chip is-' + status + '"><span class="vc-light is-' + status + '" aria-hidden="true"></span>' + h(text) + '</span>';
  const catLabel = c => c.name + ' (' + c.prefix + ')';
  const batchLive = b => !b.cancelled_at && ((b.counts?.active || 0) + (b.counts?.bound || 0)) > 0;
  const batchLabel = b => b.category + ' · ' + fmtAt(b.created_at) + ' (' + b.quantity + ')'; // time tells same-day batches apart

  async function show() {
    S.editor = null;
    page().innerHTML = head() + '<section class="so-panel"><p class="vc-hint">Memuat…</p></section>';
    try {
      [S.cats, S.batches, S.templates] = await Promise.all([svc().categories(), svc().batches(), svc().templates()]);
      if (S.tab === 'list') await loadList();
      render();
    } catch (error) { fail(error, 'QR Voucher gagal dimuat.'); }
  }

  function render() {
    if (S.editor) { renderEditor(); return; }
    const body = { list: listHtml, batch: batchHtml, template: templatesHtml, category: categoriesHtml }[S.tab]();
    page().innerHTML = head() + '<div class="vc-body' + (S.anim ? ' vc-slide-' + S.anim : '') + '">' + body + '</div>';
    if (S.rowsFresh) page().querySelector('.vc-list')?.classList.add('is-fresh'); // rows rise in only after a fresh load, not on every redraw
    S.anim = null; S.rowsFresh = false;
    hydrateImages(page());
  }

  // Template images live in a private bucket; <img data-path> get a blob: URL once downloaded.
  function hydrateImages(root) {
    root.querySelectorAll('img[data-path]').forEach(img => {
      svc().templateImageUrl(img.dataset.path).then(url => { img.src = url; }).catch(() => {});
      img.removeAttribute('data-path');
    });
  }

  // ---------------------------------------------------------------- list + detail
  async function loadList(more) {
    const res = await svc().list(S.filters, more ? S.rows.length : 0);
    S.rows = more ? S.rows.concat(res.rows) : res.rows;
    S.total = res.total;
    S.rowsFresh = !more;
  }
  function listHtml() {
    const f = S.filters;
    const cat = S.cats.find(c => c.id === f.category_id), batch = S.batches.find(b => b.id === f.batch_id);
    const rows = S.rows.map((r, i) => '<li style="--i:' + Math.min(i, 12) + '"><button class="vc-row" type="button" data-vc="open" data-id="' + r.id + '"' + (r.id === S.selected?.id ? ' aria-current="true"' : '') + '>' +
      '<span class="vc-light is-' + r.status + '" aria-hidden="true"></span><span class="vc-code vc-mono">' + h(r.code_hint) + '</span><span class="vc-cat">' + h(r.category) + '</span>' +
      '<span class="vc-state">' + STATUS[r.status] + '</span><span class="vc-until">s/d ' + fmtUntil(r.valid_until) + '</span><span class="vc-used">' + (r.used_at ? fmtAt(r.used_at) : '—') + '</span></button></li>').join('');
    const panel = '<section class="so-panel"><div class="vc-panel-head"><h2>Daftar voucher</h2><small>' + S.total + ' voucher</small></div>' +
      '<div class="vc-filters">' + select('Status', f.status ? STATUS[f.status] : 'Semua', 'data-vc="filter" data-v="status"') +
      select('Kategori', cat ? cat.name : 'Semua', 'data-vc="filter" data-v="category_id"') + select('Batch', batch ? batchLabel(batch) : 'Semua', 'data-vc="filter" data-v="batch_id"') + '</div>' +
      '<div class="vc-actions is-3"><button type="button" data-vc="print-list">Cetak QR</button><button type="button" data-vc="zip-list">Unduh ZIP</button><button type="button" data-vc="a4-list">PDF A4</button></div>' +
      (S.rows.length ? '<div class="vc-list-head" aria-hidden="true"><span></span><span>Kode</span><span>Kategori</span><span>Status</span><span>Berlaku</span><span>Dipakai</span></div><ul class="vc-list">' + rows + '</ul>'
        : '<p class="vc-hint">Belum ada voucher' + (f.status || f.category_id || f.batch_id ? ' untuk filter ini.' : '. Buat batch dulu di tab Batch.') + '</p>') +
      (S.rows.length < S.total ? '<button class="secondary vc-more" type="button" data-vc="more">Muat 50 lagi</button>' : '') + '</section>';
    return '<div class="vc-layout">' + panel + '<aside class="so-panel vc-detail-panel" aria-label="Detail voucher">' + (S.selected ? detailHtml(S.selected) : '<p class="vc-hint">Pilih voucher untuk melihat detail.</p>') + '</aside></div>';
  }

  const EVENT = {
    created: () => 'Dibuat',
    downloaded: e => e.metadata?.purpose === 'print' ? 'Dicetak' : 'Diunduh',
    shared: () => 'Dibagikan',
    bound: e => 'Dipasang ke reservasi' + (e.reservation ? ' ' + e.reservation.name + ' (' + e.reservation.code + ')' : ''),
    unbound: e => 'Dilepas dari reservasi' + (e.metadata?.source === 'reservation_deleted' ? ' (reservasi dihapus)' : ' (reservasi dibatalkan)'),
    bind_rejected: e => 'Ditolak dipasang · ' + resultTitle(e.result),
    redeemed: e => 'Ditukar' + (e.guest ? ' · tamu ' + e.guest.name + ' (' + e.guest.ticket + ')' : ''),
    redeem_rejected: e => 'Ditolak · ' + resultTitle(e.result),
    voided: e => 'Dibatalkan' + (e.metadata?.reason ? ': "' + e.metadata.reason + '"' : ''),
    batch_voided: () => 'Batch dibatalkan',
    undone: e => 'Pemakaian dibatalkan' + (e.metadata?.reason ? ': "' + e.metadata.reason + '"' : ''),
    valid_period_changed: () => 'Masa berlaku diubah'
  };
  function detailHtml(v) {
    const used = [...v.events].reverse().find(e => e.type === 'redeemed');
    const bound = [...v.events].reverse().find(e => e.type === 'bound');
    const live = v.status === 'active' || v.status === 'bound';
    const facts = '<dt>Berlaku</dt><dd>' + fmtRange(v.valid_from, v.valid_until) + '</dd>' +
      (v.status === 'redeemed' ? '<dt>Dipakai</dt><dd>' + fmtAt(v.redeemed_at) + '</dd>' + (used?.guest ? '<dt>Tamu</dt><dd>' + h(used.guest.name) + ' · antrean ' + h(used.guest.ticket) + '</dd>' : '') + (used ? '<dt>Oleh</dt><dd>' + h(used.actor || '—') + '</dd>' : '') : '') +
      (v.status === 'bound' && bound?.reservation ? '<dt>Terikat</dt><dd>Reservasi ' + h(bound.reservation.name) + ' (' + h(bound.reservation.code) + ')</dd>' : '') +
      (v.status === 'voided' ? '<dt>Alasan</dt><dd>' + h(v.void_reason || '—') + '</dd>' : '');
    const events = [...v.events].reverse().map(e => '<li class="' + (['redeemed', 'bound'].includes(e.type) ? 'is-ok' : /rejected|voided/.test(e.type) ? 'is-bad' : '') + '"><b>' + h((EVENT[e.type] || (() => e.type))(e)) + '</b><small>' + fmtAt(e.at) + ' · ' + h(e.actor || 'sistem') + '</small></li>').join('');
    return '<div class="vc-detail-head"><div><span class="vc-code vc-mono">' + h(v.short_code) + '</span><p>' + h(v.view?.category || '') + '</p></div>' + chip(v.status, STATUS[v.status]) + '</div>' +
      '<dl class="vc-facts">' + facts + '</dl>' +
      '<div class="vc-actions"><button type="button" data-vc="png" data-id="' + v.id + '"' + (live ? '' : ' disabled') + '>Unduh PNG</button><button type="button" data-vc="share" data-id="' + v.id + '"' + (live ? '' : ' disabled') + '>Bagikan</button>' +
      '<button type="button" class="vc-danger vc-wide" data-vc="undo" data-id="' + v.id + '"' + (v.status === 'redeemed' ? '' : ' disabled') + '>Batalkan pemakaian…</button>' +
      '<button type="button" data-vc="validity" data-id="' + v.id + '"' + (['redeemed', 'voided'].includes(v.status) ? ' disabled' : '') + '>Ubah masa berlaku</button>' +
      '<button type="button" class="vc-danger" data-vc="void" data-id="' + v.id + '"' + (['redeemed', 'voided'].includes(v.status) ? ' disabled' : '') + '>Batalkan voucher</button></div>' +
      '<h3 class="vc-section-title">Riwayat</h3><ol class="vc-timeline">' + events + '</ol>';
  }
  async function openDetail(id) {
    try {
      S.selected = await svc().detail(id);
      if (wide()) render();
      else openSheet('<div class="sheet-head"><h2>Detail voucher</h2>' + closeBtn + '</div>' + detailHtml(S.selected));
    } catch (error) { fail(error, 'Detail voucher gagal dimuat.'); }
  }
  async function refreshAfterChange(id, message) {
    toast(message);
    await loadList();
    S.rowsFresh = false; // same list after an edit, so no rise-in
    S.batches = await svc().batches();
    if (id) S.selected = await svc().detail(id);
    render();
  }

  async function revealOne(id, purpose, channel) {
    const [v] = await svc().reveal([id], purpose, channel);
    if (!v) throw new Error('Voucher ini sudah tidak aktif, jadi tidak bisa diunduh.');
    return v;
  }
  // All printable (active or bound) voucher ids for a filter, revealed in chunks of 500.
  async function revealFiltered(filters, purpose, channel) {
    const ids = [];
    for (let offset = 0; ; offset += 500) {
      const res = await svc().list(filters, offset, 500);
      ids.push(...res.rows.filter(r => r.status === 'active' || r.status === 'bound').map(r => r.id));
      if (offset + 500 >= res.total) break;
    }
    if (!ids.length) throw new Error('Tidak ada voucher aktif untuk dicetak.');
    // Print holds every 300 dpi card in memory at once (~8 MB each); ZIP and PDF A4 already work in parts of 100.
    if (purpose === 'print' && ids.length > 100) throw new Error('Cetak QR maksimal 100 voucher sekaligus. Untuk ' + ids.length + ' voucher pakai PDF A4.');
    const vouchers = [];
    for (let i = 0; i < ids.length; i += 500) vouchers.push(...await svc().reveal(ids.slice(i, i + 500), purpose, purpose === 'download' ? channel : null));
    return vouchers;
  }
  async function output(kind, filters, name) {
    if (S.busy) return;
    S.busy = true;
    const progress = (n, total) => toast('Menyiapkan voucher ' + n + '/' + total + '…');
    try {
      const vouchers = await revealFiltered(filters, kind === 'print' ? 'print' : 'download', kind === 'a4' ? 'pdf' : 'zip');
      if (kind === 'print') await out().print(vouchers, progress);
      else { await out()[kind === 'a4' ? 'downloadA4' : 'downloadZip'](vouchers, name, progress); toast(vouchers.length + ' voucher diunduh'); }
    } catch (error) { fail(error, 'Voucher gagal disiapkan.'); }
    finally { S.busy = false; }
  }

  // ---------------------------------------------------------------- batches
  // The Batch filter lists running batches first; finished or cancelled ones sit behind one extra choice.
  function batchOptions(done) {
    const rows = S.batches.filter(b => batchLive(b) !== done).map(b => ({ value: b.id, label: batchLabel(b) }));
    if (done) return rows;
    const rest = S.batches.length - rows.length;
    return [{ value: '', label: 'Semua' }, ...rows, ...(rest ? [{ value: 'done', label: 'Tampilkan batch selesai (' + rest + ') ›' }] : [])];
  }
  function batchHtml() {
    const f = S.batchForm || (S.batchForm = { quantity: 100, from: todayKey(), until: '' });
    const cats = S.cats.filter(c => c.is_active), tpls = S.templates.filter(t => t.is_active && t.latest);
    if (!f.category_id && cats.length) f.category_id = (cats.find(c => c.is_default_manual) || cats[0]).id;
    if (!f.template_version_id && tpls.length) f.template_version_id = tpls[0].latest.id;
    const cat = S.cats.find(c => c.id === f.category_id);
    const form = '<section class="so-panel"><h2>Buat batch</h2>' +
      (cats.length ? '' : '<p class="vc-notice is-warn">Buat kategori aktif dulu di tab Kategori.</p>') + (tpls.length ? '' : '<p class="vc-notice is-warn">Buat template aktif dulu di tab Template.</p>') +
      '<div class="field">' + select('Kategori *', cat ? catLabel(cat) : 'Pilih', 'data-vc="batch-cat"') + '</div>' +
      '<div class="vc-two"><div class="field flt"><label class="flt-label" for="vcQty">Jumlah (1–500) *</label><input id="vcQty" placeholder=" " inputmode="numeric" value="' + h(f.quantity) + '" data-vc-input="qty"></div><div></div></div>' +
      '<div class="vc-two"><div class="field">' + select('Mulai berlaku *', fmtKey(f.from), 'data-vc="batch-date" data-v="from"') + '</div><div class="field">' + select('Berakhir *', f.until ? fmtKey(f.until) : 'Pilih', 'data-vc="batch-date" data-v="until"') + '</div></div>' +
      '<p class="vc-label">Template *</p><div class="vc-templates" role="radiogroup" aria-label="Template">' +
      tpls.map(t => '<button class="vc-template" type="button" role="radio" data-vc="batch-tpl" data-id="' + t.latest.id + '" aria-checked="' + (t.latest.id === f.template_version_id) + '"><img data-path="' + h(t.latest.image_path) + '" alt=""><span>' + h(t.name) + '<small>Versi ' + t.latest.version_no + '</small></span></button>').join('') + '</div>' +
      '<div class="sheet-actions"><button class="primary" type="button" data-vc="batch-create" id="vcBatchCreate">Buat ' + h(f.quantity) + ' voucher</button></div></section>';
    const live = S.batches.filter(batchLive), done = S.batches.filter(b => !batchLive(b));
    const list = '<section class="so-panel"><div class="vc-panel-head"><h2>Batch berjalan</h2><small>' + live.length + ' batch</small></div>' +
      (S.batches.length ? (live.length ? '' : '<p class="vc-hint">Tidak ada batch yang masih punya voucher aktif.</p>') : '<p class="vc-hint">Belum ada batch.</p>') + live.map(batchItem).join('') +
      (done.length ? '<details class="vc-done"><summary>Batch selesai (' + done.length + ')</summary>' + done.map(batchItem).join('') + '</details>' : '') + '</section>';
    return '<div class="vc-split">' + form + list + '</div>';
  }
  function batchItem(b) {
    const tpl = S.templates.find(t => t.latest?.id === b.template_version_id);
    if (b.cancelled_at) return '<div class="vc-item"><div><h3>' + h(b.category) + ' · ' + b.quantity + ' voucher</h3><p>Dibuat ' + fmtDay(b.created_at) + ' · dibatalkan ' + fmtDay(b.cancelled_at) + ': "' + h(b.cancel_reason) + '"</p></div><span class="vc-chip">Dibatalkan</span></div>';
    const counts = b.counts || {};
    const tags = ['active', 'bound', 'redeemed', 'expired', 'voided'].filter(s => counts[s]).map(s => chip(s, counts[s] + ' ' + STATUS[s].toLowerCase())).join('');
    return '<div class="vc-item"><div><h3>' + h(b.category) + ' · ' + b.quantity + ' voucher</h3><p>Dibuat ' + fmtDay(b.created_at) + ' · berlaku ' + fmtRange(b.valid_from, b.valid_until) + (tpl ? ' · template ' + h(tpl.name) : '') + '</p></div>' +
      (batchLive(b) ? '<span class="vc-chip is-active">Berjalan</span>' : '<span class="vc-chip">Selesai</span>') + '<div class="vc-tags">' + tags + '</div>' +
      (batchLive(b) ? '<div class="vc-actions"><button type="button" data-vc="print-batch" data-id="' + b.id + '">Cetak QR</button><button type="button" data-vc="zip-batch" data-id="' + b.id + '">Unduh ZIP</button><button type="button" data-vc="a4-batch" data-id="' + b.id + '">PDF A4</button><button type="button" class="vc-danger vc-wide" data-vc="void-batch" data-id="' + b.id + '">Batalkan batch…</button></div>' : '') + '</div>';
  }
  async function createBatch() {
    const f = S.batchForm, qty = Number(f.quantity);
    if (!f.category_id || !f.template_version_id) { toast('Pilih kategori dan template dulu.', 'error'); return; }
    if (!Number.isInteger(qty) || qty < 1 || qty > 500) { toast('Jumlah voucher harus 1–500.', 'error'); return; }
    if (!f.until || f.until < f.from) { toast('Tanggal berakhir harus sama atau setelah tanggal mulai.', 'error'); return; }
    if (S.busy) return;
    S.busy = true;
    f.key = f.key || svc().requestId(); // reused on retry so a double tap never makes two batches
    try {
      const res = await svc().createBatch({ category_id: f.category_id, template_version_id: f.template_version_id, quantity: qty, valid_from: startIso(f.from), valid_until: endIso(f.until) }, f.key);
      S.batchForm = null;
      S.batches = await svc().batches();
      render();
      toast(res.quantity + ' voucher dibuat');
    } catch (error) { fail(error, 'Batch gagal dibuat.'); }
    finally { S.busy = false; }
  }
  async function voidBatch(id) {
    const b = S.batches.find(x => x.id === id), c = b.counts || {};
    const n = (c.active || 0) + (c.bound || 0);
    const facts = '<dl class="vc-facts"><dt>Ikut dibatalkan</dt><dd>' + (c.active || 0) + ' aktif + ' + (c.bound || 0) + ' terikat</dd><dt>Tidak berubah</dt><dd>' + (c.redeemed || 0) + ' terpakai, ' + (c.voided || 0) + ' sudah dibatalkan</dd><dt>Reservasi</dt><dd>' + (c.bound || 0) + ' reservasi tetap jalan, tanpa voucher</dd></dl>';
    const reason = await askReason('Batalkan batch?', b.category + ' · ' + b.quantity + ' voucher · dibuat ' + fmtDay(b.created_at), facts, 'Batalkan ' + n + ' voucher');
    if (!reason) return;
    try {
      const res = await svc().voidBatch(id, reason, svc().requestId());
      S.batches = await svc().batches();
      render();
      toast((res.voided || 0) + ' voucher dibatalkan');
    } catch (error) { fail(error, 'Batch gagal dibatalkan.'); }
  }

  // ---------------------------------------------------------------- categories
  // Aktif / Nonaktif buttons beside a panel title; key is the S field that holds the choice.
  const ACTIVE_FILTER = { active: 'Aktif', inactive: 'Nonaktif' };
  const statusSeg = (key, label) => '<div class="vc-seg" role="group" aria-label="' + label + '" data-k="' + key + '" data-on="' + S[key] + '">' + Object.entries(ACTIVE_FILTER).map(([v, text]) =>
    '<button type="button" data-vc="seg" data-k="' + key + '" data-v="' + v + '" aria-pressed="' + (S[key] === v) + '">' + text + '</button>').join('') + '</div>';
  function categoriesHtml() {
    const used = id => S.batches.filter(b => b.category_id === id);
    const shown = S.cats.filter(c => c.is_active === (S.catFilter === 'active'));
    return '<section class="so-panel"><div class="vc-panel-head"><div class="vc-head-left"><h2>Kategori</h2>' + statusSeg('catFilter', 'Status kategori') + '</div><button class="secondary" type="button" data-vc="cat-edit">+ Tambah</button></div>' +
      (S.cats.length ? (shown.length ? '' : '<p class="vc-hint">Tidak ada kategori ' + ACTIVE_FILTER[S.catFilter].toLowerCase() + '.</p>') : '<p class="vc-hint">Belum ada kategori. Awalan kode (mis. VCH) dipakai di kode pendek voucher.</p>') +
      shown.map(c => {
        const batches = used(c.id), count = batches.reduce((s, b) => s + b.quantity, 0);
        return '<div class="vc-item"><div><h3>' + h(c.name) + '</h3><p>' + (batches.length ? count + ' voucher · dipakai di ' + batches.length + ' batch' : 'Belum ada voucher · awalan masih bisa diubah') + '</p></div>' +
          '<button class="secondary" type="button" data-vc="cat-edit" data-id="' + c.id + '">Ubah</button><div class="vc-tags"><span class="vc-prefix">' + (batches.length ? ICON.lock : '') + h(c.prefix) + '</span>' +
          '<span class="vc-chip' + (c.is_active ? ' is-active' : '') + '">' + (c.is_active ? 'Aktif' : 'Nonaktif') + '</span>' + (c.is_default_manual ? '<span class="vc-chip">Default input manual</span>' : '') + '</div></div>';
      }).join('') + '</section>';
  }
  function editCategory(id) {
    const c = S.cats.find(x => x.id === id) || { name: '', prefix: '', is_active: true, is_default_manual: !S.cats.length };
    const locked = Boolean(id && S.batches.some(b => b.category_id === id));
    openSheet('<div class="sheet-head"><h2>' + (id ? 'Ubah kategori' : 'Kategori baru') + '</h2>' + closeBtn + '</div>' +
      '<div class="field flt"><label class="flt-label" for="vcCatName">Nama kategori *</label><input id="vcCatName" placeholder=" " maxlength="60" value="' + h(c.name) + '"></div>' +
      '<div class="field flt"><label class="flt-label" for="vcPrefix">Awalan kode (2–6 huruf)</label><input id="vcPrefix" class="vc-mono" placeholder=" " maxlength="6" autocapitalize="characters" value="' + h(c.prefix) + '"' + (locked ? ' disabled' : '') + '></div>' +
      '<p class="vc-hint">' + (locked ? 'Awalan terkunci karena sudah ada voucher dengan awalan ini.' : 'Huruf A–Z saja. Terkunci setelah batch pertama dibuat.') + '</p>' +
      '<label class="vc-check"><input type="checkbox" id="vcCatActive"' + (c.is_active ? ' checked' : '') + '><span><b>Aktif</b><small>Kategori nonaktif tidak bisa dipakai untuk batch baru. Voucher yang sudah ada tetap jalan.</small></span></label>' +
      '<label class="vc-check"><input type="checkbox" id="vcCatDefault"' + (c.is_default_manual ? ' checked' : '') + '><span><b>Default untuk input manual</b><small>Hanya satu kategori. Awalannya terpilih otomatis saat staf mengetik kode.</small></span></label>' +
      '<div class="sheet-actions"><button type="button" class="secondary" data-vc="sheet-close">Batal</button><button type="button" class="primary" data-vc="cat-save" data-id="' + (id || '') + '">Simpan</button></div>');
  }
  async function saveCategory(id) {
    const name = $('vcCatName').value.trim(), prefix = $('vcPrefix').value.trim().toUpperCase();
    if (!name) { toast('Nama kategori wajib diisi.', 'error'); return; }
    if (!/^[A-Z]{2,6}$/.test(prefix)) { toast('Awalan harus 2–6 huruf A–Z.', 'error'); return; }
    try {
      await svc().saveCategory({ id: id || null, name, prefix, is_active: $('vcCatActive').checked, is_default_manual: $('vcCatDefault').checked });
      closeSheet();
      S.cats = await svc().categories();
      render();
      toast('Kategori tersimpan');
    } catch (error) { fail(error, error?.code === '23505' ? 'Awalan ' + prefix + ' sudah dipakai kategori lain.' : 'Kategori gagal disimpan.'); }
  }

  // ---------------------------------------------------------------- templates + editor
  const toggle = (label, hint, attrs, on) => '<label class="vc-switch"><span><b>' + label + '</b><small>' + hint + '</small></span><input type="checkbox" role="switch" ' + attrs + (on ? ' checked' : '') + '></label>';
  function templatesHtml() {
    const f = S.tplFilter, shown = S.templates.filter(t => t.is_active === (f === 'active'));
    return '<section class="so-panel"><div class="vc-panel-head"><div class="vc-head-left"><h2>Pustaka template</h2>' + statusSeg('tplFilter', 'Status template') + '</div><button class="secondary" type="button" data-vc="tpl-open">+ Template baru</button></div>' +
      (shown.length ? '' : '<p class="vc-hint">' + (S.templates.length ? 'Tidak ada template ' + ACTIVE_FILTER[f].toLowerCase() + '.' : 'Belum ada template.') + '</p>') +
      '<div class="vc-templates is-library">' + shown.map(t => '<button class="vc-template" type="button" data-vc="tpl-open" data-id="' + t.id + '">' + (t.latest ? '<img data-path="' + h(t.latest.image_path) + '" alt="">' : '') +
        '<span>' + h(t.name) + '<small>Versi ' + (t.latest?.version_no || 0) + (t.used ? ' · dipakai batch' : ' · belum dipakai') + '</small></span></button>').join('') + '</div>' +
      '<p class="vc-hint">Template yang sudah dipakai batch tidak bisa dihapus, hanya dinonaktifkan. Setiap simpan membuat versi baru, jadi batch lama tetap tercetak sama.</p></section>';
  }
  async function openEditor(id) {
    const t = S.templates.find(x => x.id === id), v = t?.latest;
    S.editor = v ? { template_id: t.id, name: t.name, is_active: t.is_active, version_no: v.version_no, image_path: v.image_path, w_px: v.image_width_px, h_px: v.image_height_px, w_cm: Number(v.print_width_cm), h_cm: Number(v.print_height_cm), qr_x_pct: Number(v.qr_x_pct), qr_y_pct: Number(v.qr_y_pct), qr_size_cm: Number(v.qr_size_cm), show_short_code: v.show_short_code, used: Boolean(t.used), url: '' }
      : { template_id: null, name: '', is_active: true, version_no: 0, image_path: '', w_px: 0, h_px: 0, w_cm: 15, h_cm: 10, qr_x_pct: 70, qr_y_pct: 30, qr_size_cm: 2.5, show_short_code: true, url: '' };
    try {
      if (S.editor.image_path) S.editor.url = await svc().templateImageUrl(S.editor.image_path);
      S.editor.sample = await sampleQr();
    } catch (error) { fail(error, 'Template gagal dimuat.'); }
    render();
  }
  async function sampleQr() {
    if (!window.qrcode) await new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = 'assets/vendor/qrcode-generator-2.0.4.js'; s.onload = resolve; s.onerror = reject; document.head.appendChild(s); });
    const q = window.qrcode(0, 'M');
    q.addData('BV1CONTOHBUKANVOUCHERASLI0000');
    q.make();
    return q.createDataURL(4, 0);
  }
  const dpi = e => e.w_px && e.w_cm ? Math.round(e.w_px / (e.w_cm / 2.54)) : 0;
  function renderEditor() {
    const e = S.editor, boxW = e.qr_size_cm / e.w_cm * 100;
    const stage = e.url ? '<div class="vc-stage" id="vcStage"><img src="' + h(e.url) + '" alt="Pratinjau desain voucher"><div class="vc-qr-box" id="vcQrBox" style="left:' + e.qr_x_pct + '%;top:' + e.qr_y_pct + '%;width:' + boxW.toFixed(2) + '%"><img src="' + h(e.sample || '') + '" alt="QR contoh">' +
      '<svg class="vc-qr-code" id="vcQrCode" viewBox="0 0 100 16" aria-hidden="true"' + (e.show_short_code ? '' : ' style="display:none"') + '><rect width="100" height="16" rx="2" fill="#fff"/><text x="50" y="12" text-anchor="middle" textLength="94" lengthAdjust="spacingAndGlyphs">VCH-XXXXXXXX</text></svg>' +
      '<span class="vc-qr-handle" aria-hidden="true"></span></div></div><p class="vc-hint">Geser kotak QR untuk memindahkan, tarik bulatan di pojoknya untuk mengubah ukuran. QR di sini hanya contoh, bukan voucher asli.</p>'
      : '<p class="vc-hint">Pilih gambar desain dulu di panel Pengaturan.</p>';
    const num = (id, label, key) => '<div class="field flt"><label class="flt-label" for="' + id + '">' + label + '</label><input id="' + id + '" placeholder=" " inputmode="decimal" value="' + h(e[key]) + '" data-vc-input="ed" data-v="' + key + '"></div>';
    const lowDpi = e.url && dpi(e) < 300;
    page().innerHTML = '<div class="so-head"><div><h1>' + (e.template_id ? 'Template: ' + h(e.name) : 'Template baru') + '</h1><p>' + (e.version_no ? 'Versi ' + e.version_no + ' · simpan = versi ' + (e.version_no + 1) : 'Belum disimpan') + '</p></div><button class="secondary" type="button" data-vc="tpl-back">‹ Pustaka</button></div>' +
      '<div class="vc-editor"><section class="so-panel">' + stage + '</section><section class="so-panel"><h2>Pengaturan</h2>' +
      (e.template_id ? '' : '<div class="field flt"><label class="flt-label" for="vcTplName">Nama template *</label><input id="vcTplName" placeholder=" " maxlength="60" value="' + h(e.name) + '" data-vc-input="ed" data-v="name"></div>') +
      '<button class="vc-drop" type="button" data-vc="tpl-file"><b>' + (e.url ? 'Ganti gambar' : 'Pilih gambar') + '</b>PNG atau JPG, maks. 5 MB<small>' + (e.w_px ? e.w_px + ' × ' + e.h_px + ' px' : 'belum ada gambar') + '</small></button>' +
      '<input type="file" id="vcTplFile" accept="image/png,image/jpeg" hidden>' +
      (lowDpi ? '<p class="vc-notice is-warn" role="status">Resolusi cetak ' + dpi(e) + ' dpi, di bawah 300 dpi. Hasil cetak bisa kurang tajam, tapi tetap boleh disimpan.</p>' : '') +
      '<div class="vc-two">' + num('vcW', 'Lebar cetak (cm)', 'w_cm') + num('vcH', 'Tinggi cetak (cm)', 'h_cm') + '</div>' +
      '<div class="vc-two">' + num('vcX', 'Jarak dari kiri (%)', 'qr_x_pct') + num('vcY', 'Jarak dari atas (%)', 'qr_y_pct') + '</div>' + num('vcS', 'Ukuran QR (2–5 cm)', 'qr_size_cm') +
      toggle('Tampilkan kode pendek di bawah QR', 'Ukuran dan huruf diatur sistem.', 'data-vc-input="ed-code"', e.show_short_code) +
      (e.template_id ? toggle('Aktif', 'Template nonaktif tidak muncul saat membuat batch baru. Voucher yang sudah beredar tetap berlaku.', 'data-vc-input="tpl-active" data-id="' + e.template_id + '"', e.is_active) : '') +
      (e.template_id ? (e.used ? '<p class="vc-hint">Template ini sudah dipakai batch, jadi hanya bisa dinonaktifkan.</p>' : '<button class="vc-template-delete" type="button" data-vc="tpl-delete">Hapus template</button>') : '') +
      '<div class="sheet-actions"><button class="secondary" type="button" data-vc="tpl-back">Batal</button><button class="primary" type="button" data-vc="tpl-save">Simpan versi ' + (e.version_no + 1) + '</button></div></section></div>';
    bindDrag();
  }
  function placeBox() {
    const e = S.editor, box = $('vcQrBox');
    if (!box) return;
    box.style.left = e.qr_x_pct + '%';
    box.style.top = e.qr_y_pct + '%';
    box.style.width = (e.qr_size_cm / e.w_cm * 100).toFixed(2) + '%';
  }
  const stripK = () => S.editor.show_short_code ? 1.16 : 1; // the code strip under the QR is 16% of its size
  function bindDrag() {
    const stage = $('vcStage'), box = $('vcQrBox');
    if (!stage || !box) return;
    let start = null;
    box.addEventListener('pointerdown', ev => {
      const r = stage.getBoundingClientRect(), b = box.getBoundingClientRect();
      start = { dx: ev.clientX - b.left, dy: ev.clientY - b.top, r, bw: b.width, bh: b.width * stripK() };
      box.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    box.addEventListener('pointermove', ev => {
      if (!start) return;
      const { r, dx, dy, bw, bh } = start, e = S.editor;
      const round = n => Math.round(n * 10) / 10;
      e.qr_x_pct = round(Math.min(Math.max((ev.clientX - dx - r.left) / r.width * 100, 0), (r.width - bw) / r.width * 100));
      e.qr_y_pct = round(Math.min(Math.max((ev.clientY - dy - r.top) / r.height * 100, 0), (r.height - bh) / r.height * 100));
      placeBox();
      $('vcX').value = e.qr_x_pct;
      $('vcY').value = e.qr_y_pct;
    });
    const end = () => { start = null; };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);

    // The corner handle resizes the square QR (2–5 cm) and keeps it inside the design.
    const handle = box.querySelector('.vc-qr-handle');
    let grab = null;
    handle.addEventListener('pointerdown', ev => {
      ev.stopPropagation();
      ev.preventDefault();
      const b = box.getBoundingClientRect();
      grab = { r: stage.getBoundingClientRect(), left: b.left, top: b.top };
      handle.setPointerCapture(ev.pointerId);
    });
    handle.addEventListener('pointermove', ev => {
      if (!grab) return;
      const { r, left, top } = grab, e = S.editor;
      const px = Math.min(Math.max(ev.clientX - left, ev.clientY - top), r.right - left, (r.bottom - top) / stripK());
      e.qr_size_cm = Math.round(Math.min(Math.max(px / r.width * e.w_cm, 2), 5) * 10) / 10;
      placeBox();
      $('vcS').value = e.qr_size_cm;
    });
    const release = () => { grab = null; };
    handle.addEventListener('pointerup', release);
    handle.addEventListener('pointercancel', release);
  }
  async function pickTemplateFile(file) {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) { toast('Gambar harus PNG atau JPG.', 'error'); return; }
    if (file.size > 5 * 1024 * 1024) { toast('Gambar maksimal 5 MB.', 'error'); return; }
    const url = URL.createObjectURL(file), img = new Image();
    img.src = url;
    try { await img.decode(); } catch { toast('Gambar tidak bisa dibaca.', 'error'); return; }
    Object.assign(S.editor, { file, url, image_path: '', w_px: img.naturalWidth, h_px: img.naturalHeight, h_cm: Math.round(S.editor.w_cm * img.naturalHeight / img.naturalWidth * 10) / 10 });
    renderEditor();
  }
  function confirmDeleteTemplate() {
    openSheet('<div class="sheet-head"><h2>Hapus template?</h2>' + closeBtn + '</div><p class="vc-lead">' + h(S.editor.name) + ' dihapus permanen. Gambarnya tetap tersimpan di penyimpanan, tapi tidak bisa dipakai lagi.</p>' +
      '<div class="sheet-actions"><button type="button" class="secondary" data-vc="sheet-close">Batal</button><button type="button" class="primary vc-danger" data-vc="tpl-delete-ok">Hapus</button></div>');
  }
  async function deleteTemplate() {
    try {
      await svc().deleteTemplate(S.editor.template_id);
      closeSheet();
      S.editor = null;
      S.templates = await svc().templates();
      render();
      toast('Template dihapus');
    } catch (error) { fail(error, 'Template gagal dihapus.'); }
  }
  async function saveTemplate() {
    const e = S.editor;
    const n = k => Number(e[k]);
    if (!e.name.trim()) { toast('Nama template wajib diisi.', 'error'); return; }
    if (!e.url) { toast('Pilih gambar desain dulu.', 'error'); return; }
    if (!(n('w_cm') >= 3 && n('w_cm') <= 30 && n('h_cm') >= 3 && n('h_cm') <= 30)) { toast('Ukuran cetak harus 3–30 cm.', 'error'); return; }
    if (!(n('qr_size_cm') >= 2 && n('qr_size_cm') <= 5)) { toast('Ukuran QR harus 2–5 cm.', 'error'); return; }
    if (!(n('qr_x_pct') >= 0 && n('qr_x_pct') <= 100 && n('qr_y_pct') >= 0 && n('qr_y_pct') <= 100)) { toast('Posisi QR harus 0–100%.', 'error'); return; }
    // The QR plus its code strip (as drawn by voucher-print.js) must fit the card; 0.1 allows the drag's rounding.
    const qrH = n('qr_size_cm') * stripK();
    if (n('qr_x_pct') + n('qr_size_cm') / n('w_cm') * 100 > 100.1 || n('qr_y_pct') + qrH / n('h_cm') * 100 > 100.1) { toast('QR keluar dari pinggir desain. Geser atau kecilkan QR dulu.', 'error'); return; }
    if (S.busy) return;
    S.busy = true;
    try {
      if (e.file) { e.image_path = await svc().uploadTemplateImage(e.file); e.file = null; } // kept on retry, so one upload per image
      const res = await svc().saveTemplate({ template_id: e.template_id, name: e.name.trim(), image_path: e.image_path, w_px: e.w_px, h_px: e.h_px, w_cm: n('w_cm'), h_cm: n('h_cm'), qr_x_pct: n('qr_x_pct'), qr_y_pct: n('qr_y_pct'), qr_size_cm: n('qr_size_cm'), show_short_code: e.show_short_code });
      S.editor = null;
      S.templates = await svc().templates();
      render();
      toast('Template tersimpan · versi ' + res.version.version_no);
    } catch (error) { fail(error, 'Template gagal disimpan.'); }
    finally { S.busy = false; }
  }

  // ---------------------------------------------------------------- scan popup (staff) and the form field
  const STATES = {
    OK: ['ok', '✓', 'Voucher bisa dipakai'],
    ALREADY_USED: ['bad', '✕', 'Sudah dipakai'],
    BOUND_ELSEWHERE: ['warn', '!', 'Terpasang di reservasi lain'],
    EXPIRED: ['bad', '✕', 'Kedaluwarsa'],
    VOIDED: ['bad', '✕', 'Dibatalkan'],
    NOT_YET_ACTIVE: ['warn', '!', 'Belum aktif'],
    OTHER_OUTLET: ['bad', '✕', 'Voucher outlet lain'],
    UNKNOWN: ['bad', '?', 'Kode tidak dikenal'],
    RATE_LIMITED: ['warn', '!', 'Terlalu banyak percobaan'],
    GUEST_INVALID: ['warn', '!', 'Data tamu belum lengkap'],
    GUEST_HAS_VOUCHER: ['warn', '!', 'Tamu sudah pakai voucher'],
    RESERVATION_INVALID: ['warn', '!', 'Reservasi tidak bisa dipasang'],
    RESERVATION_HAS_VOUCHER: ['warn', '!', 'Reservasi sudah punya voucher'],
    PENDING: ['warn', '!', 'Masih diproses'],
    ERROR: ['bad', '✕', 'Voucher belum diproses']
  };
  const resultTitle = code => STATES[code]?.[2] || code || '—';
  function resultLine(code, v) {
    switch (code) {
      case 'OK': return (v?.category || '') + ' · berlaku sampai ' + fmtUntil(v?.valid_until) + '.';
      case 'ALREADY_USED': return v?.used_at ? 'Dipakai ' + fmtAt(v.used_at) + (v.used_outlet ? ', di ' + v.used_outlet : '') + '.' : 'Voucher ini sudah pernah dipakai.';
      case 'BOUND_ELSEWHERE': return 'Sudah dipasang ke reservasi lain. Batalkan reservasi itu dulu kalau mau dipindah.';
      case 'EXPIRED': return 'Masa berlaku habis ' + fmtUntil(v?.valid_until) + '.';
      case 'VOIDED': return 'Voucher ini sudah dibatalkan oleh developer.';
      case 'NOT_YET_ACTIVE': return 'Baru bisa dipakai mulai ' + fmtDay(v?.valid_from) + '.';
      case 'OTHER_OUTLET': return 'Hanya bisa dipakai di outlet asalnya.';
      case 'UNKNOWN': return 'Cek lagi awalan dan 8 karakternya, lalu cari ulang.';
      case 'RATE_LIMITED': return 'Tunggu 1 menit, lalu coba lagi.';
      case 'GUEST_INVALID': return P.mode === 'reservation' ? 'Isi nama dan nomor WhatsApp yang valid di reservasi dulu.' : 'Isi nama dan nomor WhatsApp yang valid dulu.';
      case 'GUEST_HAS_VOUCHER': return 'Satu kunjungan hanya boleh satu voucher.';
      case 'RESERVATION_INVALID': return 'Reservasi ini sudah dibatalkan atau tamunya sudah datang.';
      case 'RESERVATION_HAS_VOUCHER': return 'Reservasi ini sudah punya voucher.';
      case 'PENDING': return 'Permintaan yang sama sedang diproses. Coba lagi sebentar.';
      default: return 'Koneksi bermasalah. Coba lagi.';
    }
  }
  const banner = (code, title, line) => { const [, icon, t] = STATES[code] || STATES.ERROR; return '<div class="vc-result-banner"><span class="vc-result-icon" aria-hidden="true">' + icon + '</span><h2>' + h(title || t) + '</h2><p>' + h(line) + '</p></div>'; };
  const tone = code => (STATES[code] || STATES.ERROR)[0];

  // P.mode: 'guest' | 'reservation'. P.attached: the voucher waiting for the form to be saved.
  const P = { mode: 'guest', attached: null, cats: null, prefix: null, gen: 0, stream: null, timer: null, closeTimer: null };

  function openPopup(html) {
    clearTimeout(P.closeTimer);
    $('vcPopup').innerHTML = html;
    $('vcPopupBackdrop').classList.add('show');
    $('vcPopup').classList.add('show');
  }
  function closePopup() {
    stopCamera();
    clearTimeout(P.closeTimer);
    $('vcPopupBackdrop')?.classList.remove('show');
    $('vcPopup')?.classList.remove('show');
  }
  function autoClose(seconds) {
    $('vcPopup').querySelector('.vc-autoclose i')?.animate([{ width: '100%' }, { width: '0%' }], { duration: seconds * 1000, fill: 'forwards' });
    P.closeTimer = setTimeout(closePopup, seconds * 1000);
  }
  const autoCloseHtml = s => '<div class="vc-autoclose" aria-hidden="true"><i></i></div><p class="vc-hint">Tertutup otomatis dalam ' + s + ' detik</p>';

  async function openScan() {
    const def = () => (P.cats || []).find(c => c.is_default_manual) || (P.cats || [])[0];
    openPopup('<div class="sheet-head"><h2>Pindai voucher</h2><button class="close" type="button" data-vc="popup-close" aria-label="Tutup">✕</button></div>' +
      '<div class="vc-camera" id="vcCamera"><p>Menyalakan kamera…</p></div><div class="vc-or">atau ketik kode</div>' +
      '<form class="vc-manual" data-vc-form="lookup">' + select('Awalan', P.prefix || def()?.prefix || '—', 'data-vc="scan-prefix" aria-label="Awalan kode"') +
      '<input id="vcCode" aria-label="8 karakter kode voucher" placeholder="7K3M9QX2" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false"><button class="primary" type="submit">Cari</button></form>' +
      '<p class="vc-hint">Boleh ketik kode lengkap. Spasi, strip, huruf besar/kecil diabaikan.</p>');
    startCamera();
    try {
      P.cats = await svc().categories(); // fresh on every open: a category added later, or another outlet, shows up without a reload
      if (!P.cats.some(c => c.prefix === P.prefix)) P.prefix = null;
      const b = $('vcPopup').querySelector('[data-vc="scan-prefix"] b');
      if (b) b.textContent = P.prefix || def()?.prefix || '—';
    } catch (error) { console.error(error); } // keeps the last list; scanning a QR needs no prefix
  }
  async function choosePrefix() {
    const options = (P.cats || []).map(c => ({ value: c.prefix, label: c.prefix + ' · ' + c.name }));
    if (!options.length) { toast('Belum ada kategori voucher aktif.', 'error'); return; }
    const picked = await pickChoice('Awalan kode', options, P.prefix);
    if (!picked) return;
    P.prefix = picked.value;
    const b = $('vcPopup').querySelector('[data-vc="scan-prefix"] b');
    if (b) b.textContent = picked.value;
  }

  let jsQrLoad = null;
  const loadJsQr = () => window.jsQR ? Promise.resolve() : jsQrLoad || (jsQrLoad = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'assets/vendor/jsqr-1.4.0.js';
    s.onload = resolve;
    s.onerror = () => { jsQrLoad = null; reject(new Error('Pembaca QR gagal dimuat.')); };
    document.head.appendChild(s);
  }));
  async function startCamera() {
    const gen = ++P.gen, box = $('vcCamera'), say = text => { const p = box?.querySelector('p'); if (p) p.textContent = text; };
    if (!navigator.mediaDevices?.getUserMedia) { say('Kamera tidak tersedia. Ketik kode di bawah.'); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
    catch { if (gen === P.gen) say('Kamera tidak diizinkan. Ketik kode di bawah.'); return; }
    if (gen !== P.gen) { stream.getTracks().forEach(t => t.stop()); return; }
    P.stream = stream;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    box.prepend(video);
    say('Arahkan QR voucher ke dalam kotak');
    try { await video.play(); } catch { /* iOS may need a tap; frames still arrive once it plays */ }
    let detector = null;
    try { if ((await window.BarcodeDetector?.getSupportedFormats?.())?.includes('qr_code')) detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch { detector = null; }
    if (!detector) { try { await loadJsQr(); } catch (error) { say(error.message + ' Ketik kode di bawah.'); return; } }
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const tick = async () => {
      if (gen !== P.gen) return;
      let text = null;
      if (video.readyState >= 2 && video.videoWidth) {
        if (detector) text = (await detector.detect(video).catch(() => []))[0]?.rawValue;
        else {
          const w = Math.min(640, video.videoWidth), hh = Math.round(video.videoHeight * w / video.videoWidth);
          canvas.width = w;
          canvas.height = hh;
          ctx.drawImage(video, 0, 0, w, hh);
          text = window.jsQR(ctx.getImageData(0, 0, w, hh).data, w, hh, { inversionAttempts: 'dontInvert' })?.data;
        }
      }
      if (gen !== P.gen) return;
      if (text) { stopCamera(); lookup(text, null); return; }
      P.timer = setTimeout(tick, 180);
    };
    tick();
  }
  function stopCamera() {
    P.gen++;
    clearTimeout(P.timer);
    P.stream?.getTracks().forEach(t => t.stop());
    P.stream = null;
  }

  // The server joins an 8-character body to the prefix, and treats a typed full code with another prefix as UNKNOWN (PRD 4.6).
  const codeArgs = (raw, prefix) => ({ code: String(raw || '').replace(/[\s-]/g, ''), prefix });
  function formProblem() {
    const name = (P.mode === 'reservation' ? $('rName') : $('guestName'))?.value.trim();
    const phone = (P.mode === 'reservation' ? $('rPhone') : $('guestPhone'))?.value;
    return !name || !PHONE_OK(phone);
  }
  async function lookup(raw, prefix) {
    const args = codeArgs(raw, prefix);
    if (!args.code) { toast('Ketik kode voucher dulu.', 'error'); return; }
    stopCamera();
    let res;
    try { res = await svc().preview(args.code, args.prefix); }
    catch (error) { console.error(error); res = { result: 'ERROR' }; }
    const code = res.result, v = res.voucher;
    if (code === 'OK') {
      P.found = { ...args, hint: v.code_hint, category: v.category };
      const facts = '<dl class="vc-facts"><dt>Kode</dt><dd class="vc-mono">' + h(v.code_hint) + '</dd><dt>Kategori</dt><dd>' + h(v.category) + '</dd><dt>Berlaku</dt><dd>' + fmtRange(v.valid_from, v.valid_until) + '</dd><dt>Outlet</dt><dd>' + h(v.outlet) + '</dd></dl>';
      const label = P.mode === 'reservation' ? 'Pasang &amp; simpan reservasi' : 'Tukar &amp; simpan tamu';
      if (formProblem()) {
        openPopup('<div class="vc-result" data-tone="warn" role="alert">' + banner('GUEST_INVALID', P.mode === 'reservation' ? 'Data reservasi belum lengkap' : null, resultLine('GUEST_INVALID')) + facts +
          '<div class="sheet-actions"><button class="secondary" type="button" data-vc="fix-form">Isi data ' + (P.mode === 'reservation' ? 'reservasi' : 'tamu') + '</button><button class="primary" type="button" disabled>' + label + '</button></div></div>');
      } else {
        openPopup('<div class="vc-result" data-tone="ok" role="alert">' + banner('OK', null, resultLine('OK', v)) + facts +
          '<div class="sheet-actions"><button class="secondary" type="button" data-vc="popup-close">Batal</button><button class="primary" type="button" data-vc="use">' + label + '</button></div></div>');
      }
      return;
    }
    openPopup('<div class="vc-result" data-tone="' + tone(code) + '" role="alert">' + banner(code, null, resultLine(code, v)) + autoCloseHtml(5) +
      '<div class="sheet-actions"><button class="secondary" type="button" data-vc="popup-close">Tutup</button><button class="primary" type="button" data-vc="scan">Pindai lagi</button></div></div>');
    autoClose(5);
  }

  // Attach the previewed voucher to the open form and submit it; the form's save calls afterSaved().
  function useFound(submit) {
    P.attached = { ...P.found, key: svc().requestId() };
    closePopup();
    drawField();
    if (submit) $('sheetContent').querySelector('form')?.requestSubmit();
  }

  function drawField() {
    const field = $('vcField');
    if (!field) return;
    const a = P.attached, res = P.mode === 'reservation';
    field.innerHTML = '<label>Voucher (opsional)</label>' + (a
      ? '<div class="vc-attached"><span class="vc-light ' + (res ? 'is-bound' : 'is-active') + '" aria-hidden="true"></span><b class="vc-mono">' + h(a.hint) + '</b><button type="button" data-vc="detach">Lepas</button><small>' +
        (res ? 'Terikat saat reservasi disimpan. Otomatis terpakai saat tamu datang, kembali aktif kalau reservasi dibatalkan.' : 'Ditukar saat tamu disimpan.') + '</small></div>'
      : '<button class="vc-field-trigger" type="button" data-vc="scan">' + ICON.qr + '<span>Pindai atau ketik kode<small>Nama dan nomor WhatsApp jadi wajib</small></span></button>');
    const phone = $(res ? 'rPhone' : 'guestPhone'), label = phone && document.querySelector('label[for="' + phone.id + '"]');
    if (label) label.textContent = (res ? 'WhatsApp' : 'Nomor WhatsApp') + (a ? ' * (wajib karena pakai voucher)' : ' (opsional)');
    if (phone) phone.required = Boolean(a);
  }

  // Called right after the guest or reservation form is opened.
  function mountField(mode) {
    P.mode = mode;
    P.attached = null;
    const form = $('sheetContent').querySelector('form'), actions = form?.querySelector('.sheet-actions');
    if (!actions || $('vcField')) return;
    const field = document.createElement('div');
    field.className = 'field';
    field.id = 'vcField';
    actions.before(field);
    drawField();
  }

  // Called by the form's save before it does anything; false stops the save.
  function checkForm(mode) {
    if (!P.attached || P.mode !== mode) return true;
    const phone = $(mode === 'reservation' ? 'rPhone' : 'guestPhone');
    if (PHONE_OK(phone?.value)) {
      document.getElementById('vcPhoneError')?.remove();
      return true;
    }
    if (!$('vcPhoneError')) phone?.closest('.field')?.insertAdjacentHTML('afterend', '<p class="field-validation-message" id="vcPhoneError" role="alert">Nomor WhatsApp wajib diisi untuk tamu yang memakai voucher.</p>');
    toast('Nomor WhatsApp wajib dan harus valid karena pakai voucher.', 'error');
    phone?.focus();
    return false;
  }

  // Called after the guest (g.id, g.name, g.ticket) or reservation (id, name, code) is saved.
  async function afterSaved(mode, saved) {
    const a = P.attached;
    if (!a || P.mode !== mode) return;
    P.attached = null;
    await redeemFor(mode, saved, a);
  }
  async function redeemFor(mode, saved, a) {
    let res;
    try {
      res = mode === 'reservation' ? await svc().bind(a.code, a.prefix, saved.id, a.key) : await svc().redeem(a.code, a.prefix, saved.id, a.key);
    } catch (error) { console.error(error); res = { result: 'ERROR' }; }
    const who = mode === 'reservation' ? 'reservasi ' + saved.name + ' (' + saved.code + ')' : saved.name + ' (' + saved.ticket + ')';
    if (res.result === 'OK') {
      openPopup('<div class="vc-result" data-tone="ok" role="alert">' + banner('OK', 'Berhasil', mode === 'reservation' ? 'Voucher dipasang ke ' + who + '. Reservasi tersimpan.' : 'Voucher ditukar untuk ' + who + '. Tamu tersimpan.') +
        autoCloseHtml(2) + '<div class="sheet-actions"><button class="secondary" type="button" data-vc="popup-close">Tutup</button></div></div>');
      autoClose(2);
      return;
    }
    const kept = mode === 'reservation' ? 'Reservasi tetap tersimpan tanpa voucher.' : 'Tamu tetap tersimpan tanpa voucher.';
    const retry = ['ERROR', 'PENDING', 'RATE_LIMITED'].includes(res.result);
    P.retry = retry ? { mode, saved, a } : null;
    openPopup('<div class="vc-result" data-tone="' + tone(res.result) + '" role="alert">' + banner(res.result, null, resultLine(res.result, res.voucher) + ' ' + kept) +
      '<div class="sheet-actions"><button class="secondary" type="button" data-vc="popup-close">Tutup</button>' + (retry ? '<button class="primary" type="button" data-vc="retry">Coba lagi</button>' : '') + '</div></div>');
  }

  // Guest detail: one extra cell when the guest used a voucher. Fails quietly; the detail is useful without it.
  async function showGuestVoucher(guestId) {
    let v;
    try { v = await svc().forGuest(guestId); } catch (error) { console.error(error); return; }
    const grid = $('sheetContent').querySelector('.detail-grid');
    // sheetGuest is app.js's top-level `let`: shared between scripts, but not on window.
    if (!v || !grid || typeof sheetGuest === 'undefined' || sheetGuest !== guestId || $('vcGuestVoucher')) return;
    const cell = document.createElement('div');
    cell.className = 'detail-cell detail-cell-full';
    cell.id = 'vcGuestVoucher';
    cell.innerHTML = '<small>Voucher</small><b><span class="vc-mono">' + h(v.code_hint) + '</span> · ' + h(v.category) + ' · ditukar ' + fmtAt(v.redeemed_at) + '</b>';
    grid.insertBefore(cell, grid.querySelector('.detail-move-table'));
  }

  // ---------------------------------------------------------------- events
  document.addEventListener('click', async ev => {
    const t = ev.target.closest('[data-vc]');
    if (!t || t.disabled) return;
    const act = t.dataset.vc, id = t.dataset.id;
    switch (act) {
      case 'tab': if (S.tab === t.dataset.v) break; S.anim = TABS.findIndex(x => x[0] === t.dataset.v) > TABS.findIndex(x => x[0] === S.tab) ? 'next' : 'prev'; S.tab = t.dataset.v; S.selected = null; if (S.tab === 'list') { try { await loadList(); } catch (error) { fail(error); } } render(); break;
      case 'open': openDetail(id); break;
      case 'more': try { await loadList(true); render(); } catch (error) { fail(error); } break;
      case 'filter': {
        const key = t.dataset.v;
        const options = key === 'status' ? [{ value: '', label: 'Semua' }, ...Object.entries(STATUS).map(([value, label]) => ({ value, label }))]
          : key === 'category_id' ? [{ value: '', label: 'Semua' }, ...S.cats.map(c => ({ value: c.id, label: catLabel(c) }))]
            : batchOptions(false);
        let picked = await pickChoice(t.querySelector('small').textContent, options, S.filters[key] || '');
        if (picked?.value === 'done') picked = await pickChoice('Batch selesai', batchOptions(true), S.filters[key] || '');
        if (!picked) return;
        S.filters[key] = picked.value || null;
        try { await loadList(); render(); } catch (error) { fail(error); }
        break;
      }
      case 'print-list': output('print', S.filters); break;
      case 'zip-list': output('zip', S.filters, 'voucher-' + todayKey()); break;
      case 'print-batch': output('print', { batch_id: id }); break;
      case 'zip-batch': output('zip', { batch_id: id }, 'voucher-batch-' + todayKey()); break;
      case 'a4-list': output('a4', S.filters, 'voucher-a4-' + todayKey()); break;
      case 'a4-batch': output('a4', { batch_id: id }, 'voucher-batch-a4-' + todayKey()); break;
      case 'png': case 'share':
        try {
          const v = await revealOne(id, act === 'png' ? 'download' : 'share', act === 'png' ? 'png' : 'share');
          if (act === 'png' || !(await out().share(v))) await out().downloadPng(v);
        } catch (error) { if (error?.name !== 'AbortError') fail(error, 'Voucher gagal disiapkan.'); }
        break;
      case 'void': case 'undo': {
        const v = S.selected, undo = act === 'undo';
        const reason = await askReason(undo ? 'Batalkan pemakaian?' : 'Batalkan voucher?', v.short_code + ' · ' + (v.view?.category || ''),
          '<dl class="vc-facts"><dt>Hasil</dt><dd>' + (undo ? 'Voucher aktif lagi dan bisa dipakai ulang. Data tamu tidak berubah.' : 'Voucher tidak bisa dipakai lagi.' + (v.status === 'bound' ? ' Reservasinya tetap jalan, tanpa voucher.' : '')) + '</dd></dl>',
          undo ? 'Batalkan pemakaian' : 'Batalkan voucher');
        if (!reason) return;
        try {
          const res = await (undo ? svc().undoRedeem(id, reason, svc().requestId()) : svc().voidOne(id, reason, svc().requestId()));
          await refreshAfterChange(id, res.result === 'OK' ? (undo ? 'Pemakaian dibatalkan' : 'Voucher dibatalkan') : 'Tidak ada yang berubah');
        } catch (error) { fail(error); }
        break;
      }
      case 'validity': {
        const v = S.selected;
        const from = await pickDate('Mulai berlaku', keyOf(new Date(v.valid_from)));
        if (!from) return;
        const until = await pickDate('Berakhir', lastKey(v.valid_until));
        if (!until) return;
        if (until < from) { toast('Tanggal berakhir harus sama atau setelah tanggal mulai.', 'error'); return; }
        const reason = await askReason('Ubah masa berlaku?', v.short_code, '<dl class="vc-facts"><dt>Sekarang</dt><dd>' + fmtRange(v.valid_from, v.valid_until) + '</dd><dt>Baru</dt><dd>' + fmtKey(from) + ' – ' + fmtKey(until) + '</dd></dl>', 'Simpan');
        if (!reason) return;
        try {
          const res = await svc().setValidity(id, startIso(from), endIso(until), reason, svc().requestId());
          await refreshAfterChange(id, res.result === 'OK' ? 'Masa berlaku diubah' : 'Tidak ada yang berubah');
        } catch (error) { fail(error); }
        break;
      }
      case 'batch-cat': {
        const picked = await pickChoice('Kategori', S.cats.filter(c => c.is_active).map(c => ({ value: c.id, label: catLabel(c) })), S.batchForm.category_id);
        if (picked) { S.batchForm.category_id = picked.value; render(); }
        break;
      }
      case 'batch-date': {
        const key = t.dataset.v, picked = await pickDate(key === 'from' ? 'Mulai berlaku' : 'Berakhir', S.batchForm[key] || S.batchForm.from);
        if (picked) { S.batchForm[key] = picked; render(); }
        break;
      }
      case 'batch-tpl': S.batchForm.template_version_id = id; render(); break;
      case 'batch-create': createBatch(); break;
      case 'void-batch': voidBatch(id); break;
      case 'cat-edit': editCategory(id); break;
      case 'cat-save': saveCategory(id); break;
      case 'tpl-open': openEditor(id); break;
      case 'tpl-back': S.editor = null; render(); break;
      case 'seg': {
        const k = t.dataset.k, v = t.dataset.v, seg = t.closest('.vc-seg');
        if (S[k] === v) break;
        S[k] = v;
        seg.dataset.on = v; // the pill slides on the live element
        seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === t));
        // Swap only what sits under the panel head, so the title, pill and other images never redraw.
        const panel = seg.closest('.so-panel'), next = document.createElement('div');
        next.innerHTML = (k === 'tplFilter' ? templatesHtml : categoriesHtml)();
        [...panel.children].slice(1).forEach(el => el.remove());
        [...next.firstElementChild.children].slice(1).forEach(el => { el.classList.add('vc-slide-' + (v === 'inactive' ? 'next' : 'prev')); panel.append(el); });
        hydrateImages(panel);
        break;
      }
      case 'tpl-file': $('vcTplFile')?.click(); break;
      case 'tpl-save': saveTemplate(); break;
      case 'tpl-delete': confirmDeleteTemplate(); break;
      case 'tpl-delete-ok': deleteTemplate(); break;
      case 'sheet-close': closeReasonSheet(); break;
      case 'scan': openScan(); break;
      case 'scan-prefix': choosePrefix(); break;
      case 'popup-close': closePopup(); break;
      case 'use': useFound(true); break;
      case 'fix-form': useFound(false); break;
      case 'detach': P.attached = null; $('vcPhoneError')?.remove(); drawField(); break;
      case 'retry': if (P.retry) { const r = P.retry; P.retry = null; redeemFor(r.mode, r.saved, r.a); } break;
    }
  });
  document.addEventListener('submit', ev => {
    if (ev.target.dataset?.vcForm !== 'lookup') return;
    ev.preventDefault();
    lookup($('vcCode').value, P.prefix || (P.cats || []).find(c => c.is_default_manual)?.prefix || (P.cats || [])[0]?.prefix || null);
  });
  document.addEventListener('input', ev => {
    const t = ev.target;
    if (t.dataset?.vcInput === 'qty' && S.batchForm) {
      S.batchForm.quantity = t.value.trim();
      const b = $('vcBatchCreate');
      if (b) b.textContent = 'Buat ' + (S.batchForm.quantity || 0) + ' voucher';
    } else if (t.dataset?.vcInput === 'ed' && S.editor) {
      S.editor[t.dataset.v] = t.dataset.v === 'name' ? t.value : t.value.replace(',', '.');
      if (t.dataset.v !== 'name' && Number(S.editor.w_cm) > 0) placeBox();
    }
  });
  document.addEventListener('change', async ev => {
    const t = ev.target;
    if (t.id === 'vcTplFile') pickTemplateFile(t.files?.[0]);
    else if (t.dataset?.vcInput === 'ed-code' && S.editor) { S.editor.show_short_code = t.checked; const c = $('vcQrCode'); if (c) c.style.display = t.checked ? '' : 'none'; } // no re-render, so the switch animates
    else if (t.dataset?.vcInput === 'tpl-active') {
      t.disabled = true;
      try {
        await svc().setTemplateActive(t.dataset.id, t.checked);
        if (S.editor?.template_id === t.dataset.id) S.editor.is_active = t.checked;
        S.templates = await svc().templates();
        toast(t.checked ? 'Template aktif' : 'Template nonaktif');
      } catch (error) { t.checked = !t.checked; fail(error); }
      finally { t.disabled = false; }
    }
  });
  document.addEventListener('click', ev => { if (ev.target.id === 'vcPopupBackdrop') closePopup(); });
  // Another outlet: drop choices that point at the old outlet's batches, categories and templates.
  window.addEventListener('app:workspace-context-changed', () => Object.assign(S, { filters: {}, batchForm: null, selected: null, editor: null }));

  window.VoucherUI = { show, mountField, checkForm, afterSaved, closeReasonSheet, showGuestVoucher };
})();
