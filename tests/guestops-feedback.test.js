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
  const reservation = { id: 'reservation', code: 'RSV-005', pack: 100, date, time: '19:00', name: 'Tamu uji', status: 'pending' };
  state.reservations.push(reservation);
  for (const [field, value] of Object.entries({ rEditId: reservation.id, rName: reservation.name, rPack: '100', rDate: date, rTime: '19:00',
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
  assert.match(t.markup(), /id="rPack"[^>]*max="30"[^>]*value="100"/);
  assert.match(t.notification.textContent, /1–30 pack/);
  await t.context.confirmSeatReservation(t.event(), t.reservation.id);
  await t.context.saveReservation(t.event());
  assert.equal(t.writes(), 0);
  assert.equal(t.seats(), 0);
  assert.equal(t.reservation.pack, 100);
  t.fields.rPack.value = '30';
  await t.context.saveReservation(t.event());
  assert.equal(t.reservation.pack, 30);
  assert.equal(t.writes(), 1);
  t.context.seatReservation(t.reservation.id);
  assert.match(t.markup(), /Konfirmasi duduk/);
  assert.equal(await t.context.confirmSeatReservation(t.event(), t.reservation.id), true);
  assert.equal(t.seats(), 1);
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
