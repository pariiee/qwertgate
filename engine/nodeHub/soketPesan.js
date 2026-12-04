'use strict';

/**
 * engine/nodeHub/soketPesan.js — bentuk + tanda tangan satu pesan soket.
 *
 * Dipakai dua sisi (panel: hubSocket.js, node: dialer.js) supaya aturan
 * tanda tangan tidak ditulis dua kali dan tidak bisa berbeda diam-diam.
 *
 * Bentuk pesan di kabel: { v, d, ts, nonce, sig }
 *   d     = string JSON isi pesan — INI yang ditandatangani, byte apa adanya,
 *           jadi penerima tidak perlu menyusun ulang JSON (urutan kunci bisa
 *           berbeda dan tanda tangan akan gagal tanpa sebab yang jelas).
 *   sig   = HMAC-SHA256(kunci node, "SOCKET\n/node-socket\nts\nnonce\nsha256(d)")
 *
 * Nonce sekali pakai + ts ±30 detik berlaku sama seperti jalur HTTP.
 */

const crypto = require('crypto');
const tt = require('./tandaTangan');
const { VERSI, BATAS_BODY } = require('./protokol');

const JALUR = '/node-socket';

function galat(status, pesan) {
  const e = new Error(pesan);
  e.status = status;
  return e;
}

function bungkus(kunci, isi) {
  const d = typeof isi === 'string' ? isi : JSON.stringify(isi);
  const buf = Buffer.from(d, 'utf8');
  if (buf.length > BATAS_BODY) throw galat(413, 'Pesan melebihi batas');
  const ts = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const sig = tt.tandaTangan(kunci, { method: 'SOCKET', path: JALUR, ts, nonce, bodyBuf: buf });
  return JSON.stringify({ v: VERSI, d, ts, nonce, sig });
}

function buka(teks, kunci, nodeId, ip) {
  let env;
  try { env = JSON.parse(teks); } catch { throw galat(400, 'Pesan bukan JSON'); }
  if (!env || env.v !== VERSI) throw galat(400, 'Versi protokol tidak cocok');
  if (typeof env.d !== 'string') throw galat(400, 'Pesan tanpa isi');
  const buf = Buffer.from(env.d, 'utf8');
  if (buf.length > BATAS_BODY) throw galat(413, 'Pesan melebihi batas');
  const ts = Number(env.ts);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > tt.JENDELA_TS_MS) {
    tt.catatTolak('soket: timestamp di luar jendela', { nodeId, ip });
    throw galat(401, 'Timestamp di luar jendela 30 detik');
  }
  const nonce = String(env.nonce || '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) {
    tt.catatTolak('soket: nonce tidak sah', { nodeId, ip });
    throw galat(401, 'Nonce tidak sah');
  }
  const harap = tt.tandaTangan(kunci, { method: 'SOCKET', path: JALUR, ts, nonce, bodyBuf: buf });
  if (!tt.cocokHex(env.sig, harap)) {
    tt.catatTolak('soket: tanda tangan tidak cocok', { nodeId, ip });
    throw galat(401, 'Tanda tangan tidak cocok');
  }
  if (!tt.pakaiNonce(nodeId, nonce)) {
    tt.catatTolak('soket: nonce dipakai ulang', { nodeId, ip });
    throw galat(401, 'Nonce sudah dipakai');
  }
  let isi;
  try { isi = JSON.parse(buf.toString('utf8')); } catch { throw galat(400, 'Isi bukan JSON'); }
  if (!isi || typeof isi !== 'object' || Array.isArray(isi)) throw galat(400, 'Isi harus objek');
  return isi;
}

module.exports = { JALUR, bungkus, buka, galat };
