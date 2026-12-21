import test from 'node:test';
import assert from 'node:assert/strict';
import { invitationText, readPairingKey } from '../web/src/pairingKey.ts';

// The identical WireGuard public key is exercised by Android's PairingKeyTest.
const key = '+hcjrGk5ZzSuVpJLBkGlHVXVU8s9/wvrurVmfyzMXEQ=';

test('the Android key stays in standard case-sensitive Base64', () => {
  assert.deepEqual(readPairingKey(key), { key });
  assert.equal(readPairingKey(' \n' + key + '\n').key, key);
  assert.equal(readPairingKey(key.slice(0, 24) + '\r\n' + key.slice(24)).key, key);
  const otherKey = key.replace('G', 'g');
  assert.equal(readPairingKey(otherKey).key, otherKey);
});

test('every possible slash and plus position survives without URL decoding', () => {
  const plain = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
  for (const char of ['/', '+']) {
    for (let index = 0; index <= 40; index++) {
      const candidate = plain.slice(0, index) + char + plain.slice(index + 1);
      assert.deepEqual(readPairingKey(candidate), { key: candidate });
    }
  }
});

test('invalid encodings are refused before creating or replacing an invitation', () => {
  for (const bad of [key.replace('/', '%2F'), key.replace('+', ' '), key.replace('/', '_'), key.slice(0, 43),
    key.replace('Q=', 'R='), 'A'.repeat(43) + '=', 'A'.repeat(64), key + 'x', key.slice(1)]) {
    assert.match(readPairingKey(bad).error, /valid WireGuard public key/);
  }
});

test('a missing or non-matching server key cannot produce an invitation', () => {
  const valid = { wireguard: { client_public_key: key } };
  assert.equal(invitationText(valid, key), JSON.stringify(valid));
  for (const result of [null, {}, { wireguard: {} }, { wireguard: { client_public_key: key.toLowerCase() } }]) {
    assert.throws(() => invitationText(result, key), /different public key/);
  }
});
