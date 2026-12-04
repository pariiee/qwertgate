'use strict';

/**
 * engine/nodeHub/panel.js — sisi PANEL dari jalur RPC node.
 *
 * Panel yang memegang DB, jadi hanya panel yang boleh menjalankan SQL. Node
 * minta lewat sini: `store` (satu operasi db.*) dan `event` (log/QR/status yang
 * harus muncul di UI).
 *
 * Inti logikanya di `tangani()` yang tidak tahu Express, supaya bisa diuji
 * tanpa menyalakan server web penuh. `route()` cuma pembungkus Express dan
 * WAJIB dipasang dengan `express.raw()` — tanda tangan dihitung atas byte
 * mentah body, bukan atas objek hasil parse.
 *
 * Batas yang dijaga (Tahap 1c):
 *   1. tanda tangan HMAC-SHA256 per node + timestamp ±30 dtk + nonce sekali pakai,
 *   2. pembatas laju per node dan per IP,
 *   3. allowlist operasi (izinNode.js) — PANEL-SAJA tidak pernah tersedia,
 *   4. botId di argumen harus milik node pemanggil (bots.node_id), kalau tidak 403,
 *   5. semua penolakan dicatat tanpa token dan tanpa isi body.
 */

const cfg = require('../../config/multiNode');
const { VERSI, BATAS_BODY } = require('./protokol');
const { rapikanError } = require('../pesanError');
const { cekIzinStore } = require('./izinNode');
const tt = require('./tandaTangan');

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

// ── pemilik bot: botId di argumen harus milik node pemanggil ────────────────
// Argumen store tidak seragam urutannya (ada yang (grupId, botId), ada yang
// (botId, ...)). Karena id bot selalu bilangan kecil, kandidatnya diambil dari
// semua argumen angka; yang bukan id bot tidak akan cocok di tabel bots.
const BATAS_ID_BOT = 1_000_000;

function kandidatBotId(args) {
  const out = new Set();
  const telusur = (v, dalam) => {
    if (dalam > 2 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) telusur(x, dalam + 1); return; }
    if (typeof v === 'object') {
      for (const k of ['botId', 'id']) if (v[k] != null) telusur(v[k], dalam + 1);
      return;
    }
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && n < BATAS_ID_BOT) out.add(n);
  };
  telusur(args, 0);
  return [...out];
}

/** Pemilik bot dari DB. Dipisah supaya uji bisa menyuntik stub tanpa DB. */
async function pemilikBotDariDb(ids) {
  if (!ids.length) return [];
  const { pool } = require('../../config/database');
  const tanda = ids.map(() => '?').join(',');
  const [rows] = await pool.query(`SELECT id, node_id FROM bots WHERE id IN (${tanda})`, ids);
  return rows.map((r) => ({ id: Number(r.id), nodeId: String(r.node_id || 'local') }));
}

/** Node harus terdaftar dan aktif di tabel nodes. */
async function nodeTerdaftarDariDb(nodeId) {
  const { pool } = require('../../config/database');
  const [rows] = await pool.query('SELECT id FROM nodes WHERE id = ? AND aktif = 1 LIMIT 1', [nodeId]);
  return rows.length > 0;
}

async function pastikanPemilik(nodeId, args, opsi) {
  const ids = kandidatBotId(args);
  if (!ids.length) return;
  const daftar = await (opsi.pemilikBot || pemilikBotDariDb)(ids);
  for (const b of daftar) {
    if (b.nodeId !== nodeId) {
      tt.catatTolak('bot milik node lain', { nodeId, op: 'store' });
      const e = galat(403, `Bot ${b.id} bukan milik node ${nodeId}`);
      e.botId = b.id;
      throw e;
    }
  }
}

async function jalankanStore(args, nodeId, opsi) {
  const domain = String((args && args.domain) || '');
  const op = String((args && args.op) || '');
  const izin = cekIzinStore(domain, op);
  if (!izin.boleh) {
    tt.catatTolak(izin.alasan, { nodeId, op: domain + '.' + op });
    throw galat(izin.status, izin.alasan);
  }

  const fn = ambilFungsiStore([domain, ...op.split('.')]);
  const argv = Array.isArray(args.args) ? args.args : [];
  await pastikanPemilik(nodeId, argv, opsi);
  return fn.apply(null, argv);
}

// Relay event dipasang server.js (broadcastGabungan) saat panel siap.
let relayEvent = () => {};
function pasangRelay(fn) { if (typeof fn === 'function') relayEvent = fn; }

async function jalankanEvent(args, nodeId, opsi) {
  const ev = args && args.ev;
  if (!ev || typeof ev !== 'object' || !ev.botId) throw galat(400, 'Event tanpa botId');
  await pastikanPemilik(nodeId, [ev.botId], opsi);
  relayEvent(ev);
  return { ok: true };
}

/**
 * Inti penanganan satu permintaan node.
 * @param {Buffer|object} bodyBuf byte mentah body (Buffer) — dipakai tanda tangan
 * @param {object} hdr header permintaan (huruf kecil)
 * @param {object} opsi { ip, method, path, ambilKunci, pemilikBot }
 * @returns {Promise<{status:number, body:object}>}
 */
async function tangani(bodyBuf, hdr, opsi = {}) {
  const buf = Buffer.isBuffer(bodyBuf) ? bodyBuf : Buffer.from(JSON.stringify(bodyBuf || {}), 'utf8');
  if (buf.length > BATAS_BODY) {
    return { status: 413, body: { ok: false, status: 413, pesan: 'Payload terlalu besar' } };
  }

  let nodeId;
  try {
    const ambilKunci = opsi.ambilKunci || ((id) => tt.kunciNode(cfg.token, id));
    const terdaftar = opsi.nodeTerdaftar || nodeTerdaftarDariDb;
    if (!(await terdaftar(nodeIdDari(hdr)))) throw galat(401, 'Node tidak terdaftar');
    ({ nodeId } = tt.verifikasiPermintaan({
      hdr, method: opsi.method || 'POST', path: opsi.path || '/internal/node-rpc',
      bodyBuf: buf, ip: opsi.ip, ambilKunci,
    }));
  } catch (e) {
    tt.catatTolak(e.message, { nodeId: nodeIdDari(hdr), ip: opsi.ip });
    const st = e.status || 401;
    return { status: st, body: { ok: false, status: st, pesan: e.message } };
  }

  let isi;
  try {
    isi = JSON.parse(buf.toString('utf8') || '{}');
    if (!isi || typeof isi !== 'object' || Array.isArray(isi)) throw galat(400, 'Body harus objek JSON');
  } catch {
    return { status: 400, body: { ok: false, status: 400, pesan: 'Body bukan JSON yang sah' } };
  }

  return proses(isi, nodeId, opsi);
}

/**
 * Bagian setelah tanda tangan terbukti sah. Dipakai dua jalur:
 *   - HTTP  : tangani() setelah verifikasi header
 *   - soket : hubSocket.js (tanda tangan sudah dicek per pesan)
 * Aturan allowlist + kepemilikan botId tetap di sini, tidak diduplikasi.
 */
async function proses(isi, nodeId, opsi = {}) {
  if (!isi || typeof isi !== 'object' || Array.isArray(isi)) {
    return { status: 400, body: { ok: false, status: 400, pesan: 'Isi harus objek' } };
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
    else if (op === 'store') hasil = await jalankanStore(isi.args, nodeId, opsi);
    else hasil = await jalankanEvent(isi.args, nodeId, opsi);
    return { status: 200, body: { ok: true, hasil } };
  } catch (e) {
    const st = e.status || 500;
    console.error(`[nodeHub/panel] node=${nodeId} op=${op} GAGAL:`, e.message);
    // Pesan kita sendiri (400/403/404) dipakai apa adanya; sisanya dirapikan.
    const pesan = st >= 500 ? rapikanError(e) : e.message;
    return { status: st, body: { ok: false, status: st, pesan } };
  }
}

function nodeIdDari(hdr) {
  return String((hdr && hdr['x-node-id']) || '').trim();
}

/** Pembungkus Express untuk `POST /internal/node-rpc` (dipasang dengan express.raw). */
async function route(req, res) {
  // Header rahasia tambahan (aturan WAF/Cloudflare Access): kalau diset di
  // panel, permintaan tanpa header ini tidak sampai ke verifikasi tanda tangan.
  const rahasia = String(process.env.RPC_HEADER_SECRET || '');
  if (rahasia && String(req.get('x-rpc-secret') || '') !== rahasia) {
    tt.catatTolak('header rahasia tidak cocok', { nodeId: nodeIdDari(req.headers), ip: req.ip });
    return res.status(404).json({ ok: false, status: 404, pesan: 'Not found' });
  }

  const out = await tangani(req.body, req.headers, {
    ip: req.ip,
    method: req.method,
    path: (req.originalUrl || req.url || '').split('?')[0],
  });
  return res.status(out.status).json(out.body);
}

module.exports = { tangani, proses, route, pasangRelay, ambilFungsiStore, kandidatBotId, nodeTerdaftarDariDb, OP_PANEL };
