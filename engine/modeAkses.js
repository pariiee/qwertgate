'use strict';

/**
 * engine/modeAkses.js
 * Gate "Mode Akses" per bot: Public / Self.
 *
 * Public (default) : bot membalas siapa saja.
 * Self             : bot HANYA membalas owner bot, developer, dan dirinya sendiri.
 *                    Pesan dari orang lain diabaikan tanpa balasan (termasuk grup).
 *
 * Satu aturan dipakai semua engine (WhatsApp, Telegram, Discord) supaya konsisten.
 * Nilai terbaru dari panel disimpan di cache supaya berlaku tanpa restart bot.
 */

// Developer boleh lebih dari satu: "628xxx,628yyy" (nomor WA).
// Nama env disamakan dengan whatsappEngine (DEV_NUMBERS / DEVELOPER_NUMBERS / DEVELOPER_NUMBER).
const DEV_NUMBERS = new Set(
  String(
    process.env.DEV_NUMBERS ||
    process.env.DEVELOPER_NUMBERS ||
    process.env.DEVELOPER_NUMBER ||
    ''
  )
    .split(',')
    .map((s) => String(s).replace(/\D/g, ''))
    .filter(Boolean)
);

// ID Telegram/Discord developer (opsional, dipisah koma) — DEVELOPER_IDS
const DEV_IDS = new Set(
  String(process.env.DEVELOPER_IDS || '')
    .split(',')
    .map((s) => String(s).trim())
    .filter(Boolean)
);

const cacheMode = new Map();

function hanyaDigit(v) {
  return String(v === null || v === undefined ? '' : v).replace(/\D/g, '');
}

/** Simpan mode terbaru dari panel (dipanggil saat start bot & saat config disimpan). */
function setMode(botId, mode) {
  if (botId === null || botId === undefined) return;
  cacheMode.set(String(botId), mode === 'self' ? 'self' : 'public');
}

function modeBot(botData) {
  const dariCache = cacheMode.get(String(botData?.id));
  return dariCache || (botData?.mode_akses === 'self' ? 'self' : 'public');
}

/**
 * @param {object} botData baris tabel bots (id, mode_akses, owner_number, bot_number)
 * @param {object} opsi    { id, nomor } — id mentah pengirim, nomor = nomor WA pengirim
 * @returns {boolean} true kalau bot boleh membalas
 */
function bolehBalas(botData, { id, nomor } = {}) {
  if (modeBot(botData) !== 'self') return true;

  const idStr = String(id === null || id === undefined ? '' : id);
  const nomorSender = hanyaDigit(nomor || idStr) || hanyaDigit(idStr.split('@')[0]);
  const owner = hanyaDigit(botData?.owner_number);
  const sendiri = hanyaDigit(botData?.bot_number);

  // Owner bot, atau nomor bot itu sendiri.
  if (nomorSender && (nomorSender === owner || nomorSender === sendiri)) return true;

  // Developer: cocok lewat ID (Telegram/Discord) atau nomor (WhatsApp).
  // Jangan digerbangi `idStr` — engine WA bisa cuma kirim nomor.
  if (DEV_IDS.has(idStr) || DEV_NUMBERS.has(nomorSender)) return true;

  return false;
}

module.exports = { bolehBalas, setMode, modeBot, DEV_NUMBERS, DEV_IDS, hanyaDigit };
