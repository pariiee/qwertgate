'use strict';

/**
 * config/plan.js — aturan role & paket (murni, tanpa DB).
 *
 * Role internal: `user` | `premium` | `kawula`
 *   - `kawula` = admin tertinggi. Namanya sengaja tidak umum (bukan admin/root/
 *     superadmin) supaya menebak role dari luar tidak ada gunanya.
 *   - `premium` bukan kolom terpisah: dia turunan dari langganan yang masih
 *     berlaku. Langganan lewat = otomatis balik `user`, tanpa cron pembersih.
 *
 * Akun gratis TIDAK dapat slot bot. Slot cuma datang dari Trial atau paket
 * berbayar — karena itu `slotsOf` mengembalikan 0 kalau langganan tidak aktif.
 *
 * Yang membedakan paket BUKAN jumlah slot: semua paket berbayar dapat 1 slot
 * bot. Yang dijual adalah MASA AKTIF (`days`), KUOTA PESAN (`daily_limit` +
 * `receive_limit`), dan JUMLAH OWNER NUMBER (`owner_max`). Bayar lebih mahal =
 * bot hidup lebih lama, kuota lebih besar, owner number lebih banyak.
 *
 * FITUR/COMMAND TIDAK DIJUAL — semua command terbuka untuk semua paket.
 *
 * Harga & benefit tiap paket tinggal di pricingStore (bisa diubah admin).
 */

const { ADMIN_ROLE, SUBADMIN_ROLE } = require('./roles');

// Trial sekali per akun. Bukan paket berbayar — cuma `plan_expired_at` yang
// digeser ke depan, lalu tidak bisa diulang (lihat `trial_used_at`).
// Trial juga dapat jatah fitur — kalau cuma perintah inti, orang nggak akan
// tahu botnya bisa apa dan nggak ada alasan lanjut bayar.
const TRIAL = {
  id: 'trial', name: 'Trial', days: 7, slots: 1, daily_limit: 20, once: true,
  owner_max: 1, receive_limit: 5000,
};

// Slot Bot yang dijual.
const DEFAULT_PLANS = [
  { id: 'user',    name: 'Gratis',     price: 0,     slots: 0, days: 0,   daily_limit: 10,  owner_max: 0, receive_limit: 0 },
  { id: 'basic',   name: 'Basic',      price: 10000, slots: 1, days: 30,  daily_limit: 100, owner_max: 2, receive_limit: 15000 },
  { id: 'juragan', name: 'Juragan',    price: 25000, slots: 3, days: 30,  daily_limit: 200, owner_max: 5, receive_limit: 50000 },
  { id: 'sultan',  name: 'Sultan',     price: 50000, slots: 6, days: 30, daily_limit: 500, owner_max: 10, receive_limit: 150000 },
];

// Dipakai kalau paket dari tabel `settings` tidak ketemu (mis. id paket lama).
const SLOT_DEFAULT = { user: 0, basic: 1, juragan: 3, sultan: 6, premium: 1, ultra: 1, trial: 1 };
const LIMIT_DEFAULT = 20;

/** Langganan user masih berlaku? */
const aktif = (u) => !!u?.plan_expired_at && new Date(u.plan_expired_at) > new Date();

/**
 * Trial sudah diklaim tapi BOT PERTAMA belum dibuat — masa aktifnya belum mulai
 * (lihat klaimTrial: `plan_expired_at` dibiarkan NULL). Ini bukan langganan
 * aktif, tapi user tetap harus bisa memakai 1 slot trial-nya.
 */
const trialMenunggu = (u) =>
  !!u &&
  u.plan === TRIAL.id &&
  !!u.trial_used_at &&
  !u.plan_expired_at && // belum pernah dijalankan (bukan trial yang sudah lewat)
  !aktif(u);

/** Berhak memakai slot & fitur paket: langganan aktif, atau trial menunggu. */
const berhak = (u) => aktif(u) || trialMenunggu(u);

/** Cari paket berdasarkan id, termasuk Trial. `plans` dari pricingStore. */
function paketOf(planId, plans) {
  return [...(plans || DEFAULT_PLANS), TRIAL].find((p) => p.id === planId) || null;
}

/**
 * Slot maksimum user. Admin tanpa batas; langganan lewat/habis = 0.
 * Paket datang dari pricingStore (tabel `settings`) — di-pass sebagai argumen
 * supaya file ini tetap tanpa DB dan tidak ada lingkaran require.
 */
function slotsOf(user, plans) {
  if (!user) return 0;
  if ([ADMIN_ROLE, SUBADMIN_ROLE].includes(user.role)) return 999;
  // Trial sudah diklaim, bot pertama belum dibuat: masa aktif belum mulai,
  // tapi slot harus tetap bisa dipakai. Kalau tidak, user dapat "Trial aktif"
  // yang tidak bisa dipakai membuat bot sama sekali.
  if (trialMenunggu(user)) return Number(user.plan_slots) || TRIAL.slots;
  // Langganan habis = 0 slot, titik. Dicek DULU sebelum `plan_slots`, karena
  // sisa nilai trial/paket lama masih nempel di kolom itu — kalau urutannya
  // kebalik, slot gratis jalan terus walau masa aktifnya sudah lewat.
  if (!aktif(user)) return 0;
  // `plan_slots` = jatah khusus yang diisi admin, menang atas jatah paket.
  if (user.plan_slots != null) return Number(user.plan_slots);
  const p = paketOf(user.plan, plans);
  return p ? p.slots : (SLOT_DEFAULT[user.plan] ?? 0);
}

/**
 * Kuota pesan bot = kuota paket PEMILIK, dan `bots.daily_limit` cuma bisa
 * menurunkannya, tidak menaikkan. Kalau kolom bot menang, kuota paket bisa
 * dilewati sendiri oleh pemilik — benefit yang dijual jadi tidak ada artinya.
 */
function kuotaBot(pemilik, bot, plans) {
  if (pemilik && [ADMIN_ROLE, SUBADMIN_ROLE].includes(pemilik.role)) return 99999;
  if (!pemilik || !berhak(pemilik)) return 0;
  const p = paketOf(pemilik.plan, plans);
  const langit = p?.daily_limit || LIMIT_DEFAULT;
  const sendiri = Number(bot?.daily_limit);
  return sendiri > 0 ? Math.min(sendiri, langit) : langit;
}

/** Batas jumlah nomor owner (owner number) yang boleh dipakai user. */
function ownerMax(pemilik, plans) {
  if (pemilik && [ADMIN_ROLE, SUBADMIN_ROLE].includes(pemilik.role)) return 999;
  if (!pemilik || !berhak(pemilik)) return 0;
  const dariPaket = Number(paketOf(pemilik.plan, plans)?.owner_max) || 0;
  const ekstra = Number(pemilik.extra_owners) || 0;
  return dariPaket + ekstra;
}

/** Batas TOTAL pesan yang boleh diterima bot (received limit, seumur paket). */
function receiveLimit(pemilik, plans) {
  // 0 = tidak dibatasi (engine cek `receive_limit > 0`). Admin juga 0, bukan
  // Infinity — nilainya disimpan ke kolom INT, dan Infinity bikin INSERT gagal.
  if (pemilik && [ADMIN_ROLE, SUBADMIN_ROLE].includes(pemilik.role)) return 0;
  if (!pemilik || !berhak(pemilik)) return 0;
  const dariPaket = Number(paketOf(pemilik.plan, plans)?.receive_limit) || 0;
  const ekstra = Number(pemilik.extra_quota) || 0;
  return dariPaket + ekstra;
}

/** Role efektif: admin menang, lalu cek langganan aktif. */
function roleOf(user) {
  if (!user) return 'user';
  if (user.role === ADMIN_ROLE) return ADMIN_ROLE;
  if (user.role === SUBADMIN_ROLE) return SUBADMIN_ROLE;
  return aktif(user) && user.plan && user.plan !== 'user' ? 'premium' : 'user';
}

module.exports = {
  ADMIN_ROLE, SUBADMIN_ROLE, TRIAL, DEFAULT_PLANS, SLOT_DEFAULT, LIMIT_DEFAULT,
  aktif, trialMenunggu, berhak, roleOf, slotsOf, paketOf, kuotaBot, ownerMax, receiveLimit,
};
