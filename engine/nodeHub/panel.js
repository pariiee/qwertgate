'use strict';

/**
 * engine/nodeHub/panel.js — sisi PANEL dari jalur RPC node.
 *
 * Panel yang memegang DB, jadi hanya panel yang boleh menjalankan SQL. Node
 * minta lewat sini: `store` (satu operasi db.*) dan `event` (log/QR/status yang
 * harus muncul di UI). Semua lewat satu jalur, satu token.
 *
 * Inti logikanya di `tangani()` yang tidak tahu Express, supaya bisa diuji
 * tanpa menyalakan server web penuh. `route()` cuma pembungkus Express.
 *
 * Batas yang dijaga:
 *   - token dibandingkan timing-safe (bukan `===`),
 *   - nama operasi harus benar-benar ada di LocalStore (bukan string bebas),
 *   - `__proto__`/`constructor`/`prototype` ditolak sebelum menyentuh objek.
 */

const cfg = require('../../config/multiNode');
const { cocokToken, VERSI } = require('./protokol');
const { rapikanError } = require('../pesanError');

const OP_PANEL = new Set(['ping', 'store', 'event']);
const KUNCI_TERLARANG = new Set(['__proto__', 'constructor', 'prototype']);

function galat(status, pesan) {
  const e = new Error(pesan);
  e.status = status;
  return e;
}

/**
 * Cari fungsi store dari nama bertitik: domain `rpg`, op `transaksi` → db.rpg.transaksi.
 * Hanya properti milik sendiri yang boleh, jadi tidak bisa nyasar ke prototype.
 */
function ambilFungsiStore(jalur) {
  const store = require('../store/local'); // panel → LocalStore, bukan RemoteStore
  let induk = store;
  for (const k of jalur) {
    if (KUNCI_TERLARANG.has(k)) throw galat(400, 'Nama operasi tidak sah');
    if (!induk || typeof induk !== 'object' || !Object.prototype.hasOwnProperty.call(induk, k)) {
      throw galat(404, 'Operasi store tidak dikenal: ' + jalur.join('.'));
    }
    induk = induk[k];
  }
  if (typeof induk !== 'function') throw galat(404, 'Operasi store tidak dikenal: ' + jalur.join('.'));
  return induk;
}

async function jalankanStore(args) {
  const domain = String((args && args.domain) || '');
  const op = String((args && args.op) || '');
  if (!domain || !op) throw galat(400, 'domain dan op wajib diisi');

  const fn = ambilFungsiStore([domain, ...op.split('.')]);
  const argv = Array.isArray(args.args) ? args.args : [];
  return fn.apply(null, argv);
}

// Relay event dipasang server.js (broadcastGabungan) saat panel siap.
let relayEvent = () => {};
function pasangRelay(fn) { if (typeof fn === 'function') relayEvent = fn; }

function jalankanEvent(args) {
  const ev = args && args.ev;
  if (!ev || typeof ev !== 'object' || !ev.botId) throw galat(400, 'Event tanpa botId');
  relayEvent(ev);
  return { ok: true };
}

/**
 * Inti penanganan satu permintaan node.
 * @returns {Promise<{status:number, body:object}>}
 */
async function tangani(isi, tokenKirim) {
  if (!cfg.token || !cocokToken(tokenKirim, cfg.token)) {
    console.warn('[nodeHub/panel] token node ditolak dari', 'pemanggil tak dikenal');
    return { status: 401, body: { ok: false, status: 401, pesan: 'Token node tidak sah' } };
  }
  if (!isi || typeof isi !== 'object') {
    return { status: 400, body: { ok: false, status: 400, pesan: 'Body harus objek JSON' } };
  }
  if (Number(isi.v) !== VERSI) {
    return { status: 400, body: { ok: false, status: 400, pesan: 'Versi protokol tidak cocok' } };
  }
  const op = String(isi.op || '');
  if (!OP_PANEL.has(op)) {
    return { status: 400, body: { ok: false, status: 400, pesan: 'Op tidak dikenal: ' + op } };
  }

  try {
    let hasil;
    if (op === 'ping') hasil = { pong: true, peran: 'panel', ts: Date.now() };
    else if (op === 'store') hasil = await jalankanStore(isi.args);
    else hasil = jalankanEvent(isi.args);
    return { status: 200, body: { ok: true, hasil } };
  } catch (e) {
    const st = e.status || 500;
    console.error(`[nodeHub/panel] op=${op} GAGAL:`, e.message);
    // Pesan kita sendiri (400/404) dipakai apa adanya; sisanya dirapikan.
    const pesan = st >= 500 ? rapikanError(e) : e.message;
    return { status: st, body: { ok: false, status: st, pesan } };
  }
}

/** Pembungkus Express untuk `POST /internal/node-rpc`. */
async function route(req, res) {
  const out = await tangani(req.body, req.get('x-node-token'));
  return res.status(out.status).json(out.body);
}

module.exports = { tangani, route, pasangRelay, ambilFungsiStore, OP_PANEL };
