'use strict';

/**
 * engine/kabarOnline.js — kabar "bot online" ke Telegram pemilik platform.
 *
 * WA/TG/DC masing-masing memanggil kabar() saat statusnya jadi connected.
 * Dikirim lewat Bot API Telegram (env TELEGRAM_ALERT_*), bukan WhatsApp, supaya
 * tetap sampai walau semua bot WA sedang putus. Dibatasi 1 kabar / 5 menit per
 * bot agar loop reconnect tidak membanjiri chat.
 */

const { db } = require('./store');
const notify = require('./notify');

const JEDA_MS = 5 * 60 * 1000;
const terakhir = new Map();

function waktuWIB(d = new Date()) {
  try {
    return new Date(d.getTime() + 7 * 3600 * 1000)
      .toISOString().replace('T', ' ').slice(0, 16) + ' WIB';
  } catch {
    return new Date(d).toISOString();
  }
}

async function kabar(botId, { platform = '-', identitas = '' } = {}) {
  try {
    const kunci = String(botId);
    const now = Date.now();
    if (now - (terakhir.get(kunci) || 0) < JEDA_MS) return false;
    terakhir.set(kunci, now);

    const b = await db.bot.ringkas(botId).catch(() => null);
    const u = b && b.user_id ? await db.user.identitas(b.user_id).catch(() => null) : null;

    const label = platform === 'WhatsApp' ? 'Nomor' : 'Username';
    const teks = [
      '🟢 *Bot online*',
      `Bot: ${(b && b.bot_name) || '-'} (id ${botId})`,
      `Platform: ${platform}`,
      `${label}: ${identitas || '-'}`,
      `Pemilik: ${(u && u.username) || '-'}${u && u.phone ? ` / ${u.phone}` : ''}`,
      `Waktu: ${waktuWIB()}`,
    ].join('\n');

    const ok = await notify.kirimKeTelegram(teks);
    if (!ok) console.warn(`[Kabar] bot ${botId} online, kabar Telegram tidak terkirim`);
    return ok;
  } catch (e) {
    console.warn('[Kabar] gagal:', e.message);
    return false;
  }
}

module.exports = { kabar, JEDA_MS };
