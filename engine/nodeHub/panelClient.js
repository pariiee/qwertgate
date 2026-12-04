'use strict';

/**
 * engine/nodeHub/panelClient.js — sisi NODE: panggil panel.
 *
 * Dipakai dua hal:
 *   1. RemoteStore (engine/store/remote) untuk setiap operasi db.*
 *   2. relay event engine (log/QR/status) supaya muncul di UI panel
 *
 * Event sengaja TIDAK di-await: log tidak boleh memperlambat pesan WhatsApp.
 */

const cfg = require('../../config/multiNode');
const { panggil } = require('./protokol');
const dialer = require('./dialer');

const JALUR_PANEL = '/internal/node-rpc';
const TIMEOUT_MS = 15000;

function lewatHttp(op, args, timeoutMs) {
  return panggil(cfg.hubUrl, op, args, {
    kunci: cfg.kunciNode,
    nodeId: cfg.nodeId,
    timeoutMs,
    path: JALUR_PANEL,
    label: 'Panel',
  });
}

function panggilPanel(op, args, timeoutMs = TIMEOUT_MS) {
  cfg.pastikanSiap();

  // Soket dulu: node menyambung keluar, jadi tidak butuh alamat publik/tunnel.
  if (dialer.siap()) {
    return dialer.panggilPanel(op, args, timeoutMs).catch((e) => {
      // Soket putus di tengah permintaan: coba sekali lewat HTTP supaya operasi
      // tidak hilang hanya karena sambungan direset.
      if (e && e.status === 503) return lewatHttp(op, args, timeoutMs);
      throw e;
    });
  }

  return lewatHttp(op, args, timeoutMs);
}

/** Kirim satu event ke panel. Gagal kirim cuma dicatat, proses node tetap hidup. */
function event(ev) {
  panggilPanel('event', { ev }, 5000).catch(() => { /* panel restart: event hilang, bukan fatal */ });
}

module.exports = { panggilPanel, event, JALUR_PANEL };
