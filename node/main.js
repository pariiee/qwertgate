#!/usr/bin/env node
'use strict';

/**
 * node/main.js — entry proses NODE.
 *
 * Jalankan di host kedua:
 *   MULTI_NODE=1 PERAN=node NODE_ID=node-2 \
 *   NODE_TOKEN=<rahasia bersama> NODE_PORT=3101 HUB_URL=https://botgenk.biz.id \
 *   node node/main.js
 *
 * Node MENYAMBUNG KELUAR ke panel lewat /node-socket, jadi tidak perlu IP publik,
 * port terbuka, DNS, atau tunnel. Server HTTP lokal tetap dinyalakan supaya jalur
 * lama (tunnel + /internal/node-rpc) masih bisa dipakai sebagai cadangan.
 *
 * Proses ini TIDAK memuat server.js, tidak membuka DB, dan tidak menyajikan UI.
 */

const cfg = require('../config/multiNode');
const { buatServer, info, layani } = require('../engine/nodeHub/node');
const dialer = require('../engine/nodeHub/dialer');

if (!cfg.aktif) {
  console.error('[node] MULTI_NODE belum aktif (MULTI_NODE=1). Berhenti.');
  process.exit(1);
}
if (cfg.panel) {
  console.error('[node] PERAN=panel — file ini untuk node. Set PERAN=node (atau NODE_ID selain "local").');
  process.exit(1);
}
try {
  cfg.pastikanSiap();
} catch (e) {
  console.error('[node] ' + e.message);
  process.exit(1);
}

const server = buatServer();

server.listen(cfg.port, cfg.host, () => {
  const i = info();
  // Satu baris penanda siap, dipakai skrip uji untuk menunggu.
  console.log(`[node] SIAP id=${i.nodeId} ${cfg.host}:${cfg.port} pid=${i.pid} hub=${cfg.hubUrl}`);
  // Sambungan keluar ke panel: dua arah, dipakai panelClient untuk store/event.
  dialer.mulai({ layani });
});

server.on('error', (e) => {
  console.error('[node] gagal dengar:', e.message);
  process.exit(1);
});

function tutup(sinyal) {
  console.log(`[node] ${sinyal} — berhenti`);
  dialer.stop();
  server.close(() => process.exit(0));
  // Jangan menggantung kalau ada koneksi keep-alive.
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => tutup('SIGTERM'));
process.on('SIGINT', () => tutup('SIGINT'));
