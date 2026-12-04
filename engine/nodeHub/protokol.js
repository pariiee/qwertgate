'use strict';

/**
 * engine/nodeHub/protokol.js — bentuk pesan panel ↔ node.
 *
 * Tanpa dependensi baru: http bawaan Node. Satu permintaan = satu HTTP POST
 * berisi JSON `{ v, op, args, ts }`, satu jawaban `{ ok, hasil | pesan }`.
 *
 * Aturan yang dijaga file ini:
 *   - token dibandingkan timing-safe (bukan `===`),
 *   - batas ukuran body supaya node tidak bisa diisi payload raksasa,
 *   - error selalu jadi `{ ok:false, status, pesan }` yang aman ditampilkan,
 *   - tidak ada SQL: op dipilih dari daftar nama, bukan query.
 */

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const tt = require('./tandaTangan');

const VERSI = 1;
const BATAS_BODY = tt.BATAS_BODY_RPC; // 256 KB: data bot + argumen, bukan media
const TIMEOUT_MS = 10000;
const OP_DIIZINKAN = new Set(['ping', 'info', 'start', 'stop', 'restart', 'status', 'stop-if-running']);

function sidik(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest();
}

/** Bandingkan dua token tanpa membocorkan panjang/posisi lewat waktu. */
function cocokToken(kirim, harap) {
  if (!kirim || !harap) return false;
  const a = sidik(kirim);
  const b = sidik(harap);
  return crypto.timingSafeEqual(a, b);
}

function opDikenal(op) {
  return OP_DIIZINKAN.has(String(op || ''));
}

/** Baca body JSON dengan batas ukuran; menolak selain JSON objek. */
function bacaJson(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let dilewati = false;
    const potongan = [];
    req.on('data', (c) => {
      if (dilewati) return;
      total += c.length;
      if (total > BATAS_BODY) {
        dilewati = true;
        potongan.length = 0;
        const e = new Error('Payload terlalu besar');
        e.status = 413;
        reject(e);
        // Buang sisa body tanpa menyimpannya, supaya soket tidak menggantung
        // dan jawaban 413 tetap bisa terkirim.
        req.resume();
        return;
      }
      potongan.push(c);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (!total) return resolve({});
      try {
        const isi = JSON.parse(Buffer.concat(potongan).toString('utf8'));
        if (!isi || typeof isi !== 'object' || Array.isArray(isi)) {
          const e = new Error('Body harus objek JSON');
          e.status = 400;
          return reject(e);
        }
        resolve(isi);
      } catch {
        const e = new Error('Body bukan JSON yang sah');
        e.status = 400;
        reject(e);
      }
    });
  });
}

function balas(res, status, obj) {
  let body;
  try { body = JSON.stringify(obj); } catch { body = '{"ok":false,"pesan":"Gagal menyusun jawaban"}'; }
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

/**
 * Panggil satu op ke node ATAU panel. Setiap permintaan DITANDATANGANI
 * (HMAC per node, lihat tandaTangan.js): op di luar `opsi.kunci`/`opsi.nodeId`
 * ditolak 401 oleh penerima. Melempar Error ber-`status` supaya pemanggil bisa
 * memetakan ke kode HTTP UI: node mati = 503, node diam = 504.
 */
function panggil(baseUrl, op, args = {}, opsi = {}) {
  const timeoutMs = opsi.timeoutMs || TIMEOUT_MS;
  // Panel juga lewat fungsi ini; sebutan menjaga pesan error tetap jujur.
  const sebutan = opsi.label || 'Node';
  const kunci = opsi.kunci;
  const nodeId = opsi.nodeId;
  if (!Buffer.isBuffer(kunci) || !nodeId) {
    const e = new Error('Panggilan RPC butuh kunci per node (NODE_KEY) dan nodeId');
    e.status = 500;
    return Promise.reject(e);
  }
  return new Promise((resolve, reject) => {
    let u;
    // Panel dilayani di jalur lain (/internal/node-rpc); bawaannya tetap /rpc.
    try { u = new URL(opsi.path || '/rpc', baseUrl); } catch {
      const e = new Error('Alamat node tidak sah');
      e.status = 500;
      return reject(e);
    }
    const pustaka = u.protocol === 'https:' ? https : http;
    const body = JSON.stringify({ v: VERSI, op, args, ts: Date.now() });
    const bodyBuf = Buffer.from(body, 'utf8');
    const jalur = u.pathname + u.search;
    const ts = Date.now();
    const nonce = crypto.randomBytes(16).toString('hex');
    const tanda = tt.tandaTangan(kunci, { method: 'POST', path: u.pathname, ts, nonce, bodyBuf });
    const req = pustaka.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: jalur,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': bodyBuf.length,
        'x-node-id': String(nodeId),
        'x-node-ts': String(ts),
        'x-node-nonce': nonce,
        'x-node-signature': tanda,
      },
    }, (res) => {
      const potongan = [];
      res.on('data', (c) => potongan.push(c));
      res.on('end', () => {
        const teks = Buffer.concat(potongan).toString('utf8');
        let isi = null;
        try { isi = JSON.parse(teks); } catch { /* ditangani di bawah */ }
        if (!isi || typeof isi !== 'object') {
          const e = new Error(sebutan + ' menjawab dengan format tak dikenal');
          e.status = 502;
          return reject(e);
        }
        if (isi.ok === true) return resolve(isi.hasil);
        const e = new Error(isi.pesan || 'Node menolak permintaan');
        e.status = isi.status || 502;
        return reject(e);
      });
    });

    req.on('error', (err) => {
      const e = new Error(sebutan + ' tidak bisa dihubungi');
      e.status = 503;
      e.sebab = err.code;
      reject(e);
    });
    req.setTimeout(timeoutMs, () => {
      const e = new Error('Node tidak menjawab tepat waktu');
      e.status = 504;
      req.destroy();
      reject(e);
    });
    req.write(bodyBuf);
    req.end();
  });
}

module.exports = { VERSI, BATAS_BODY, TIMEOUT_MS, cocokToken, opDikenal, bacaJson, balas, panggil };
