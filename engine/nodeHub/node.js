'use strict';

/**
 * engine/nodeHub/node.js — sisi NODE: server RPC kecil untuk panel.
 *
 * Dipanggil dari node/main.js. Tahap 1a: `ping` dan `info`. Tahap 1b: op bot
 * (start/stop/restart/status/stop-if-running) dijalankan di sini lewat
 * pelaksana.js, dengan data bot yang dikirim panel — node tidak membuka DB.
 */

const http = require('http');
const os = require('os');
const cfg = require('../../config/multiNode');
const { cocokToken, opDikenal, bacaJson, balas, VERSI } = require('./protokol');
const pelaksana = require('./pelaksana');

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
    siapBot: true, // Tahap 1b: store lewat panel, engine bisa hidup di node
    store: 'remote',
  };
}

const { panggil } = require('./protokol');

async function layani(op, args) {
  switch (op) {
    case 'ping':
      return { ok: true, pong: true, nodeId: cfg.nodeId, ts: Date.now() };
    case 'info':
      return info();
    case 'start':
      return pelaksana.start(args);
    case 'stop':
      return pelaksana.stop(args);
    case 'restart':
      return pelaksana.restart(args);
    case 'stop-if-running':
      return pelaksana.stopIfRunning(args);
    case 'status':
      return pelaksana.status(args);
    default: {
      const e = new Error('Op ' + op + ' tidak dilayani node');
      e.status = 400;
      throw e;
    }
  }
}

function buatServer() {
  return http.createServer(async (req, res) => {
    // Hanya /rpc; jalur lain ditolak supaya tidak jadi permukaan tambahan.
    const jalur = (req.url || '').split('?')[0];
    if (jalur !== '/rpc') return balas(res, 404, { ok: false, status: 404, pesan: 'Bukan jalur RPC' });
    if (req.method !== 'POST') return balas(res, 405, { ok: false, status: 405, pesan: 'Gunakan POST' });

    if (!cocokToken(tokenDari(req), cfg.token)) {
      return balas(res, 401, { ok: false, status: 401, pesan: 'Token node tidak sah' });
    }

    let isi;
    try {
      isi = await bacaJson(req);
    } catch (e) {
      return balas(res, e.status || 400, { ok: false, status: e.status || 400, pesan: e.message });
    }

    if (Number(isi.v) !== VERSI) {
      return balas(res, 400, { ok: false, status: 400, pesan: 'Versi protokol tidak cocok' });
    }
    if (!opDikenal(isi.op)) {
      return balas(res, 400, { ok: false, status: 400, pesan: 'Op tidak dikenal' });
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
