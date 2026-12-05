'use strict';

/**
 * Watchdog bot mati — "kabari kalau bot kamu nggak nyambung lagi".
 *
 * Kenapa nggak langsung kirim di handler `close`: bot reconnect TIAP 5 DETIK.
 * Kalau WhatsApp sedang bermasalah, nomor owner bisa dibanjiri puluhan pesan
 * "bot mati" dalam semenit. Jadi:
 *
 *   1. handler `close` cuma MENJADWALKAN timer (setTimeout, unref) — di sini.
 *   2. kalau bot SEMBUH sebelum timer habis, timer dibatalkan. Nggak ada kabar.
 *   3. kalau tetap mati, BARU kirim sekali.
 *
 * Durasinya dilebihkan (bukan 30 detik): reconnect normal biasanya cepat, dan
 * notifikasi yang datang buat gangguan sekejap cuma bikin panik.
 */
const TENGGANG_MS = 2 * 60 * 1000; // ponytail: 2 menit hardcoded — naikkan kalau masih kelewat cerewet

const timer = new Map(); // botId -> timeout yang lagi jalan

/**
 * Satu-satunya teks "bot kamu mati". Dipakai watchdog (bot putus) dan
 * engine/health.js (bot seharusnya jalan tapi tak nyambung), supaya user
 * tidak menerima dua versi kalimat berbeda untuk masalah yang sama.
 */
function teksBotMati(menit) {
  return `\u26a0\ufe0f *Bot kamu sedang tidak terhubung*\n\n` +
    `Bot-nya nggak nyambung ke WhatsApp sejak ${menit} menit lalu.\n` +
    `Coba buka dashboard buat scan ulang QR kalau masih tetap begini:\n` +
    `/dashboard`;
}

/** Dipanggil dari handler `close` — jadwalkan kabar, jangan langsung kirim. */
async function jadwalkanNotifMati(botId, opts = {}) {
  if (timer.has(botId)) return false; // sudah ada yang dijadwalkan, jangan dobel-dobel
  const tenggang = opts.tenggang ?? TENGGANG_MS;

  const t = setTimeout(async () => {
    timer.delete(botId);
    try {
      // Kalau ternyata sudah nyambung lagi, nggak ada yang perlu dikabari.
      const baris = await db.bot.status(botId);
      if (!baris || baris.status === 'connected') return;

      await kirimKeOwnerBot(botId, teksBotMati(tenggang / 60000));
    } catch { /* notifikasi itu bonus, bukan alasan bikin engine ribut */ }
  }, tenggang);

  if (t.unref) t.unref(); // jangan tahan proses cuma gara-gara timer ini
  timer.set(botId, t);
  return true;
}

/** Bot sudah nyambung lagi — batalkan kabar yang lagi dijadwalkan. */
function batalkanNotifMati(botId) {
  const t = timer.get(botId);
  if (!t) return false;
  clearTimeout(t);
  timer.delete(botId);
  return true;
}

// ── bagian yang nyentuh DB & WA; sengaja dipisah biar gampang dites ──────────
const { db } = require('./store');

async function kirimKeOwnerBot(botId, teks) {
  const baris = await db.bot.ownerInfo(botId);
  if (!baris) return false;
  const { kirimKeOwner } = require('./notify');
  return kirimKeOwner(baris.user_id, teks);
}

module.exports = { jadwalkanNotifMati, batalkanNotifMati, kirimKeOwnerBot, teksBotMati, TENGGANG_MS };
