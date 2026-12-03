'use strict';

/**
 * engine/nodeHub/node.js — sisi NODE: server RPC kecil untuk panel.
 *
 * Dipanggil dari node/main.js. Yang dilayani Tahap 1 baru `ping` dan `info`:
 * transport, token, dan bentuk jawaban. Op bot (start/stop/restart/status)
 * menunggu RemoteStore (Tahap 1b) — lebih jujur menjawab 501 daripada
 * pura-pura jalan lalu bot tidak hidup.
 *
 * Node TIDAK membuka koneksi DB di sini.
 */

const http = require('http');
const os = require('os');
const cfg = require('../../config/multiNode');
const { cocokToken, opDikenal, bacaJson, balas, VERSI } = require('./protokol');

const MULAI = Date.now();

function tokenDari(req) {
  const h = req.headers['x-node-token'];
  if (typeof h === 'string' && h) return h;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  return '';
}

function info() {
  return {
    nodeId: cfg.nodeId,
    peran: cfg.peran,
    versiProtokol: VERSI,
    pid: process.pid,
    host: os.hostname(),
    uptimeDetik: Math.round((Date.now() - MULAI) / 1000),
    platform: process.platform,
    node: process.version,
    // Ditampilkan supaya panel bisa memutuskan menaruh bot di sini atau tidak.
    beban: { rssMb: Math.round(process.memoryUsage().rss / 1048576), cpu: os.loadavg()[0] },
    siapBot: false, // Tahap 1b: RemoteStore belum ada
  };
}

const { panggil } = require('./protokol');

async function layani(op, args) {
  switch (op) {
    case 'ping':
      return { ok: true, pong: true, nodeId: cfg.nodeId, ts: Date.now() };
    case 'info':
      return info();
    case 'status': {
      // Belum ada engine yang jalan di node; jujur balas tidak jalan.
      return { running: false, identity: null };
    }
    default: {
      const e = new Error('Op ' + op + ' belum dilayani node (Tahap 1b: RemoteStore)');
      e.status = 501;
      throw e;
    }
  }
}

function buatServer() {
  return http.createServer(async (req, res) => {
    // Hanya /rpc; jalur lain ditolak supaya tidak jadi permukaan tambahan.
    const jalur = (req.url || '').split('?')[0];
    if (jalur !== '/rpc') return balas(res, 404, { ok: false, pesan: 'Bukan jalur RPC' });
    if (req.method !== 'POST') return balas(res, 405, { ok: false, pesan: 'Gunakan POST' });

    if (!cocokToken(tokenDari(req), cfg.token)) {
      return balas(res, 401, { ok: false, pesan: 'Token node tidak sah' });
    }

    let isi;
    try {
      isi = await bacaJson(req);
    } catch (e) {
      return balas(res, e.status || 400, { ok: false, pesan: e.message });
    }

    if (Number(isi.v) !== VERSI) {
      return balas(res, 400, { ok: false, pesan: 'Versi protokol tidak cocok' });
    }
    if (!opDikenal(isi.op)) {
      return balas(res, 400, { ok: false, pesan: 'Op tidak dikenal' });
    }

    try {
      const hasil = await layani(isi.op, isi.args || {});
      return balas(res, 200, { ok: true, hasil });
    } catch (e) {
      const st = e.status || 500;
      // Detail mentah ke log proses node, kalimat aman ke panel.
      console.error(`[nodeHub] op=${isi.op} GAGAL:`, e.message);
      return balas(res, st, { ok: false, status: st, pesan: e.message });
    }
  });
}

module.exports = { buatServer, info, MULAI };
