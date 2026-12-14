'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function runtime() {
  const notification = { dataset: {}, classList: { add() {}, remove() {} } };
  const sheet = { classList: { contains: () => true } };
  const fields = { toast: notification, sheet };
  let markup = '', writes = 0, seats = 0, error;
  class Button {
    isConnected = true;
    classList = { add() {}, remove() {} };
    setAttribute() {}
    removeAttribute() {}
    closest() { return sheet; }
  }
  const context = {
    console: { error() {} },
    confirm: () => true,
    setTimeout() {},
    clearTimeout() {},
    HTMLButtonElement: Button,
    document: { addEventListener() {}, getElementById: id => fields[id] },
    GuestOpsService: {
      isReady: () => true,
      async persist() { writes++; if (error) throw error; },
      async nextTicket() { return 'WL-001'; },
      async correctGuest() { writes++; },
      async seatReservation(id) {
        seats++;
        return { guest: { id: 'seated-guest', ticket: 'WL-002' }, reservation: { status: 'seated' } };
      },
      async loadReservationAudit() { return []; }
    }
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ['app', 'guestops-history', 'guestops-queue', 'guestops-reservations', 'guestops-detail']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', file + '.js'), 'utf8'), context);
  }
  context.openSheet = html => { markup = html; };
  context.closeSheet = () => { markup = ''; };
  context.renderAll = () => {};
  context.openDetail = () => {};
  const state = vm.runInContext('state', context);
  const date = vm.runInContext('todayKey()', context);
  const reservation = { id: 'reservation', code: 'RSV-005', pack: 101, date, time: '19:00', name: 'Tamu uji', status: 'pending' };
  state.reservations.push(reservation);
  for (const [field, value] of Object.entries({ rEditId: reservation.id, rName: reservation.name, rPack: '101', rDate: date, rTime: '19:00',
    rPhone: '', rSmoking: 'Non Smoking', rNote: '', rTable: 'A1' })) fields[field] = { value, focus() {} };
  const event = () => ({ preventDefault() {}, submitter: new Button(), target: {} });
  return { context, fields, state, reservation, notification, event, Button, markup: () => markup,
    writes: () => writes, seats: () => seats, fail: value => { error = value; } };
}

test('guest status reports success and shows a specific error when persistence fails', async () => {
  const t = runtime();
  const guest = { id: 'guest', status: 'waiting', audit: [] };
  t.state.guests.push(guest);
  assert.equal(await t.context.setGuestStatus(guest.id, 'called'), true);
  assert.equal(t.notification.dataset.variant, 'success');
  assert.match(t.notification.textContent, /Status tamu berhasil diubah menjadi Dipanggil/);
  t.fail(Object.assign(new Error('Conflict'), { code: 'stale_write' }));
  assert.equal(await t.context.setGuestStatus(guest.id, 'seated', 'A1'), false);
  assert.equal(guest.status, 'called');
  assert.equal(t.notification.dataset.variant, 'error');
  assert.match(t.notification.textContent, /Status tamu gagal diubah.*diubah di perangkat lain/);
});

test('legacy over-capacity reservation can be corrected before seating', async () => {
  const t = runtime();
  t.context.seatReservation(t.reservation.id);
  assert.match(t.markup(), /Edit reservasi/);
  assert.match(t.markup(), /id="rPack"[^>]*max="100"[^>]*value="101"/);
  assert.match(t.notification.textContent, /1–100 pack/);
  await t.context.confirmSeatReservation(t.event(), t.reservation.id);
  await t.context.saveReservation(t.event());
  assert.equal(t.writes(), 0);
  assert.equal(t.seats(), 0);
  assert.equal(t.reservation.pack, 101);
  t.fields.rPack.value = '100';
  await t.context.saveReservation(t.event());
  assert.equal(t.reservation.pack, 100);
  assert.equal(t.writes(), 1);
  t.context.seatReservation(t.reservation.id);
  assert.match(t.markup(), /Konfirmasi duduk/);
  assert.equal(await t.context.confirmSeatReservation(t.event(), t.reservation.id), true);
  assert.equal(t.seats(), 1);
});

test('a save made while a seating is in flight waits until the seating is on screen', async () => {
  const t = runtime();
  t.reservation.pack = 4;
  let finishSeat;
  const saved = [];
  t.context.GuestOpsService.seatReservation = () => new Promise(resolve => { finishSeat = resolve; });
  t.context.GuestOpsService.persist = async state => { saved.push(state.reservations[0].status); };

  const seating = t.context.confirmSeatReservation(t.event(), t.reservation.id);
  const saving = t.context.save();
  await new Promise(resolve => setImmediate(resolve));
  finishSeat({ guest: { id: 'seated-guest', ticket: 'WL-002' }, reservation: { status: 'seated' } });
  assert.equal(await seating, true);
  await saving;
  // A copy taken while the reservation still showed pending would write it back over the seating.
  assert.deepEqual(saved, ['seated']);
});

test('adding and correcting a guest both accept 100 pack and reject 101', async () => {
  const t = runtime();
  t.context.openAdd();
  assert.match(t.markup(), /<input id="guestPack" type="number" inputmode="numeric" min="1" max="100"/);
  for (const [field, value] of Object.entries({ initialStatus: 'waiting', guestSmoking: 'false', guestName: 'Uji', guestPack: '101',
    guestPhone: '', editName: 'Uji', editPack: '101', editPhone: '', editReason: 'Koreksi jumlah' })) {
    t.fields[field] = { value, focus() {} };
  }
  const event = { ...t.event(), target: { tagName: 'FORM' } };
  await t.context.saveGuest(event);
  assert.equal(t.writes(), 0);
  assert.match(t.notification.textContent, /1–100/);
  t.fields.guestPack.classList = { add() {}, remove() {} };
  t.fields.guestPack.value = '37';
  t.context.changePack(1);
  assert.equal(t.fields.guestPack.value, '38');
  t.context.changePack(-1);
  assert.equal(t.fields.guestPack.value, '37');
  t.fields.guestPack.value = '100';
  t.context.changePack(1);
  assert.equal(Number(t.fields.guestPack.value), 100);
  await t.context.saveGuest(event);
  const [guest] = t.state.guests;
  assert.equal(guest.pack, 100);
  assert.equal(t.writes(), 1);
  await t.context.saveEdit(event, guest.id);
  assert.equal(t.writes(), 1);
  assert.match(t.notification.textContent, /1–100/);
  t.fields.editPack.value = '100';
  await t.context.saveEdit(event, guest.id);
  assert.equal(t.writes(), 2);
  assert.equal(guest.pack, 100);
});

test('cancel action is available in pending reservation details and refreshes them on success', async () => {
  const t = runtime();
  t.context.openReservationDetail(t.reservation.id);
  assert.match(t.markup(), /data-app-action="cancelReservation"[^>]*>Batalkan Reservasi/);
  const button = new t.Button();
  t.fail(new Error('Offline'));
  assert.equal(await t.context.cancelReservation.call(button, t.reservation.id), false);
  assert.equal(t.reservation.status, 'pending');
  assert.match(t.notification.textContent, /Pembatalan reservasi gagal/);
  t.fail(undefined);
  assert.equal(await t.context.cancelReservation.call(button, t.reservation.id), true);
  assert.match(t.markup(), /Dibatalkan/);
  assert.doesNotMatch(t.markup(), /data-app-action="cancelReservation"/);
  assert.equal(t.reservation.status, 'cancelled');
});
