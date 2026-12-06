'use strict';

/**
 * engine/limitHarian.js — reset limit harian member tiap 00:00 WIB.
 *
 * Dulu reset ini cuma diklaim di teks `.limit` (plugins/01-info.js) tapi tidak
 * ada job yang menjalankannya, jadi limit member habis permanen sampai owner
 * reset manual. Timer di bawah memeriksa tiap menit: kalau tanggal WIB sudah
 * berganti sejak reset terakhir, semua member terdaftar dikembalikan ke limit
 * paket bot (bots.daily_limit, fallback LIMIT_DEFAULT).
 *
 * Tanggal terakhir disimpan di data/limit-harian.json supaya restart PM2 di
 * tengah hari tidak memberi reset gratis.
 */

const fs = require('fs');
const path = require('path');
const { db } = require('./store');
const { LIMIT_DEFAULT } = require('../config/plan');

const MARKER = path.join(__dirname, '..', 'data', 'limit-harian.json');
const INTERVAL_MS = 60 * 1000;

/** Tanggal kalender WIB (UTC+7) dalam bentuk YYYY-MM-DD. */
function tanggalWIB(d = new Date()) {
  return new Date(d.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function bacaMarker() {
  try {
    return JSON.parse(fs.readFileSync(MARKER, 'utf8')).tanggal || null;
  } catch {
    return null;
  }
}

function tulisMarker(tanggal) {
  try {
    fs.mkdirSync(path.dirname(MARKER), { recursive: true });
    fs.writeFileSync(MARKER, JSON.stringify({ tanggal, updated_at: new Date().toISOString() }));
  } catch { /* disk penuh / read-only: reset tetap jalan, cuma bisa dobel setelah restart */ }
}

/** Satu putaran. Aman dipanggil manual (dipakai uji). */
async function tick() {
  const hari = tanggalWIB();
  if (bacaMarker() === hari) return 0;
  const n = await db.rpg.resetLimitHarian(LIMIT_DEFAULT);
  tulisMarker(hari);
  console.log(`[limit] Reset limit harian ${hari} WIB: ${n} member`);
  return n;
}

/** Pasang timer tetap; kembalikan handle supaya bisa di-clear saat uji. */
function mulai({ intervalMs = INTERVAL_MS } = {}) {
  const h = setInterval(() => { tick().catch((e) => console.error('[limit] reset gagal:', e.message)); }, intervalMs);
  tick().catch((e) => console.error('[limit] reset gagal:', e.message));
  return h;
}

module.exports = { tick, mulai, tanggalWIB, INTERVAL_MS };
