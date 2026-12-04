'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'service-worker.js'), 'utf8');
const origin = 'https://barapp.test';

test('static cache bounds versioned URLs while preserving exact offline lookups', async () => {
  const handlers = {};
  const entries = new Map();
  const cache = {
    async put(request, response) {
      entries.delete(request.url);
      entries.set(request.url, response);
    },
    async keys(request, { ignoreSearch }) {
      assert.equal(ignoreSearch, true);
      const target = new URL(request.url).pathname;
      return [...entries.keys()].filter(url => new URL(url).pathname === target).map(url => ({ url }));
    },
    async delete(request) {
      return entries.delete(request.url);
    }
  };
  let online = true;
  vm.runInNewContext(source, {
    URL,
    self: {
      location: { origin },
      registration: { scope: origin + '/' },
      addEventListener(name, handler) { handlers[name] = handler; }
    },
    caches: {
      async open() { return cache; },
      async match(request) { return entries.get(request.url); }
    },
    async fetch(request) {
      if (!online) throw new Error('Offline');
      return { ok: true, type: 'basic', url: request.url, clone() { return this; } };
    }
  });

  async function request(asset) {
    let response;
    const writes = [];
    handlers.fetch({
      request: { url: origin + asset, method: 'GET', destination: 'script' },
      respondWith(promise) { response = promise; },
      waitUntil(promise) { writes.push(promise); }
    });
    const result = await response;
    await Promise.all(writes);
    return result?.url;
  }

  const app = '/assets/app.js';
  for (const asset of [app, app + '?v=1', app + '?v=1&mode=other', '/assets/other.js?v=1']) {
    await request(asset);
  }
  await Promise.all([request(app + '?v=2'), request(app + '?v=3')]);

  online = false;
  assert.equal(await request(app + '?v=1'), undefined);
  for (const asset of [app, app + '?v=2', app + '?v=3', app + '?v=1&mode=other', '/assets/other.js?v=1']) {
    assert.equal(await request(asset), origin + asset);
  }
});
