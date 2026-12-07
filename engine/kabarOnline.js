'use strict';

/**
 * engine/kabarOnline.js — kabar "bot online" ke Telegram pemilik platform.
 *
 * WA/TG/DC masing-masing memanggil kabar() saat statusnya jadi connected.
 * Dikirim lewat Bot API Telegram (env TELEGRAM_ALERT_*), bukan WhatsApp, supaya
 * tetap sampai walau semua bot WA sedang putus.
 *
 * Kenapa patokan jedanya di DB, bukan Map di memori: tiap `pm2 restart` semua
 * bot reconnect bersamaan dan Map ikut kosong, jadi tiap deploy menghasilkan
 * satu gelombang kabar. Di sini kabar hanya dikirim kalau:
 *   1. bot ini belum pernah dikabari sama sekali (pertama kali aktif), atau
 *   2. bot sempat putus >= JEDA_MENIT menit sebelum nyambung lagi.
 * Reconnect cepat (restart, putus sekejap) tidak mengirim apa pun.
 */

const { db } = require('./store');
const notify = require('./notify');

const JEDA_MENIT = Math.max(1, Number(process.env.KABAR_ONLINE_JEDA_MENIT || 30));

function waktuWIB(d = new Date()) {
  try {
    return new Date(d.getTime() + 7 * 3600 * 1000)
      .toISOString().replace('T', ' ').slice(0, 16) + ' WIB';
  } catch {
    return new Date(d).toISOString();
  }
}

/**
 * Putuskan perlu kabar atau tidak. Dipisah supaya bisa dites tanpa DB.
 * @param {{lamaMati:number|null, sudahDikabari:boolean, jeda?:number}} o
 */
function putuskan({ lamaMati, sudahDikabari, jeda = JEDA_MENIT }) {
  if (!sudahDikabari) return { perlu: true, alasan: 'pertama' };
  if (lamaMati === null || lamaMati === undefined) return { perlu: true, alasan: 'pertama' };
  if (lamaMati >= jeda) return { perlu: true, alasan: 'kembali' };
  return { perlu: false, alasan: 'sebentar' };
}

async function kabar(botId, { platform = '-', identitas = '' } = {}) {
  try {
    const baris = await db.bot.ringkasKabar(botId).catch(() => null);
    const lamaMati = baris && baris.last_online_at
      ? Math.max(0, Math.round((Date.now() - new Date(baris.last_online_at).getTime()) / 60000))
      : null;

    const keputusan = putuskan({ lamaMati, sudahDikabari: !!(baris && baris.last_online_notif_at) });

    // Dicatat lebih dulu: kalau pengiriman gagal, jangan sampai tiap reconnect
    // mencoba lagi dan membanjiri chat.
    await db.bot.catatOnline(botId, keputusan.perlu).catch(() => {});
    if (!keputusan.perlu) return false;

    const b = await db.bot.ringkas(botId).catch(() => null);
    const u = b && b.user_id ? await db.user.identitas(b.user_id).catch(() => null) : null;

    const label = platform === 'WhatsApp' ? 'Nomor' : 'Username';
    const judul = keputusan.alasan === 'pertama' ? '🟢 *Bot online (pertama kali aktif)*' : '🟢 *Bot online lagi*';
    const teks = [
      judul,
      `Bot: ${(b && b.bot_name) || '-'} (id ${botId})`,
      `Platform: ${platform}`,
      `${label}: ${identitas || '-'}`,
      `Pemilik: ${(u && u.username) || '-'}${u && u.phone ? ` / ${u.phone}` : ''}`,
      keputusan.alasan === 'kembali' ? `Sempat putus: ${lamaMati} menit` : null,
      `Waktu: ${waktuWIB()}`,
    ].filter(Boolean).join('\n');

    const ok = await notify.kirimKeTelegram(teks);
    if (!ok) console.warn(`[Kabar] bot ${botId} online, kabar Telegram tidak terkirim`);
    return ok;
  } catch (e) {
    console.warn('[Kabar] gagal:', e.message);
    return false;
  }
}

module.exports = { kabar, JEDA_MENIT, JEDA_MS: JEDA_MENIT * 60000, _internal: { putuskan } };
