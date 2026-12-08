'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'assets/js/guestops-recap.js'), 'utf8');
const runtime = vm.createContext({ todayKey: () => '2026-12-08' });
vm.runInContext(source, runtime);

test('Recap counts guests by how they came in, only inside the month', () => {
  const guests = [
    { id: 'wl', day: '2026-12-07', status: 'done' },
    { id: 'wl-cancel', day: '2026-12-07', status: 'cancelled' },
    { id: 'direct', day: '2026-12-07', status: 'done' },
    { id: 'direct-local', day: '2026-12-08', status: 'seated', audit: [{ label: 'Langsung Duduk' }] },
    { id: 'rsv', day: '2026-12-08', status: 'seated', reservationId: 'r1' },
    { id: 'old', day: '2026-11-30', status: 'done' }
  ];
  const { guest } = runtime.recapCounts(guests, [], '2026-12', new Set(['direct', 'rsv']));
  const ids = list => [...list].map(g => g.id);
  assert.deepEqual(ids(guest.wl).sort(), ['wl', 'wl-cancel']);
  assert.deepEqual(ids(guest.direct).sort(), ['direct', 'direct-local']);
  assert.deepEqual(ids(guest.reservation), ['rsv']);
  assert.deepEqual(ids(guest.cancelled), ['wl-cancel']);
});

test('Recap counts reservations by final status and asks about past waiting ones', () => {
  const reservations = [
    { id: 'a', date: '2026-12-01', time: '19:00', status: 'pending' },
    { id: 'b', date: '2026-12-01', time: '18:00', status: 'confirmed' },
    { id: 'c', date: '2026-12-08', time: '19:00', status: 'pending' },
    { id: 'd', date: '2026-12-02', time: '19:00', status: 'seated' },
    { id: 'e', date: '2026-12-03', time: '19:00', status: 'arrived' },
    { id: 'f', date: '2026-12-04', time: '19:00', status: 'no_show' },
    { id: 'g', date: '2026-12-05', time: '19:00', status: 'cancelled' },
    { id: 'h', date: '2026-11-20', time: '19:00', status: 'pending' }
  ];
  const { reservation } = runtime.recapCounts([], reservations, '2026-12', new Set());
  assert.equal(reservation.waiting.length, 3);
  assert.equal(reservation.came.length, 2);
  assert.equal(reservation.noShow.length, 1);
  assert.equal(reservation.cancelled.length, 1);
  assert.deepEqual([...reservation.ask].map(r => r.id), ['b', 'a'], 'today stays waiting; past ones sorted by time');
});
