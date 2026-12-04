'use strict';

/**
 * engine/nodeHub/tandaTangan.js — tanda tangan + pembatas laju jalur RPC node.
 *
 * Tujuan: satu jalur (panel ⇄ node) yang tidak bisa dipakai tanpa kunci per
 * node, tidak bisa diputar ulang, dan tidak bisa dibanjiri.
 *
 * Skema (dipakai dua arah, panel→node dan node→panel):
 *   kunci   = HKDF-SHA256(master=NODE_TOKEN, salt='node-rpc-v1', info=nodeId)
 *   tanda   = HMAC-SHA256(kunci, METHOD \n PATH \n ts \n nonce \n sha256(body))
 *   header  = x-node-id, x-node-ts (ms), x-node-nonce, x-node-signature
 *
 * Kunci per node diturunkan dari master, jadi panel tidak perlu menyimpan
 * kunci rahasia node di DB dan node lain tidak bisa memakai kunci milik node
 * ini. Node hanya diberi NODE_KEY hasil turunan (lihat scripts/pasang-node.sh),
 * bukan master-nya.
 *
 * Yang ditolak di sini: tanda tangan salah, ts di luar ±30 detik, nonce yang
 * sudah pernah dipakai (cache 2 menit), laju berlebih. Token/kunci TIDAK
 * pernah ditulis ke log.
 */

const crypto = require('crypto');

const JENDELA_TS_MS = 30_000;
const NONCE_TTL_MS = 2 * 60_000;
const BATAS_NODE_PER_MENIT = 600;   // satu node: 10 panggilan/detik
const BATAS_IP_PER_MENIT = 1200;
const BATAS_BODY_RPC = 256 * 1024;  // 256 KB: argumen/store, bukan media
const INFO_HKDF = 'node-rpc-v1';

function galat(status, pesan) {
  const e = new Error(pesan);
  e.status = status;
  return e;
}

/** Kunci per node. master = NODE_TOKEN; hasil 32 byte. */
function kunciNode(master, nodeId) {
  if (!master || String(master).length < 16) throw galat(500, 'Kunci master RPC belum diisi (NODE_TOKEN minimal 16 karakter)');
  if (!nodeId) throw galat(500, 'nodeId wajib untuk menurunkan kunci');
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(String(master), 'utf8'), Buffer.from(INFO_HKDF, 'utf8'), Buffer.from(String(nodeId), 'utf8'), 32)
  );
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Tanda tangan satu permintaan. `bodyBuf` HARUS byte mentah yang dikirim. */
function tandaTangan(kunci, { method, path, ts, nonce, bodyBuf }) {
  if (!Buffer.isBuffer(kunci) || kunci.length < 16) throw galat(500, 'Kunci RPC tidak sah');
  const bahan = [String(method || 'POST').toUpperCase(), String(path || ''), String(ts), String(nonce), sha256Hex(bodyBuf || Buffer.alloc(0))].join('\n');
  return crypto.createHmac('sha256', kunci).update(bahan, 'utf8').digest('hex');
}

function cocokHex(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || !s2 || s1.length !== s2.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(s1, 'hex'), Buffer.from(s2, 'hex'));
  } catch {
    return false;
  }
}

// ── cache nonce: satu nonce hanya boleh lolos sekali dalam 2 menit ──────────
const nonceTerpakai = new Map(); // `${nodeId}:${nonce}` → kedaluwarsa (ms)
let penyapu = null;
function sapuNonce() {
  const now = Date.now();
  for (const [k, exp] of nonceTerpakai) if (exp <= now) nonceTerpakai.delete(k);
}
function mulaiPenyapu() {
  if (penyapu) return;
  penyapu = setInterval(sapuNonce, 30_000);
  if (typeof penyapu.unref === 'function') penyapu.unref();
}

function pakaiNonce(nodeId, nonce) {
  mulaiPenyapu();
  const k = nodeId + ':' + nonce;
  const now = Date.now();
  const exp = nonceTerpakai.get(k);
  if (exp && exp > now) return false;
  nonceTerpakai.set(k, now + NONCE_TTL_MS);
  return true;
}

// ── pembatas laju: ember per node dan per IP, jendela 1 menit ───────────────
const emberNode = new Map();
const emberIp = new Map();

function lewat(ember, kunci, batas) {
  const now = Date.now();
  let e = ember.get(kunci);
  if (!e || e.reset <= now) {
    e = { n: 0, reset: now + 60_000 };
    ember.set(kunci, e);
  }
  e.n += 1;
  return e.n <= batas;
}

function batasiLaju(nodeId, ip) {
  const okNode = lewat(emberNode, nodeId, BATAS_NODE_PER_MENIT);
  const okIp = !ip || lewat(emberIp, ip, BATAS_IP_PER_MENIT);
  if (!okNode || !okIp) throw galat(429, 'Terlalu banyak permintaan RPC');
}

/** Log penolakan: alasan + siapa, tanpa token dan tanpa isi body. */
function catatTolak(alasan, info = {}) {
  console.warn('[nodeHub] tolak:', alasan, '| node=' + (info.nodeId || '-'), 'ip=' + (info.ip || '-'), 'op=' + (info.op || '-'));
}

/**
 * Verifikasi satu permintaan RPC.
 * @param {object} p
 * @param {object} p.hdr        header permintaan (huruf kecil)
 * @param {string} p.method     POST
 * @param {string} p.path       jalur tanpa query
 * @param {Buffer} p.bodyBuf    byte mentah body
 * @param {string} p.ip
 * @param {function} p.ambilKunci  (nodeId) → Buffer | null; null = node tak dikenal
 * @returns {{nodeId:string}}
 */
function verifikasiPermintaan({ hdr, method, path, bodyBuf, ip, ambilKunci }) {
  const h = hdr || {};
  const nodeId = String(h['x-node-id'] || '').trim();
  const ts = Number(h['x-node-ts']);
  const nonce = String(h['x-node-nonce'] || '').trim();
  const tanda = String(h['x-node-signature'] || '').trim();

  if (!nodeId || !nonce || !tanda || !Number.isFinite(ts)) {
    catatTolak('tanda tangan kurang', { nodeId, ip });
    throw galat(401, 'Permintaan RPC tanpa tanda tangan yang sah');
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) {
    catatTolak('nonce tidak sah', { nodeId, ip });
    throw galat(401, 'Nonce tidak sah');
  }
  if (Math.abs(Date.now() - ts) > JENDELA_TS_MS) {
    catatTolak('timestamp kedaluwarsa', { nodeId, ip });
    throw galat(401, 'Timestamp di luar jendela 30 detik');
  }

  const kunci = ambilKunci(nodeId);
  if (!kunci) {
    catatTolak('node tidak terdaftar', { nodeId, ip });
    throw galat(401, 'Node tidak terdaftar');
  }

  const harap = tandaTangan(kunci, { method, path, ts, nonce, bodyBuf });
  if (!cocokHex(tanda, harap)) {
    catatTolak('tanda tangan tidak cocok', { nodeId, ip });
    throw galat(401, 'Tanda tangan tidak cocok');
  }

  // Nonce dicek SETELAH tanda tangan sah, supaya penyusup tidak bisa
  // menghabiskan jatah nonce tanpa kunci.
  if (!pakaiNonce(nodeId, nonce)) {
    catatTolak('nonce dipakai ulang', { nodeId, ip });
    throw galat(401, 'Nonce sudah dipakai');
  }

  batasiLaju(nodeId, ip);
  return { nodeId };
}

module.exports = {
  JENDELA_TS_MS,
  NONCE_TTL_MS,
  BATAS_NODE_PER_MENIT,
  BATAS_IP_PER_MENIT,
  BATAS_BODY_RPC,
  kunciNode,
  tandaTangan,
  sha256Hex,
  cocokHex,
  batasiLaju,
  catatTolak,
  verifikasiPermintaan,
  pakaiNonce,
  // untuk uji
  _nonceTerpakai: nonceTerpakai,
  _emberNode: emberNode,
  _emberIp: emberIp,
};
