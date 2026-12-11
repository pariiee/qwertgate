'use strict';

/**
 * engine/karakter.js — data & helper karakter SuperSus.
 *
 * Karakter dibeli pakai Money di toko khusus (`.karakter`), tidak masuk
 * STORE_ITEMS RPG supaya `.store` bawaan tidak jadi panjang.
 *
 * Efek karakter cuma 4 jenis, semuanya adil & tidak merusak jalannya game:
 *   tameng : 1 = tahan 1x serangan malam (sekali pakai)
 *   kebal  : 1 = lolos 1x dari eliminasi voting (sekali pakai)
 *   suara  : 2 = bobot vote dihitung 2
 *   intel  : true = kalau jadi Detektif, hasil cek peran persis (bukan cuma sisi)
 */

const KARAKTER = [
  // ── Elite 2jt – 3,9jt ──────────────────────────────────────────────────
  { id: 'k01', nama: 'Pendekar Senja',   harga: 2000000,  rarity: 'Elite', emoji: '🗡️', efek: { tameng: 1 },  desc: 'Tahan 1x serangan malam' },
  { id: 'k02', nama: 'Penjaga Malam',    harga: 2250000,  rarity: 'Elite', emoji: '🛡️', efek: { tameng: 1 },  desc: 'Tahan 1x serangan malam' },
  { id: 'k03', nama: 'Juru Bicara',      harga: 2500000,  rarity: 'Elite', emoji: '📢', efek: { suara: 2 },   desc: 'Bobot vote dihitung 2' },
  { id: 'k04', nama: 'Mata Elang',       harga: 2750000,  rarity: 'Elite', emoji: '🦅', efek: { intel: true }, desc: 'Cek Detektif menembus sampai peran' },
  { id: 'k05', nama: 'Dalang Topeng',    harga: 3000000,  rarity: 'Elite', emoji: '🎭', efek: { kebal: 1 },   desc: 'Lolos 1x dari eliminasi voting' },
  { id: 'k06', nama: 'Perawat Bayangan', harga: 3250000,  rarity: 'Elite', emoji: '💉', efek: { tameng: 1 },  desc: 'Tahan 1x serangan malam' },
  { id: 'k07', nama: 'Pendengar Sunyi',  harga: 3500000,  rarity: 'Elite', emoji: '👂', efek: { intel: true }, desc: 'Cek Detektif menembus sampai peran' },
  { id: 'k08', nama: 'Penembak Jitu',    harga: 3750000,  rarity: 'Elite', emoji: '🎯', efek: { suara: 2 },   desc: 'Bobot vote dihitung 2' },

  // ── Rare 4jt – 7,9jt ──────────────────────────────────────────────────
  { id: 'k09', nama: 'Arsitek Malam',    harga: 4000000,  rarity: 'Rare', emoji: '🏗️', efek: { tameng: 1, suara: 2 }, desc: 'Tahan 1x serangan + bobot vote 2' },
  { id: 'k10', nama: 'Hakim Jalanan',    harga: 4500000,  rarity: 'Rare', emoji: '⚖️', efek: { kebal: 1, suara: 2 },   desc: 'Lolos 1x voting + bobot vote 2' },
  { id: 'k11', nama: 'Pengintai',        harga: 5000000,  rarity: 'Rare', emoji: '🔭', efek: { intel: true, tameng: 1 }, desc: 'Cek peran persis + tahan 1x serangan' },
  { id: 'k12', nama: 'Tabib Rimba',      harga: 5500000,  rarity: 'Rare', emoji: '🌿', efek: { tameng: 1, kebal: 1 }, desc: 'Tahan 1x serangan + lolos 1x voting' },
  { id: 'k13', nama: 'Kapten Kapal',     harga: 6000000,  rarity: 'Rare', emoji: '⚓', efek: { suara: 2, kebal: 1 },  desc: 'Bobot vote 2 + lolos 1x voting' },
  { id: 'k14', nama: 'Pemburu Bayaran',  harga: 6500000,  rarity: 'Rare', emoji: '🪤', efek: { intel: true, suara: 2 }, desc: 'Cek peran persis + bobot vote 2' },
  { id: 'k15', nama: 'Penjaga Gerbang',  harga: 7000000,  rarity: 'Rare', emoji: '🚪', efek: { tameng: 2 },          desc: 'Tahan 2x serangan malam' },
  { id: 'k16', nama: 'Wartawan Gelap',   harga: 7500000,  rarity: 'Rare', emoji: '📰', efek: { intel: true, kebal: 1 }, desc: 'Cek peran persis + lolos 1x voting' },

  // ── Epik 8jt – 14,9jt ─────────────────────────────────────────────────
  { id: 'k17', nama: 'Naga Purba',       harga: 8000000,  rarity: 'Epik', emoji: '🐉', efek: { tameng: 2, suara: 2 },  desc: 'Tahan 2x serangan + bobot vote 2' },
  { id: 'k18', nama: 'Bayangan Merah',   harga: 9000000,  rarity: 'Epik', emoji: '🩸', efek: { kebal: 1, suara: 2 },    desc: 'Lolos 1x voting + bobot vote 2' },
  { id: 'k19', nama: 'Orakel Kota',      harga: 10000000, rarity: 'Epik', emoji: '🔮', efek: { intel: true, tameng: 1, suara: 2 }, desc: 'Cek peran persis + tahan 1x + vote 2' },
  { id: 'k20', nama: 'Raja Rimba',       harga: 12000000, rarity: 'Epik', emoji: '👑', efek: { tameng: 2, kebal: 1 },   desc: 'Tahan 2x serangan + lolos 1x voting' },
  { id: 'k21', nama: 'Jenderal Bayangan', harga: 14000000, rarity: 'Epik', emoji: '🎖️', efek: { tameng: 1, kebal: 1, suara: 2 }, desc: 'Tahan 1x + lolos 1x voting + vote 2' },

  // ── Legenda 15jt – 30jt ───────────────────────────────────────────────
  { id: 'k22', nama: 'Legenda Senja',    harga: 15000000, rarity: 'Legenda', emoji: '🌇', efek: { tameng: 2, kebal: 1 },              desc: 'Tahan 2x serangan + lolos 1x voting' },
  { id: 'k23', nama: 'Sang Wasit',       harga: 20000000, rarity: 'Legenda', emoji: '🏅', efek: { intel: true, kebal: 1, suara: 2 },     desc: 'Cek peran persis + lolos 1x voting + vote 2' },
  { id: 'k24', nama: 'Dewa Malam',       harga: 30000000, rarity: 'Legenda', emoji: '🌑', efek: { tameng: 2, kebal: 1, suara: 2, intel: true }, desc: 'Semua efek: tahan 2x, lolos 1x voting, vote 2, cek peran persis' },
];

const KEY_KARAKTER = 'karakter';   // { beli: ['k01',...], aktif: 'k01' }

const byId = new Map(KARAKTER.map((k) => [k.id, k]));
/** Cari karakter dari id (`k01`) atau nama (`pendekar senja`). */
function cariKarakter(teks) {
  const t = String(teks || '').trim().toLowerCase();
  if (!t) return null;
  if (byId.has(t)) return byId.get(t);
  const angka = parseInt(t, 10);
  if (!Number.isNaN(angka) && KARAKTER[angka - 1]) return KARAKTER[angka - 1];
  return KARAKTER.find((k) => k.nama.toLowerCase() === t)
      || KARAKTER.find((k) => k.nama.toLowerCase().replace(/\s+/g, '') === t.replace(/\s+/g, ''))
      || KARAKTER.find((k) => k.nama.toLowerCase().includes(t) && t.length >= 4)
      || null;
}

function bacaData(member) {
  try {
    const raw = member?.hewan_json;
    if (!raw) return {};
    // Driver bisa balikin objek langsung (kolom *_json sudah di-parse) atau
    // string JSON mentah. Dua-duanya harus diterima, kalau tidak semua
    // read-modify-write JSON (termasuk toko karakter) bacaannya kosong.
    const d = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return {};
    return JSON.parse(JSON.stringify(d));
  } catch { return {}; }
}

function bacaKarakter(member) {
  const d = bacaData(member);
  const raw = d[KEY_KARAKTER];
  const beli = Array.isArray(raw?.beli) ? raw.beli.filter((x) => byId.has(String(x))) : [];
  const aktif = byId.has(String(raw?.aktif)) ? String(raw.aktif) : null;
  return { beli, aktif };
}

/** Efek gameplay dari karakter yang sedang dipakai (kosong kalau tidak ada). */
function efekAktif(member) {
  const { aktif } = bacaKarakter(member);
  const k = aktif ? byId.get(aktif) : null;
  const e = k?.efek || {};
  return {
    nama: k ? k.nama : null,
    emoji: k?.emoji || '',
    tameng: Number(e.tameng) || 0,
    kebal: Number(e.kebal) || 0,
    suara: Math.max(1, Number(e.suara) || 1),
    intel: !!e.intel,
  };
}

/** Tulis daftar beli / karakter aktif ke hewan_json. */
function tulisKarakter(member, { beli, aktif } = {}) {
  const d = bacaData(member);
  const lama = d[KEY_KARAKTER] || {};
  const baru = {
    beli: Array.isArray(beli) ? beli : (Array.isArray(lama.beli) ? lama.beli : []),
    aktif: aktif !== undefined ? aktif : (lama.aktif || null),
  };
  d[KEY_KARAKTER] = baru;
  return JSON.stringify(d);
}

module.exports = {
  KARAKTER, KEY_KARAKTER, cariKarakter, bacaKarakter, efekAktif, tulisKarakter,
};
