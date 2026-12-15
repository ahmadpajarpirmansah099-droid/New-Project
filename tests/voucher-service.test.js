'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const KEY = 'user_monitoring_device_id_v1';

// Runs voucher-service.js against a fake client that records each RPC's arguments.
function loadService(storage) {
  const calls = [];
  const runtime = {
    crypto: { randomUUID: () => '11111111-2222-4333-8444-555555555555' },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
    AppAuth: {
      getContext: () => ({ workspaceId: 'workspace-1' }),
      getClient: () => ({ async rpc(name, args) { calls.push(args); return { data: null, error: null }; } })
    }
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets/js/voucher-service.js'), 'utf8'), runtime);
  return { service: runtime.VoucherService, calls };
}

test('Vouchers record a stable device id without User Monitoring', async () => {
  const storage = new Map();
  const { service, calls } = loadService(storage);
  await service.redeem('ABC123', null, 'guest-1', 'request-1');
  await service.bind('ABC124', null, 'reservation-1', 'request-2');
  assert.equal(storage.get(KEY), '11111111-2222-4333-8444-555555555555');
  assert.deepEqual(calls.map(args => args.p_device_id), [storage.get(KEY), storage.get(KEY)]);

  // A device that already has an id from User Monitoring keeps it.
  const kept = loadService(new Map([[KEY, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee']]));
  await kept.service.redeem('ABC125', null, 'guest-2', 'request-3');
  assert.equal(kept.calls[0].p_device_id, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
});
