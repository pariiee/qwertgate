'use strict';
/**
 * engine/kapasitasRuntime.js — SATU instance kapasitas untuk seluruh proses.
 *
 * Kenapa dipisah dari server.js: gate di controllers/botController.js dan
 * endpoint controllers/sistemController.js harus memakai instance yang sama
 * dengan yang menyiarkan angka ke WebSocket. Kalau tiap file bikin instance
 * sendiri, pesan()/selesai() tidak lagi atomik — dua request bersamaan bisa
 * lolos berdua.
 *
 * `botAktif` sengaja dikurangi `sedangStart`: engine WhatsApp memasukkan
 * client ke `activeBots` SEBELUM sesi selesai connect, jadi tanpa koreksi ini
 * bot yang baru mulai dihitung dua kali (aktif + sedang start) dan slotnya
 * berkurang dobel.
 */
const Kapasitas = require('./kapasitas');
const { activeBots } = require('./runtime');

// Bot Discord punya registry sendiri (engine/discordEngine.js → activeDiscordBots),
// tidak masuk `activeBots`. Kalau tidak ikut dihitung, bot yang jalan lebih
// banyak dari angka yang dilaporkan dan slot jadi terlalu optimistis.
const hitungBotAktif = () => {
  let discord = 0;
  try { discord = require('./discordEngine').activeDiscordBots.size; } catch { /* opsional */ }
  return Math.max(0, activeBots.size + discord - kapasitas.sedangStart);
};

const kapasitas = new Kapasitas({ botAktif: hitungBotAktif });

module.exports = kapasitas;
