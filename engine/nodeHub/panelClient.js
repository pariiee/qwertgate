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

const JALUR_PANEL = '/internal/node-rpc';
const TIMEOUT_MS = 15000;

function panggilPanel(op, args, timeoutMs = TIMEOUT_MS) {
  cfg.pastikanSiap();
  return panggil(cfg.hubUrl, op, args, {
    token: cfg.token,
    timeoutMs,
    path: JALUR_PANEL,
    label: 'Panel',
  });
}

/** Kirim satu event ke panel. Gagal kirim cuma dicatat, proses node tetap hidup. */
function event(ev) {
  panggilPanel('event', { ev }, 5000).catch(() => { /* panel restart: event hilang, bukan fatal */ });
}

module.exports = { panggilPanel, event, JALUR_PANEL };
