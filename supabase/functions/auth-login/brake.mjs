// The login brake. Plain JS so node's tests and the Deno function share it.
// All logins reach Supabase Auth from this function's IP, so its per-IP limit is shared by every
// staff member. Brake each caller here first so one attacker cannot lock everyone out.
// shortcut: counter lives per function instance (resets on cold start, not shared across instances); upgrade to a DB table if attacks are real.
// Staff at one outlet share a public IP, so the tight limit is per IP + email (a typo only brakes that
// account); the loose per-IP limit stops one caller from guessing across many emails.
const FAIL_LIMIT = 10;
const IP_FAIL_LIMIT = 30;
const FAIL_WINDOW_MS = 5 * 60 * 1000;
const failures = new Map();

const accountKey = (ip, email) => ip + "|" + email.toLowerCase();

function isBlocked(key, limit, now) {
  const entry = failures.get(key);
  if (!entry) return false;
  if (now >= entry.resetAt) {
    failures.delete(key);
    return false;
  }
  return entry.count >= limit;
}

function recordFailure(key, now) {
  if (failures.size > 1000) failures.clear();
  const entry = failures.get(key);
  if (!entry || now >= entry.resetAt) failures.set(key, { count: 1, resetAt: now + FAIL_WINDOW_MS });
  else entry.count++;
}

// No IP header means we cannot tell callers apart; skip the brake rather than lock everyone together.
export function isBraked(ip, email, now = Date.now()) {
  return Boolean(ip) && (isBlocked(ip, IP_FAIL_LIMIT, now) || isBlocked(accountKey(ip, email), FAIL_LIMIT, now));
}

export function recordFailedLogin(ip, email, now = Date.now()) {
  if (!ip) return;
  recordFailure(ip, now);
  recordFailure(accountKey(ip, email), now);
}

// Reset only this account; the per-IP count stays so one valid login cannot wipe a guessing run.
export function recordLogin(ip, email) {
  if (ip) failures.delete(accountKey(ip, email));
}
