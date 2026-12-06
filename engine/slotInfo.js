'use strict';

/**
 * engine/slotInfo.js — SATU rumus angka slot untuk semua permukaan.
 *
 * Dipakai bersama oleh: gate buat bot, klaim trial, /api/health, dan
 * /api/sistem/kapasitas (panel admin). Jangan menghitung "terpakai / maks"
 * di tempat lain — kalau rumusnya bercabang, health dan panel admin bisa
 * menampilkan angka berbeda untuk server yang sama.
 *
 * Istilah:
 *   terpakai = bot yang benar-benar jalan sekarang (memakan slot RAM)
 *   maks     = kapasitas total saat ini (env MAX_RUNNING_BOTS kalau diset,
 *              kalau tidak: bot jalan + sisa slot RAM)
 *   sisa     = slot yang masih bisa dipakai
 */

const kap = require('./kapasitasRuntime');

/** Angka dari snapshot kapasitas (sinkron, murah — tidak menyentuh disk/DB). */
function angka(snap) {
  const s = snap || kap.snap || {};
  // Snapshot belum ada (baru boot, sampling belum jalan): jangan mengarang 0/0.
  if (!s || !s.waktu) {
    return { siap: false, terpakai: null, maks: null, sisa: null, pembatas: null, sedangStart: 0, perBotMB: null, waktu: null };
  }
  const botAktif = Math.max(0, Number(s.botAktif) || 0);
  const sisaRam = Math.max(0, Number(s.slot) || 0);
  const env = parseInt(process.env.MAX_RUNNING_BOTS, 10);
  const maks = Number.isInteger(env) && env > 0 ? env : botAktif + sisaRam;
  const sisa = Math.max(0, Math.min(sisaRam, maks - botAktif));
  return {
    siap: true,
    terpakai: botAktif,
    maks,
    sisa,
    pembatas: s.pembatas || null,
    sedangStart: Number(s.sedangStart) || 0,
    perBotMB: s.perBotMB || null,
    waktu: s.waktu || null,
  };
}

module.exports = { angka };
