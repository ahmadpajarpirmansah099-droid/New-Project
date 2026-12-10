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

test('Waiting chart buckets sign-up hour (WIB) and seated wait in 10-minute steps', () => {
  const at = time => Date.parse('2026-12-07T' + time + '+07:00');
  const guests = [
    { created: at('06:15:00'), resolved: at('06:20:00'), status: 'done', pack: 2 },      // 5 min
    { created: at('06:40:00'), resolved: at('06:55:00'), status: 'seated', pack: 3 },    // 15 min
    { created: at('19:00:00'), resolved: at('21:30:00'), status: 'done', pack: 4 },      // 150 min → 120+
    { created: at('19:30:00'), resolved: at('19:35:00'), status: 'cancelled', pack: 1 }, // not a seated wait
    { created: at('05:30:00'), resolved: null, status: 'missed', pack: 2 }               // before 06:00
  ];
  const data = runtime.recapWaitChart(guests);
  assert.equal(data.pack, 12);
  assert.deepEqual([data.hours[0].guests, data.hours[0].pack], [2, 5], '06:00 slot');
  assert.deepEqual([data.hours[13].guests, data.hours[13].pack], [2, 5], '19:00 slot');
  assert.equal([...data.hours].reduce((sum, h) => sum + h.guests, 0), 4, 'the 05:30 guest is outside 06–23');
  assert.deepEqual([...data.waits].map(w => w.guests), [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.equal(data.seated, 3);
  assert.equal(Math.round(data.avgMinutes), Math.round((5 + 15 + 150) / 3));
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

test('Recap shows the load error when an older month did not load, instead of counting what is there', async () => {
  const covered = new Set();
  const ctx = vm.createContext({
    todayKey: () => '2026-12-08', $: () => null, console: { error() {} },
    ensureGuestHistoryRange: async () => {}, // fails quietly, like the real one after its toast
    window: { GuestOpsService: { covers: start => covered.has(start), loadDirectSeatGuestIds: async () => ['g1'] } }
  });
  vm.runInContext(source, ctx);
  vm.runInContext("recapMonth = '2026-09'", ctx);
  await ctx.loadRecap();
  assert.equal(vm.runInContext('recapDirectSeatIds', ctx), false);
  covered.add('2026-09-01');
  await ctx.loadRecap();
  assert.ok(vm.runInContext('recapDirectSeatIds instanceof Set', ctx));
});

test('Recap workbook lists every guest once, with a wait only for seated queue guests', () => {
  const at = time => Date.parse('2026-12-07T' + time + '+07:00');
  const guests = [
    { id: 'wl', day: '2026-12-07', created: at('19:00:00'), resolved: at('19:25:00'), status: 'done', pack: 2, name: 'Ana', ticket: 'A1' },
    { id: 'direct', day: '2026-12-07', created: at('18:00:00'), resolved: at('18:00:30'), status: 'done', pack: 3, name: 'Budi' },
    { id: 'cancel', day: '2026-12-07', created: at('20:00:00'), resolved: at('20:10:00'), status: 'cancelled', pack: 1, name: 'Cici' }
  ];
  const reservations = [{ id: 'r', date: '2026-12-04', time: '19:00', status: 'no_show', pack: 4, code: 'R1', name: 'Dedi' }];
  const sheets = [...runtime.recapWorkbookSheets('2026-12', guests, reservations, new Set(['direct']))];
  assert.deepEqual(sheets.map(s => s.name), ['Ringkasan', 'Tamu per jam', 'Lama tunggu', 'Daftar tamu', 'Daftar reservasi']);
  const list = [...sheets[3].rows].map(r => [r.Nama, r['Jam daftar'], r['Cara masuk'], r['Lama tunggu (menit)']]);
  assert.deepEqual(list, [['Budi', '18:00', 'Langsung duduk', null], ['Ana', '19:00', 'Tercatat menunggu', 25], ['Cici', '20:00', 'Tercatat menunggu', null]]);
  assert.equal(sheets[4].rows[0].Status, 'Tidak datang');
  const avg = sheets[0].rows.find(r => r.Kategori === 'Rata-rata tunggu (menit)');
  assert.equal(avg.Jumlah, 25);
});
