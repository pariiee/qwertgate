'use strict';

/**
 * engine/nodeHub/pelaksana.js — op bot yang benar-benar dijalankan DI NODE.
 *
 * Panel mengirim baris tabel `bots` (bukan cuma id), karena node tidak punya
 * DB untuk membacanya. Otorisasi sudah dilakukan panel lewat engineScope, jadi
 * di sini tidak perlu `wajibMilikSaya` lagi.
 *
 * Relay event dipasang malas (saat op pertama) supaya proses node yang cuma
 * dipakai sebagai cadangan tidak ikut memuat engine WhatsApp.
 */

const bus = () => require('../../config/engineBus');
const runtime = () => require('../runtime');

function galat(status, pesan) {
  const e = new Error(pesan);
  e.status = status;
  return e;
}

let relayTerpasang = false;

/** Sambungkan broadcast engine ke panel. Sekali saja per proses. */
function pasangRelay() {
  if (relayTerpasang) return;
  relayTerpasang = true;
  const kirim = require('./panelClient').event;
  const sambung = (mod, nama) => {
    try {
      const m = require(mod);
      if (typeof m[nama] === 'function') m[nama](kirim);
    } catch (e) {
      console.error('[node] relay ' + mod + ' gagal:', e.message);
    }
  };
  sambung('../whatsappEngine', 'setWsBroadcast');
  sambung('../telegramEngine', 'setWsBroadcast');
  sambung('../discordEngine', 'setWsBroadcast');
  sambung('../groupDirectory', 'setWsBroadcast');
}

function idDari(args) {
  const bot = args && args.bot;
  return (bot && bot.id) || (args && args.botId) || null;
}

function wajibBot(bot) {
  if (!bot || typeof bot !== 'object' || !bot.id) {
    throw galat(400, 'Panel harus mengirim baris tabel bot, bukan cuma id');
  }
  return bot;
}

async function start(args) {
  const bot = wajibBot(args && args.bot);
  pasangRelay();
  await bus().start(bot.id, args.pairingCode === true, bot);
  return { ok: true, message: 'Bot dijalankan di node ' + require('../../config/multiNode').nodeId };
}

async function stop(args) {
  const id = idDari(args);
  if (!id) throw galat(400, 'botId wajib diisi');
  await bus().stop(id, (args && args.bot) || null);
  return { ok: true, message: 'Bot dihentikan' };
}

async function restart(args) {
  const bot = wajibBot(args && args.bot);
  pasangRelay();
  await bus().restart(bot.id, bot);
  return { ok: true, message: 'Bot direstart' };
}

async function stopIfRunning(args) {
  const id = idDari(args);
  if (!id) throw galat(400, 'botId wajib diisi');
  return bus().stopIfRunning(id, (args && args.bot) || null);
}

/** Status dibaca dari runtime proses ini — bukan dari baris DB. */
async function status(args) {
  const id = idDari(args);
  if (!id) throw galat(400, 'botId wajib diisi');
  const r = runtime();
  const hidup = r.activeBots.has(String(id)) || r.activeBots.has(Number(id));
  return {
    running: hidup,
    identity: r.botIdentities.get(Number(id)) || null,
  };
}

module.exports = { start, stop, restart, stopIfRunning, status, pasangRelay };
