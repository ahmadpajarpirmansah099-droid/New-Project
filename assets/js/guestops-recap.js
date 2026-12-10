/* =========================================================
    7. REKAP BULANAN: TAMU PER CARA MASUK, RESERVASI PER STATUS
    ========================================================= */
let recapMonth = todayKey().slice(0, 7);
let recapDirectSeatIds = null; // Set of guest ids saved as "Langsung duduk"; null = loading, false = failed
let recapLoadToken = 0;
const recapOutcomeInFlight = new Set();

// Pending/confirmed reservations whose day has passed need a "datang / tidak datang" answer.
const reservationNeedsOutcome = (reservation, today = todayKey()) =>
  ['pending', 'confirmed'].includes(reservation.status) && reservation.date < today;

// Each group holds the records behind a recap card, so a card can open its own list.
function recapCounts(guests, reservations, month, directSeatIds, today = todayKey()) {
  const guest = { wl: [], direct: [], reservation: [], cancelled: [] };
  guests.filter(g => String(g.day).startsWith(month)).forEach(g => {
    if (g.reservationId) guest.reservation.push(g);
    else if (directSeatIds.has(g.id) || (g.audit || []).some(entry => entry.label === 'Langsung Duduk')) guest.direct.push(g);
    else guest.wl.push(g);
    if (g.status === 'cancelled') guest.cancelled.push(g);
  });
  Object.values(guest).forEach(list => list.sort((a, b) => (b.created || 0) - (a.created || 0)));
  const reservation = { waiting: [], came: [], noShow: [], cancelled: [], ask: [] };
  reservations.filter(r => String(r.date).startsWith(month)).forEach(r => {
    if (['seated', 'arrived'].includes(r.status)) reservation.came.push(r);
    else if (r.status === 'no_show') reservation.noShow.push(r);
    else if (r.status === 'cancelled') reservation.cancelled.push(r);
    else {
      reservation.waiting.push(r);
      if (reservationNeedsOutcome(r, today)) reservation.ask.push(r);
    }
  });
  Object.values(reservation).forEach(list => list.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)));
  return { guest, reservation };
}

let recapChartMode = 'guests'; // guests | pack | wait

// Waiting-list guests as chart data: per sign-up hour 06–23 (WIB), and the wait of those who got seated in 10-minute steps.
function recapWaitChart(wlGuests) {
  const jakartaHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', hourCycle: 'h23' });
  const hours = Array.from({ length: 18 }, (_, i) => ({ hour: i + 6, guests: 0, pack: 0 }));
  const waits = Array.from({ length: 13 }, (_, i) => ({ from: i * 10, guests: 0 })); // last step is 120+ minutes
  let pack = 0, waitTotal = 0, seated = 0;
  wlGuests.forEach(g => {
    pack += Number(g.pack || 0);
    const slot = hours[Number(jakartaHour.format(new Date(g.created))) - 6];
    if (slot) { slot.guests++; slot.pack += Number(g.pack || 0); }
    // resolved is the seating time for guests who got seated; cancelled and auto-closed guests stay out.
    if (['seated', 'done'].includes(g.status) && g.resolved > g.created) {
      const minutes = (g.resolved - g.created) / 60000;
      waits[Math.min(12, Math.floor(minutes / 10))].guests++;
      waitTotal += minutes;
      seated++;
    }
  });
  return { hours, waits, pack, seated, avgMinutes: seated ? waitTotal / seated : null };
}

function setRecapChartMode(mode) {
  if (!['guests', 'pack', 'wait'].includes(mode) || mode === recapChartMode) return;
  recapChartMode = mode;
  renderRecap();
}

function renderRecapChart(wlGuests) {
  const chart = $('recapChart');
  if (!chart) return;
  document.querySelectorAll('#recapChartToggle button').forEach(button => {
    const active = button.dataset.appValue === recapChartMode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  if (!wlGuests) {
    $('recapChartStats').innerHTML = '';
    $('recapChartAxis').textContent = '';
    chart.innerHTML = '<div class="reservation-empty">' + (recapDirectSeatIds === false ? 'Grafik belum bisa dimuat.' : 'Menghitung grafik...') + '</div>';
    return;
  }
  const data = recapWaitChart(wlGuests);
  const stat = (label, value) => '<div><small>' + label + '</small><b>' + esc(value) + '</b></div>';
  $('recapChartStats').innerHTML = stat('Tamu', wlGuests.length) + stat('Pack', data.pack) +
    stat('Rata-rata tunggu', data.avgMinutes == null ? '—' : fmtElapsed(data.avgMinutes * 60000));
  const hh = hour => String(hour).padStart(2, '0');
  const items = recapChartMode === 'wait'
    ? data.waits.map(w => ({ value: w.guests, label: (w.from === 120 ? '120+' : String(w.from)) + '<span class="recap-unit"> menit</span>',
        title: (w.from === 120 ? '120 menit lebih' : w.from + '–' + (w.from + 10) + ' menit') + ' · ' + w.guests + ' tamu' }))
    : data.hours.map(h => {
        const value = recapChartMode === 'pack' ? h.pack : h.guests;
        return { value, label: hh(h.hour), title: hh(h.hour) + ':00–' + hh(h.hour) + ':59 · ' + value + (recapChartMode === 'pack' ? ' pack' : ' tamu') };
      });
  const axisMax = Math.ceil(Math.max(1, ...items.map(item => item.value)) / 4) * 4;
  chart.style.setProperty('--recap-cols', items.length);
  chart.innerHTML = '<div class="dashboard-trend-gridlines" aria-hidden="true">' +
      [25, 50, 75, 100].map(bottom => '<span class="dashboard-trend-gridline" style="bottom:' + bottom + '%"></span>').join('') + '</div>' +
    items.map(item => {
      const height = item.value ? Math.max(2, Math.round((item.value / axisMax) * 100)) : 0;
      return '<div class="dashboard-trend-column" tabindex="0" role="img" aria-label="' + esc(item.title) + '" title="' + esc(item.title) + '">' +
        '<b class="dashboard-trend-value">' + item.value + '</b>' +
        '<div class="dashboard-trend-track"><i class="dashboard-trend-bar" style="height:' + height + '%"></i></div>' +
        '<small class="dashboard-trend-day">' + item.label + '</small></div>';
    }).join('');
  $('recapChartAxis').textContent = recapChartMode === 'wait'
    ? 'Lama menunggu sampai duduk, per 10 menit (' + data.seated + ' tamu duduk)'
    : 'Jam daftar menunggu, 06:00–23:59 WIB';
}

let recapOpenListKey = '';
const recapListTitles = {
  'guest:wl': 'Tercatat menunggu', 'guest:direct': 'Langsung duduk', 'guest:reservation': 'Tamu dari reservasi', 'guest:cancelled': 'Tamu batal',
  'reservation:waiting': 'Reservasi menunggu', 'reservation:came': 'Reservasi selesai (datang)', 'reservation:noShow': 'Reservasi tidak datang', 'reservation:cancelled': 'Reservasi batal'
};

function openRecapList(key) {
  key = typeof key === 'string' ? key : this?.dataset.appValue;
  if (!recapListTitles[key] || (key.startsWith('guest:') && !(recapDirectSeatIds instanceof Set))) return;
  recapOpenListKey = key;
  recapListDay = '';
  go('recap-list');
}

let recapListDay = ''; // '' = every date of the month

// The open card's records grouped per date, in the order the group is already sorted.
function recapListByDay() {
  const [kind, group] = recapOpenListKey.split(':');
  const lists = recapCounts(state.guests || [], state.reservations || [], recapMonth, recapDirectSeatIds instanceof Set ? recapDirectSeatIds : new Set());
  const byDay = new Map();
  lists[kind][group].forEach(item => {
    const day = kind === 'guest' ? item.day : item.date;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(item);
  });
  return { kind, byDay };
}

function renderRecapList() {
  if (!$('recapListBody') || !recapListTitles[recapOpenListKey]) return;
  const { kind, byDay } = recapListByDay();
  if (recapListDay && !byDay.has(recapListDay)) recapListDay = '';
  const days = recapListDay ? [[recapListDay, byDay.get(recapListDay)]] : Array.from(byDay);
  const total = days.reduce((sum, [, dayItems]) => sum + dayItems.length, 0);
  const unit = kind === 'guest' ? ' tamu' : ' reservasi';
  $('recapListTitle').textContent = recapListTitles[recapOpenListKey];
  $('recapListSub').textContent = reservationDateText(recapMonth + '-01', { month: 'long', year: 'numeric' }) + ' · ' + total + unit;
  $('recapDayLabel').textContent = recapListDay ? reservationDateText(recapListDay, { weekday: 'short', day: 'numeric', month: 'short' }) : 'Semua tanggal';
  $('recapListBody').innerHTML = total
    ? days.map(([day, dayItems]) =>
        '<div class="section-head"><h2>' + esc(reservationDateText(day)) + '</h2><span class="recap-day-count">' + dayItems.length + unit + '</span></div>' +
        '<div class="' + (kind === 'guest' ? 'queue-list' : 'reservation-list') + ' recap-day-list">' +
          (kind === 'guest' ? dayItems.map((g, i) => guestCard(g, i, true)) : dayItems.map(recapReservationCard)).join('') +
        '</div>').join('')
    : '<div class="reservation-empty"><strong>Belum ada data</strong>Tidak ada data di bulan ini.</div>';
}

// One month calendar; only dates that have records can be picked.
function openRecapDayPicker() {
  const trigger = this instanceof HTMLElement ? this : $('recapDayTrigger');
  const { byDay } = recapListByDay();
  const [year, month] = recapMonth.split('-').map(Number);
  const dialog = document.createElement('dialog');
  dialog.className = 'dashboard-date-dialog';
  dialog.setAttribute('aria-label', 'Pilih tanggal');
  let cells = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'].map(day => '<span class="dashboard-calendar-weekday reservation-weekday">' + day + '</span>').join('');
  for (let i = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); i > 0; i--) cells += '<span class="dashboard-calendar-empty" aria-hidden="true"></span>';
  for (let day = 1; day <= new Date(Date.UTC(year, month, 0)).getUTCDate(); day++) {
    const value = reservationDateKey(year, month, day);
    const count = byDay.get(value)?.length || 0;
    cells += '<button type="button" class="dashboard-calendar-day reservation-day' + (value === recapListDay ? ' selected' : '') + (value === todayKey() ? ' today' : '') +
      '" data-recap-day="' + value + '" aria-label="' + esc(reservationDateText(value)) + ', ' + count + ' data" aria-pressed="' + (value === recapListDay) + '"' + (count ? '' : ' disabled') + '>' + day + '</button>';
  }
  dialog.innerHTML = '<header><div><small>REKAP BULANAN</small><h2>Pilih tanggal</h2></div><button type="button" class="dashboard-date-close" aria-label="Tutup">×</button></header>' +
    '<div class="dashboard-calendar-panel"><div class="dashboard-calendar-nav"><strong>' + esc(reservationDateText(recapMonth + '-01', { month: 'long', year: 'numeric' })) + '</strong></div>' +
    '<div class="dashboard-calendar-grid">' + cells + '</div></div>' +
    '<p class="dashboard-calendar-limit">Tanggal yang bisa dipilih hanya yang ada datanya.</p>' +
    '<footer><button type="button" class="dashboard-range-apply" data-recap-day="">Semua tanggal</button></footer>';
  document.body.appendChild(dialog);
  dialog.addEventListener('click', event => {
    const pick = event.target.closest('[data-recap-day]');
    if (pick && !pick.disabled) {
      recapListDay = pick.dataset.recapDay;
      renderRecapList();
      dialog.close();
    } else if (event.target === dialog || event.target.closest('.dashboard-date-close')) dialog.close();
  });
  dialog.addEventListener('close', () => { dialog.remove(); trigger?.focus(); }, { once: true });
  dialog.showModal();
}

function recapReservationCard(r) {
  return '<article class="reservation-card">' +
    '<div><div class="reservation-code">' + esc(r.code) + '</div><div class="reservation-name">' + esc(r.name) + '</div>' +
      '<div class="reservation-meta"><span>' + esc(reservationDateText(r.date, { weekday: 'short', day: 'numeric', month: 'short' })) + '</span><span>·</span>' +
        '<span>' + esc(r.pack) + ' pack</span><span>·</span><span>' + esc(r.phone || 'Tanpa WhatsApp') + '</span>' +
        (r.table ? '<span>·</span><span>Meja ' + esc(r.table) + '</span>' : '') + '</div>' +
      '<span class="reservation-status ' + esc(r.status) + '">' + reservationStatusLabel(r.status) + '</span></div>' +
    '<div class="reservation-time"><small>JAM</small><strong>' + esc(r.time) + '</strong></div>' +
    '<div class="reservation-actions"><button data-app-action="openReservationDetail" data-app-id="' + esc(r.id) + '">Detail</button>' +
      (reservationNeedsOutcome(r) ? '<span class="reservation-outcome-question">Sudah datang?</span>' + reservationOutcomeButtons(r) : '') + '</div>' +
  '</article>';
}

async function loadRecap() {
  const token = ++recapLoadToken;
  const start = recapMonth + '-01';
  const [year, month] = recapMonth.split('-').map(Number);
  const end = recapMonth + '-' + String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0');
  recapDirectSeatIds = null;
  renderRecap();
  try {
    await ensureGuestHistoryRange(start, end);
    // ensureGuestHistoryRange only toasts on failure; counting a half-loaded month would show wrong totals.
    if (!window.GuestOpsService.covers(start, end)) throw new Error('Guest history for ' + recapMonth + ' did not load.');
    const ids = await window.GuestOpsService.loadDirectSeatGuestIds(start, end);
    if (token !== recapLoadToken) return;
    recapDirectSeatIds = new Set(ids);
  } catch (error) {
    if (token !== recapLoadToken) return;
    console.error('Recap load failed:', error);
    recapDirectSeatIds = false;
  }
  renderRecap();
}

function changeRecapMonth(delta) {
  const [year, month] = recapMonth.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  const next = date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0');
  if (next > todayKey().slice(0, 7)) return;
  recapMonth = next;
  loadRecap();
}

function recapTile(label, list, note, key) {
  return '<div class="metric" role="button" tabindex="0" aria-label="Lihat daftar ' + label + '" data-app-action="openRecapList" data-app-value="' + key + '" data-keydown-action="openRecapList">' +
    '<div class="metric-top"><span class="eyebrow">' + label + '</span></div><strong>' + list.length + '</strong><small>' + note + '</small></div>';
}

function renderRecap() {
  if (!$('recapGuestTiles')) return;
  $('recapMonthLabel').textContent = reservationDateText(recapMonth + '-01', { month: 'long', year: 'numeric' });
  $('recapNextMonth').disabled = recapMonth >= todayKey().slice(0, 7);
  const ready = recapDirectSeatIds instanceof Set;
  const { guest, reservation } = recapCounts(state.guests || [], state.reservations || [], recapMonth, ready ? recapDirectSeatIds : new Set());
  renderRecapChart(ready ? guest.wl : null);

  $('recapGuestTiles').innerHTML = recapDirectSeatIds === null
    ? '<div class="reservation-empty">Menghitung rekap tamu...</div>'
    : recapDirectSeatIds === false
      ? '<div class="reservation-empty"><strong>Rekap tamu belum bisa dimuat</strong>Periksa koneksi lalu <button type="button" class="text-btn" data-app-action="loadRecap">coba lagi</button>.</div>'
      : recapTile('Tercatat menunggu', guest.wl, 'Masuk lewat antrean', 'guest:wl') +
        recapTile('Langsung duduk', guest.direct, 'Tanpa antrean', 'guest:direct') +
        recapTile('Reservasi', guest.reservation, 'Didudukkan dari reservasi', 'guest:reservation') +
        recapTile('Batal', guest.cancelled, 'Tamu dibatalkan', 'guest:cancelled');

  $('recapReservationTiles').innerHTML =
    recapTile('Menunggu', reservation.waiting, reservation.ask.length ? reservation.ask.length + ' perlu dijawab' : 'Belum lewat harinya', 'reservation:waiting') +
    recapTile('Selesai (datang)', reservation.came, 'Tamu datang', 'reservation:came') +
    recapTile('Tidak datang', reservation.noShow, 'Tamu tidak hadir', 'reservation:noShow') +
    recapTile('Batal', reservation.cancelled, 'Reservasi dibatalkan', 'reservation:cancelled');

  $('recapAskWrap').hidden = !reservation.ask.length;
  $('recapAskList').innerHTML = reservation.ask.map(reservationOutcomeCard).join('');
}

// Workbook rows for one month. Header text doubles as the column key, so avoid names ending in "id" (hidden) or money words.
function recapWorkbookSheets(month, guests, reservations, directSeatIds) {
  const { guest, reservation } = recapCounts(guests, reservations, month, directSeatIds);
  const chart = recapWaitChart(guest.wl);
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const guestStatus = { waiting: 'Menunggu', called: 'Dipanggil', seated: 'Duduk', done: 'Selesai', missed: 'Lupa diselesaikan', cancelled: 'Dibatalkan' };
  const reservationStatus = { pending: 'Menunggu', confirmed: 'Menunggu', arrived: 'Datang', seated: 'Datang', no_show: 'Tidak datang', cancelled: 'Batal' };
  const row = (bagian, kategori, jumlah, keterangan = '') => ({ Bagian: bagian, Kategori: kategori, Jumlah: jumlah, Keterangan: keterangan });
  const hh = hour => String(hour).padStart(2, '0');
  const ways = [['Tercatat menunggu', guest.wl], ['Langsung duduk', guest.direct], ['Dari reservasi', guest.reservation]];

  return [
    { name: 'Ringkasan', columns: ['Bagian', 'Kategori', 'Jumlah', 'Keterangan'], rows: [
      row('Tamu', 'Tercatat menunggu', guest.wl.length, 'Masuk lewat antrean'),
      row('Tamu', 'Langsung duduk', guest.direct.length, 'Tanpa antrean'),
      row('Tamu', 'Dari reservasi', guest.reservation.length, 'Didudukkan dari reservasi'),
      row('Tamu', 'Batal', guest.cancelled.length, 'Sudah termasuk di atas'),
      row('Tamu menunggu', 'Total pack', chart.pack),
      row('Tamu menunggu', 'Akhirnya duduk', chart.seated),
      row('Tamu menunggu', 'Rata-rata tunggu (menit)', chart.avgMinutes == null ? null : Math.round(chart.avgMinutes * 10) / 10),
      row('Reservasi', 'Menunggu', reservation.waiting.length, reservation.ask.length ? reservation.ask.length + ' perlu dijawab' : ''),
      row('Reservasi', 'Selesai (datang)', reservation.came.length),
      row('Reservasi', 'Tidak datang', reservation.noShow.length),
      row('Reservasi', 'Batal', reservation.cancelled.length)
    ] },
    { name: 'Tamu per jam', columns: ['Jam', 'Tamu', 'Pack'],
      rows: chart.hours.map(h => ({ Jam: hh(h.hour) + ':00–' + hh(h.hour) + ':59', Tamu: h.guests, Pack: h.pack })) },
    { name: 'Lama tunggu', columns: ['Lama tunggu', 'Tamu'],
      rows: chart.waits.map(w => ({ 'Lama tunggu': w.from === 120 ? '120+ menit' : w.from + '–' + (w.from + 10) + ' menit', Tamu: w.guests })) },
    { name: 'Daftar tamu', columns: ['Tanggal', 'Jam daftar', 'Antrean', 'Nama', 'Pack', 'Cara masuk', 'Status', 'Meja', 'Lama tunggu (menit)'],
      rows: ways.flatMap(([way, list]) => list.map(g => ({
        Tanggal: g.day, 'Jam daftar': g.created ? clock.format(new Date(g.created)) : '', Antrean: g.ticket || '', Nama: g.name || '',
        Pack: Number(g.pack || 0), 'Cara masuk': way, Status: guestStatus[g.status] || g.status, Meja: g.tableLabel || '',
        // Same rule as the chart: only queue guests who got seated have a wait.
        'Lama tunggu (menit)': way === 'Tercatat menunggu' && ['seated', 'done'].includes(g.status) && g.resolved > g.created
          ? Math.round((g.resolved - g.created) / 60000) : null
      }))).sort((a, b) => (a.Tanggal + a['Jam daftar']).localeCompare(b.Tanggal + b['Jam daftar'])) },
    { name: 'Daftar reservasi', columns: ['Tanggal', 'Jam', 'Kode', 'Nama', 'Pack', 'Status', 'Meja'],
      rows: [...reservation.waiting, ...reservation.came, ...reservation.noShow, ...reservation.cancelled]
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
        .map(r => ({ Tanggal: r.date, Jam: r.time || '', Kode: r.code || '', Nama: r.name || '', Pack: Number(r.pack || 0),
          Status: reservationStatus[r.status] || r.status, Meja: r.table || '' })) }
  ];
}

function downloadRecapExcel() {
  if (!(recapDirectSeatIds instanceof Set)) {
    toast('Rekap masih dimuat. Coba lagi sebentar.', 'error');
    return;
  }
  try {
    const sheets = recapWorkbookSheets(recapMonth, state.guests || [], state.reservations || [], recapDirectSeatIds);
    window.MasterDataExport.downloadBlob(window.MasterDataExport.makeWorkbookBlob(sheets), 'Rekap-Bulanan-' + recapMonth + '.xlsx');
  } catch (error) {
    console.error('Recap export failed:', error);
    toast('Excel gagal dibuat. Coba lagi.', 'error');
  }
}

function reservationOutcomeCard(r) {
  return '<article class="reservation-card">' +
    '<div><div class="reservation-code">' + esc(r.code) + '</div><div class="reservation-name">' + esc(r.name) + '</div>' +
      '<div class="reservation-meta"><span>' + esc(reservationDateText(r.date, { day: 'numeric', month: 'short' })) + '</span><span>·</span><span>' + esc(r.pack) + ' pack</span></div></div>' +
    '<div class="reservation-time"><small>JAM</small><strong>' + esc(r.time) + '</strong></div>' +
    '<div class="reservation-actions"><span class="reservation-outcome-question">Sudah datang?</span>' + reservationOutcomeButtons(r) + '</div>' +
  '</article>';
}

function reservationOutcomeButtons(r) {
  return '<button class="seat-action" data-app-action="markReservationOutcome" data-app-id="' + esc(r.id) + '" data-app-value="arrived">Datang</button>' +
    '<button class="cancel-action" data-app-action="markReservationOutcome" data-app-id="' + esc(r.id) + '" data-app-value="no_show">Tidak datang</button>';
}

async function markReservationOutcome(id, status) {
  const reservation = state.reservations.find(item => item.id === id);
  if (!reservation || !['arrived', 'no_show'].includes(status) || !reservationNeedsOutcome(reservation) || recapOutcomeInFlight.has(id)) return;
  if (!confirm(reservation.code + ' · ' + reservation.name + ': tandai ' + (status === 'arrived' ? 'DATANG' : 'TIDAK DATANG') + '?')) return;

  recapOutcomeInFlight.add(id);
  const restoreButton = beginGuestActionLoading(typeof HTMLButtonElement !== 'undefined' && this instanceof HTMLButtonElement ? this : null);
  const previousStatus = reservation.status;
  reservation.status = status;
  try {
    if (await save('Status reservasi gagal disimpan.') === false) {
      reservation.status = previousStatus;
      renderAll();
      return;
    }
    renderAll();
    toast(reservation.code + ' ditandai ' + reservationStatusLabel(status) + '.', 'success');
  } catch (error) {
    reservation.status = previousStatus;
    renderAll();
    console.error(error);
    toast('Status reservasi gagal disimpan. Coba lagi.', 'error');
  } finally {
    recapOutcomeInFlight.delete(id);
    restoreButton();
  }
}
