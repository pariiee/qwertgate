'use strict';

/**
 * engine/botRunner.js — SATU pintu untuk semua aksi bot.
 *
 * Controller (bot, group/ruang) tidak lagi memanggil engine langsung. Mereka
 * memanggil method di sini. Selama MULTI_NODE mati, yang dipakai LocalRunner:
 * panggilan diteruskan ke engine di proses yang sama (engineBus + ruangService),
 * jadi perilakunya identik dengan sebelum refactor.
 *
 * Nanti (Tahap 2) RemoteRunner mengimplementasikan method yang sama lewat
 * NodeHub/RPC, dan controller TIDAK perlu diubah lagi.
 *
 * Kontrak:
 *   start(bot, { pairingCode })      -> { ok, message }
 *   stop(bot)                       -> { ok, message }
 *   restart(bot)                    -> { ok, message }
 *   stopIfRunning(bot)              -> { ok, skipped? }
 *   status(bot)                     -> { running, identity }
 *   listGroups(bot, { refresh })    -> { identity, groups }
 *   groupDetail(bot, jid)           -> { group, setting, requests, invite }
 *   groupAksi(bot, jid, payload)    -> objek hasil aksi
 *   simpanSetting(bot, jid, body)   -> { ok }
 *   groupAvatar(bot, jid)           -> { buf, type } | null
 *   info()                          -> { mode, nodeId, multiNode }
 *
 * `bot` boleh baris tabel bots ATAU id bot.
 */

const multiNode = require('../config/multiNode');

// Modul berat sengaja di-require saat dipakai, bukan di atas file.
// Dulu controller bot meng-import engineBus langsung; kalau di sini kita
// memuat ruangService/engineBus saat require, urutan muat berubah dan
// proses ikut membuka koneksi Redis lebih awal (test engine-exports jadi
// menggantung). Malas = urutan muat lama, perilaku lama.
const bus = () => require('../config/engineBus');
const svc = () => require('./ruangService');
const runtime = () => require('./runtime');

function idDari(bot) {
  return bot && typeof bot === 'object' ? bot.id : bot;
}

class LocalRunner {
  get mode() { return 'local'; }

  info() {
    return { mode: 'local', nodeId: multiNode.nodeId, multiNode: false };
  }

  async start(bot, opsi = {}) {
    return bus().start(idDari(bot), opsi.pairingCode === true);
  }

  async stop(bot) {
    return bus().stop(idDari(bot));
  }

  async restart(bot) {
    return bus().restart(idDari(bot));
  }

  async stopIfRunning(bot) {
    return bus().stopIfRunning(idDari(bot));
  }

  async status(bot) {
    const id = idDari(bot);
    const { activeBots, botIdentities } = runtime();
    return {
      running: activeBots.has(String(id)) || activeBots.has(id),
      identity: botIdentities.get(Number(id)) || botIdentities.get(id) || null,
    };
  }

  async listGroups(bot, opsi = {}) {
    return svc().listGroups(bot, opsi);
  }

  async groupDetail(bot, jid) {
    return svc().detail(bot, jid);
  }

  async groupAksi(bot, jid, payload) {
    return svc().aksi(bot, jid, payload);
  }

  async simpanSetting(bot, jid, body) {
    return svc().simpanSetting(bot, jid, body);
  }

  async groupAvatar(bot, jid) {
    return svc().avatar(bot, jid);
  }

  async setMute(bot, jid, nyala) {
    return svc().setMute(bot, jid, nyala);
  }

  async simpanProteksi(bot, jid, fitur, nyala) {
    return svc().simpanProteksi(bot, jid, fitur, nyala);
  }

  async perpanjangSewa(bot, jid, hari) {
    return svc().perpanjangSewa(bot, jid, hari);
  }

  async setMemberPremium(bot, jid, body) {
    return svc().setPremium(bot, jid, body);
  }
}

/**
 * Pilih runner sesuai peran. MULTI_NODE=0 → LocalRunner (jalur lama, identik).
 * MULTI_NODE=1 + panel → RemoteRunner (RPC ke node).
 * MULTI_NODE=1 + node  → LocalRunner (node yang menjalankan engine).
 * Require RemoteRunner sengaja malas supaya urutan muat modul tidak berubah.
 */
function runnerAwal() {
  if (!multiNode.aktif) return new LocalRunner();
  if (!multiNode.panel) return new LocalRunner();
  const { RemoteRunner } = require('./nodeHub/remoteRunner');
  return new RemoteRunner();
}

let runner = runnerAwal();

function pakai(r) {
  runner = r;
}

module.exports = {
  LocalRunner,
  pakai,
  runner: () => runner,
  info: () => runner.info(),
  start: (...a) => runner.start(...a),
  stop: (...a) => runner.stop(...a),
  restart: (...a) => runner.restart(...a),
  stopIfRunning: (...a) => runner.stopIfRunning(...a),
  status: (...a) => runner.status(...a),
  listGroups: (...a) => runner.listGroups(...a),
  groupDetail: (...a) => runner.groupDetail(...a),
  groupAksi: (...a) => runner.groupAksi(...a),
  simpanSetting: (...a) => runner.simpanSetting(...a),
  groupAvatar: (...a) => runner.groupAvatar(...a),
  setMute: (...a) => runner.setMute(...a),
  simpanProteksi: (...a) => runner.simpanProteksi(...a),
  perpanjangSewa: (...a) => runner.perpanjangSewa(...a),
  setMemberPremium: (...a) => runner.setMemberPremium(...a),
};
