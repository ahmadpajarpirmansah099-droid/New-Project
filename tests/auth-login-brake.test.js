'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'supabase/functions/auth-login/brake.mjs')).href);
const fail = (brake, ip, email, times, now = 0) => { for (let i = 0; i < times; i += 1) brake.recordFailedLogin(ip, email, now); };

test('10 wrong passwords brake that account for 5 minutes, not the other staff on the same network', async () => {
  const brake = await load();
  fail(brake, '10.0.0.1', 'bar@kafe.test', 9);
  assert.equal(brake.isBraked('10.0.0.1', 'bar@kafe.test', 0), false);
  fail(brake, '10.0.0.1', 'BAR@kafe.test', 1);
  assert.equal(brake.isBraked('10.0.0.1', 'bar@kafe.test', 0), true);
  assert.equal(brake.isBraked('10.0.0.1', 'service@kafe.test', 0), false);
  assert.equal(brake.isBraked('10.0.0.1', 'bar@kafe.test', 5 * 60 * 1000), false);
});

test('30 wrong passwords from one network brake every email from it', async () => {
  const brake = await load();
  for (let i = 0; i < 30; i += 1) brake.recordFailedLogin('10.0.0.2', 'guess' + i + '@kafe.test', 0);
  assert.equal(brake.isBraked('10.0.0.2', 'new@kafe.test', 0), true);
  assert.equal(brake.isBraked('10.0.0.3', 'new@kafe.test', 0), false);
});

test('a right password resets only its own account, so it cannot wipe a guessing run', async () => {
  const brake = await load();
  fail(brake, '10.0.0.4', 'bar@kafe.test', 10);
  fail(brake, '10.0.0.4', 'guess@kafe.test', 19);
  brake.recordLogin('10.0.0.4', 'bar@kafe.test');
  assert.equal(brake.isBraked('10.0.0.4', 'bar@kafe.test', 0), false);
  fail(brake, '10.0.0.4', 'guess@kafe.test', 1);
  assert.equal(brake.isBraked('10.0.0.4', 'other@kafe.test', 0), true);
});

test('callers without an IP header are never braked together', async () => {
  const brake = await load();
  fail(brake, '', 'bar@kafe.test', 50);
  assert.equal(brake.isBraked('', 'bar@kafe.test', 0), false);
});
