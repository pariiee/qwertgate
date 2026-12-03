'use strict';

/**
 * engine/sewaDaemon.js — pemeriksa sewa (bot_sewa) yang berjalan tiap 5 menit:
 * peringatan 1 jam sebelum habis, lalu keluar grup saat habis.
 *
 * Dipindahkan apa adanya dari listener inline `status === 'open'` di
 * `engine/whatsappEngine.js` (Tahap 0e, pembuktian A.4) supaya satu tick-nya
 * bisa dijalankan terpisah. Perilaku tidak berubah.
 */

const { db } = require('./store');

const INTERVAL_MS = 5 * 60 * 1000;

/** Satu putaran pemeriksaan. Aman dipanggil manual (dipakai uji). */
async function tick({ botId, client }) {
  try {
    const now = Date.now();
    const rows = await db.sewa.berjalan(botId);
    for (const row of rows) {
      const exp = Number(row.expired_at);
      const sisa = exp - now;
      const gjid = row.group_jid;
      const gname = row.group_name || gjid.split('@')[0];

      // Expired — bot leave grup
      if (sisa <= 0) {
        try {
          await client.message.send(gjid,
            `⚠️ *Masa sewa bot di grup ini telah habis!*\n\nBot akan meninggalkan grup. Hubungi owner untuk perpanjang sewa.`);
          await new Promise((r) => setTimeout(r, 2000));
          await client.group.leaveGroup([gjid]);
        } catch {}
        await db.sewa.hapus(botId, gjid);
        console.log(`[Bot ${botId}] 🚪 Leave grup sewa expired: ${gname}`);
        continue;
      }

      // Warning 1 jam sebelum expired, kirim sekali
      if (sisa <= 3600000 && !row.warned) {
        try {
          const menit = Math.ceil(sisa / 60000);
          await client.message.send(gjid,
            `⚠️ *Peringatan Sewa Bot!*\n\nMasa sewa di grup ini akan habis dalam *${menit} menit*.\n\nSegera hubungi owner untuk perpanjang sewa agar bot tidak keluar dari grup.`);
        } catch {}
        await db.sewa.setWarned(botId, gjid);
      }
      continue;
    }
  } catch (e) {
    console.error(`[Bot ${botId}] Sewa daemon error: ${e.message}`);
  }
}

/** Pasang timer tetap; kembalikan handle supaya bisa di-clear saat disconnect. */
function mulai({ botId, client, intervalMs = INTERVAL_MS }) {
  return setInterval(() => { tick({ botId, client }).catch(() => {}); }, intervalMs);
}

module.exports = { tick, mulai, INTERVAL_MS };
