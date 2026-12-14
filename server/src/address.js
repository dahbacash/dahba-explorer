// Dahba addresses as text: the network's word, `1`, then a body in the address alphabet with a checksum.
// The same code as the node's (crypto/addresses/src/bech32.rs). `dahba1q…` is public, `dahba1z…` private.
import { ADDRESS_WORD } from './config.js';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function polymod(values) {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    if (c0 & 1n) c ^= 0x98f2bc8e61n;
    if (c0 & 2n) c ^= 0x79b76d99e2n;
    if (c0 & 4n) c ^= 0xf33e5fb3c4n;
    if (c0 & 8n) c ^= 0xae2eabe2a8n;
    if (c0 & 16n) c ^= 0x1e4f43e470n;
  }
  return c ^ 1n;
}

function conv8to5(bytes) {
  const out = [];
  let buff = 0, bits = 0;
  for (const b of bytes) {
    buff = (buff << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out.push(buff >> bits); buff &= (1 << bits) - 1; }
  }
  if (bits > 0) out.push((buff << (5 - bits)) & 31);
  return out;
}

function conv5to8(fives) {
  const out = [];
  let buff = 0, bits = 0;
  for (const f of fives) {
    buff = (buff << 5) | f; bits += 5;
    while (bits >= 8) { bits -= 8; out.push(buff >> bits); buff &= (1 << bits) - 1; }
  }
  return out;
}

const checksum = (word, fives) => polymod([...[...word].map((ch) => ch.charCodeAt(0) & 31), 0, ...fives, 0, 0, 0, 0, 0, 0, 0, 0]);

export function encodeBody(word, bytes) {
  const fives = conv8to5(bytes);
  const sum = checksum(word, fives);
  const sumBytes = [];
  for (let i = 4; i >= 0; i--) sumBytes.push(Number((sum >> BigInt(8 * i)) & 0xffn));
  return [...fives, ...conv8to5(sumBytes)].map((f) => CHARSET[f]).join('');
}

export function decodeBody(word, body) {
  if (body.length < 9) return null;
  const fives = [];
  for (const ch of body) { const i = CHARSET.indexOf(ch); if (i < 0) return null; fives.push(i); }
  const payload = fives.slice(0, -8);
  let sum = 0n;
  for (const b of conv5to8(fives.slice(-8))) sum = (sum << 8n) | BigInt(b);
  if (checksum(word, payload) !== sum) return null;
  return conv5to8(payload);
}

const hex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => text.match(/../g)?.map((h) => parseInt(h, 16)) ?? [];

/** A public address of this network → { body, script (hex) }, or null if it is not one */
export function readPublicAddress(text) {
  const start = ADDRESS_WORD + '1';
  if (!text.startsWith(start)) return null;
  const body = text.slice(start.length);
  const raw = decodeBody(ADDRESS_WORD, body);
  if (!raw) return null;
  const [version, ...key] = raw;
  if (version === 0 && key.length === 32) return { body, script: '20' + hex(key) + 'ac' };
  if (version === 1 && key.length === 33) return { body, script: '21' + hex(key) + 'ab' };
  if (version === 2 && key.length === 32) return { body, script: 'aa20' + hex(key) + '87' };
  return null;
}

/** Whether the text is a private address of this network (nothing on the chain can be looked up by it) */
export function isPrivateAddress(text) {
  const start = ADDRESS_WORD + '1';
  if (!text.startsWith(start)) return false;
  const raw = decodeBody(ADDRESS_WORD, text.slice(start.length));
  return !!raw && raw[0] === 16;
}

/** A script (hex) → the public address it pays, or null (a private reward script, or something unusual) */
export function addressOfScript(scriptHex) {
  if (!scriptHex) return null;
  const s = scriptHex.toLowerCase();
  let version, key;
  if (s.length === 68 && s.startsWith('20') && s.endsWith('ac')) { version = 0; key = s.slice(2, 66); }
  else if (s.length === 70 && s.startsWith('21') && s.endsWith('ab')) { version = 1; key = s.slice(2, 68); }
  else if (s.length === 70 && s.startsWith('aa20') && s.endsWith('87')) { version = 2; key = s.slice(4, 68); }
  else return null;
  return ADDRESS_WORD + '1' + encodeBody(ADDRESS_WORD, [version, ...unhex(key)]);
}

export const fullAddress = (body) => (body ? ADDRESS_WORD + '1' + body : null);
