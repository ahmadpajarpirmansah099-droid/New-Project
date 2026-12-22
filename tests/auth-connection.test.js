'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const auth = read('assets/js/auth.js');
function slice(from, to) {
  const start = auth.indexOf(from), end = auth.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from.trim() + ' must exist in auth.js');
  return auth.slice(start, end);
}
const code = slice('  const CONNECTION_MESSAGE', '  const developerOutletKey') +
  slice('  async function failActivation(', '  let logoutInProgress');

function setup(supabaseClient) {
  const calls = { signOut: 0, shown: [], loading: [], sessions: [] };
  const exported = vm.runInNewContext(code + ';({ CONNECTION_MESSAGE, isConnectionError, failActivation, handleLogin, isBusy: () => isSubmitting })', {
    console,
    isSubmitting: false,
    supabaseClient: supabaseClient || { auth: { signOut: async () => { calls.signOut += 1; } } },
    showLogin: (message) => calls.shown.push(message),
    $: (id) => ({ value: id === 'authEmail' ? 'bar@kafe.test' : 'contoh' }),
    setMessage: (message) => calls.shown.push(message),
    setLoading: (loading) => calls.loading.push(loading),
    activateSession: async (session) => { calls.sessions.push(session); }
  });
  return Object.assign(calls, exported);
}

// The vendored client itself, so an upgrade that words its errors differently fails here.
const { createClient } = new Function(read('assets/vendor/supabase-js-2.119.2.min.js') + '\nreturn supabase;')();
const clientWith = (fetch) => createClient('https://example.supabase.co', 'sb_publishable_test', {
  global: { fetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});

test('a request that gets no answer counts as a dropped connection', async () => {
  const { isConnectionError } = setup();
  const client = clientWith(async () => { throw new TypeError('Failed to fetch'); });
  // retry(false) only skips the client's ~7 s of built-in retries; the final error is the same.
  assert.equal(isConnectionError((await client.from('profiles').select('id').retry(false)).error), true);
  assert.equal(isConnectionError((await client.auth.getUser('token')).error), true);
});

test('an answer from the server is not a dropped connection', async () => {
  const { isConnectionError } = setup();
  const client = clientWith(async () => new Response(JSON.stringify({ code: '42501', message: 'permission denied' }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }));
  assert.equal(isConnectionError((await client.from('profiles').select('id')).error), false);
  assert.equal(isConnectionError((await client.auth.getUser('token')).error), false);
  assert.equal(isConnectionError(new TypeError('Cannot read properties of undefined')), false);
});

test('a dropped connection keeps the session, a refused account is signed out', async () => {
  const dropped = setup();
  await dropped.failActivation('Akun belum memiliki izin akses.', { message: 'TypeError: Failed to fetch' });
  assert.equal(dropped.signOut, 0);
  assert.deepEqual(dropped.shown, [dropped.CONNECTION_MESSAGE]);

  const refused = setup();
  await refused.failActivation('Akun belum memiliki izin akses.', null);
  assert.equal(refused.signOut, 1);
  assert.deepEqual(refused.shown, ['Akun belum memiliki izin akses.']);
});

// Supabase limits logins per caller address. Behind a function of ours all staff shared one address,
// so a stranger with wrong passwords could lock everyone out.
test('the login form calls Supabase Auth itself and says why a login was refused', async () => {
  const login = async (answer) => {
    const urls = [];
    const app = setup(clientWith(async (url) => { urls.push(String(url)); return answer(); }));
    await app.handleLogin({ preventDefault() {} });
    assert.deepEqual(urls, ['https://example.supabase.co/auth/v1/token?grant_type=password']);
    assert.equal(app.isBusy(), false, 'the form must accept another try');
    return app;
  };
  const refuse = (status) => () => new Response(JSON.stringify({ message: 'x' }), { status });
  for (const [answer, message] of [
    [refuse(400), /^Email atau password tidak sesuai/],
    [refuse(429), /^Terlalu banyak percobaan masuk/],
    [refuse(503), /^Koneksi ke server terputus/],
    [() => { throw new TypeError('Failed to fetch'); }, /^Koneksi ke server terputus/]
  ]) {
    const app = await login(answer);
    assert.match(app.shown.at(-1), message);
    assert.equal(app.loading.at(-1), false);
    assert.equal(app.sessions.length, 0);
  }
  const session = { access_token: 'a', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, user: { id: 'u1' } };
  const app = await login(() => new Response(JSON.stringify(session)));
  assert.equal(app.sessions[0].user.id, 'u1');
});
