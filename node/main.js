#!/usr/bin/env node
'use strict';

/**
 * node/main.js — entry proses NODE (Tahap 1).
 *
 * Jalankan di host kedua:
 *   MULTI_NODE=1 PERAN=node NODE_ID=node-2 \
 *   NODE_TOKEN=<rahasia bersama> NODE_PORT=3101 HUB_URL=http://<panel>:3000 \
 *   node node/main.js
 *
 * Proses ini TIDAK memuat server.js, tidak membuka DB, dan tidak menyajikan UI.
 * Sampai RemoteStore ada (Tahap 1b) node cuma menjawab ping/info.
 */

const cfg = require('../config/multiNode');
const { buatServer, info } = require('../engine/nodeHub/node');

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
});

server.on('error', (e) => {
  console.error('[node] gagal dengar:', e.message);
  process.exit(1);
});

function tutup(sinyal) {
  console.log(`[node] ${sinyal} — berhenti`);
  server.close(() => process.exit(0));
  // Jangan menggantung kalau ada koneksi keep-alive.
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => tutup('SIGTERM'));
process.on('SIGINT', () => tutup('SIGINT'));
