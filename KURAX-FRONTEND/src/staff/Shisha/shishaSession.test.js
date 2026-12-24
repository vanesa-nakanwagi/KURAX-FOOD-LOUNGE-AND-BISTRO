import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readShishaSession } from './shishaSession.js';

let storage;

function session(role, expiresAt = Math.floor(Date.now() / 1000) + 3600) {
  const payload = Buffer.from(JSON.stringify({ exp: expiresAt })).toString('base64url');
  return { id: 1, role, token: `header.${payload}.signature` };
}

beforeEach(() => {
  const values = new Map();
  storage = {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  };
  globalThis.localStorage = storage;
  globalThis.window = {
    atob: value => Buffer.from(value, 'base64').toString('binary'),
  };
});

afterEach(() => {
  delete globalThis.localStorage;
  delete globalThis.window;
});

test('a restaurant login alone does not grant direct Shisha access', () => {
  storage.setItem('kurax_user', JSON.stringify(session('ACCOUNTANT')));

  assert.equal(readShishaSession(), null);
});

test('an active Shisha account can access its direct route', () => {
  storage.setItem('kurax_shisha_session', JSON.stringify(session('SHISHA_HOD')));

  assert.equal(readShishaSession().scope, 'shisha');
});

test('expired or non-Shisha sessions are rejected', () => {
  storage.setItem('kurax_shisha_session', JSON.stringify(session('SHISHA_HOD', 1)));
  assert.equal(readShishaSession(), null);

  storage.setItem('kurax_shisha_session', JSON.stringify(session('ACCOUNTANT')));
  assert.equal(readShishaSession(), null);
});
