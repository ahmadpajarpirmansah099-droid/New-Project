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

function recapCounts(guests, reservations, month, directSeatIds, today = todayKey()) {
  const guest = { wl: 0, direct: 0, reservation: 0, cancelled: 0 };
  guests.filter(g => String(g.day).startsWith(month)).forEach(g => {
    if (g.reservationId) guest.reservation++;
    else if (directSeatIds.has(g.id) || (g.audit || []).some(entry => entry.label === 'Langsung Duduk')) guest.direct++;
    else guest.wl++;
    if (g.status === 'cancelled') guest.cancelled++;
  });
  const reservation = { waiting: 0, came: 0, noShow: 0, cancelled: 0, ask: [] };
  reservations.filter(r => String(r.date).startsWith(month)).forEach(r => {
    if (['seated', 'arrived'].includes(r.status)) reservation.came++;
    else if (r.status === 'no_show') reservation.noShow++;
    else if (r.status === 'cancelled') reservation.cancelled++;
    else {
      reservation.waiting++;
      if (reservationNeedsOutcome(r, today)) reservation.ask.push(r);
    }
  });
  reservation.ask.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { guest, reservation };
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

function recapTile(label, value, note) {
  return '<div class="metric"><div class="metric-top"><span class="eyebrow">' + label + '</span></div><strong>' + value + '</strong><small>' + note + '</small></div>';
}

function renderRecap() {
  if (!$('recapGuestTiles')) return;
  $('recapMonthLabel').textContent = reservationDateText(recapMonth + '-01', { month: 'long', year: 'numeric' });
  $('recapNextMonth').disabled = recapMonth >= todayKey().slice(0, 7);
  const ready = recapDirectSeatIds instanceof Set;
  const { guest, reservation } = recapCounts(state.guests || [], state.reservations || [], recapMonth, ready ? recapDirectSeatIds : new Set());

  $('recapGuestTiles').innerHTML = recapDirectSeatIds === null
    ? '<div class="reservation-empty">Menghitung rekap tamu...</div>'
    : recapDirectSeatIds === false
      ? '<div class="reservation-empty"><strong>Rekap tamu belum bisa dimuat</strong>Periksa koneksi lalu <button type="button" class="text-btn" data-app-action="loadRecap">coba lagi</button>.</div>'
      : recapTile('WL dulu', guest.wl, 'Masuk antrean menunggu') +
        recapTile('Langsung duduk', guest.direct, 'Tanpa antrean') +
        recapTile('Reservasi', guest.reservation, 'Didudukkan dari reservasi') +
        recapTile('Batal', guest.cancelled, 'Tamu dibatalkan');

  $('recapReservationTiles').innerHTML =
    recapTile('Menunggu', reservation.waiting, reservation.ask.length ? reservation.ask.length + ' perlu dijawab' : 'Belum lewat harinya') +
    recapTile('Selesai (datang)', reservation.came, 'Tamu datang') +
    recapTile('Tidak datang', reservation.noShow, 'Tamu tidak hadir') +
    recapTile('Batal', reservation.cancelled, 'Reservasi dibatalkan');

  $('recapAskWrap').hidden = !reservation.ask.length;
  $('recapAskList').innerHTML = reservation.ask.map(reservationOutcomeCard).join('');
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
