'use strict';

/**
 * engine/owner.js — daftar owner bot.
 *
 * Kolom bots.owner_number boleh berisi beberapa nomor dipisah koma:
 *   "628111,628222"
 * Nomor pertama = owner utama, sisanya owner tambahan (hak akses sama).
 * Dulu semua plugin membandingkan langsung ke string mentahnya
 * (".replace(/\D/g, '')" pada "628111,628222" menghasilkan "628111628222"
 * yang bukan nomor siapa pun), jadi owner kedua tidak pernah dikenali.
 */

function daftarOwner(botData) {
  const raw = botData && botData.owner_number;
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.replace(/\D/g, ''))
    .filter(Boolean);
}

function ownerUtama(botData) {
  return daftarOwner(botData)[0] || '';
}

function nomorOwner(botData, nomor) {
  const n = String(nomor || '').replace(/\D/g, '');
  return !!n && daftarOwner(botData).includes(n);
}

function daftarOwnerId(botData) {
  const raw = botData && botData.owner_number;
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Owner untuk platform telegram/discord: ID dibandingkan apa adanya. */
function nomorOwnerId(botData, id) {
  const v = String(id ?? '').trim();
  return !!v && daftarOwnerId(botData).includes(v);
}

module.exports = { daftarOwner, ownerUtama, nomorOwner, daftarOwnerId, nomorOwnerId };
