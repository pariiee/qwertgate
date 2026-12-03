'use strict';

/**
 * engine/nodeHub/remoteRunner.js — BotRunner versi PANEL saat MULTI_NODE=1.
 *
 * Kontraknya sama persis dengan LocalRunner (engine/botRunner.js), jadi
 * controller tidak perlu tahu bot jalan di proses mana. Bedanya: semua method
 * diteruskan ke node lewat RPC, bukan ke engineBus lokal.
 *
 * Pemetaan error yang keluar dari sini (dipakai UI):
 *   node mati        → 503
 *   node tidak jawab→ 504
 *   op belum ada     → 501 (Tahap 1b)
 */

const cfg = require('../../config/multiNode');
const { panggil } = require('./protokol');

function idDari(bot) {
  return bot && typeof bot === 'object' ? bot.id : bot;
}

/** Data bot untuk node: tanpa kolom sensitif yang tidak dipakai engine. */
function dataBot(bot) {
  if (!bot || typeof bot !== 'object') return { id: Number(bot) };
  return bot;
}

class RemoteRunner {
  get mode() { return 'remote'; }

  info() {
    return { mode: 'remote', nodeId: cfg.nodeId, multiNode: true, nodeUrl: cfg.nodeUrl };
  }

  async _kirim(op, args) {
    cfg.pastikanSiap();
    return panggil(cfg.nodeUrl, op, args, { token: cfg.token });
  }

  /** Bukti node hidup — dipakai UI untuk lencana status node. */
  async ping() {
    return this._kirim('ping', {});
  }

  async infoNode() {
    return this._kirim('info', {});
  }

  async start(bot, opsi = {}) {
    return this._kirim('start', { bot: dataBot(bot), pairingCode: opsi.pairingCode === true });
  }

  async stop(bot) {
    return this._kirim('stop', { botId: idDari(bot) });
  }

  async restart(bot) {
    return this._kirim('restart', { bot: dataBot(bot) });
  }

  async stopIfRunning(bot) {
    return this._kirim('stop-if-running', { botId: idDari(bot) });
  }

  async status(bot) {
    return this._kirim('status', { botId: idDari(bot) });
  }

  // Aksi grup masih dijalankan ruangService di proses panel dan butuh sesi
  // hidup. Selama node belum memegang sesi (Tahap 1b), lebih jujur menolak
  // dengan pesan jelas daripada mengirim op yang tidak dikenal node.
  _belum() {
    const e = new Error('Aksi grup lewat node belum dipasang (Tahap 1b)');
    e.status = 501;
    return e;
  }

  async listGroups() { throw this._belum(); }
  async groupDetail() { throw this._belum(); }
  async groupAksi() { throw this._belum(); }
  async simpanSetting() { throw this._belum(); }
  async groupAvatar() { throw this._belum(); }
}

module.exports = { RemoteRunner };
