'use strict';

/**
 * plugins/03-fun-rpg.js
 * Commands: profil, jodoh, suitpvp,
 *           mulaigiveaway, ikut, rollgiveaway, cekgiveaway, cekmenang, hapusgiveaway,
 *           rpg, daily, store, beli, inventory, pakai, topkoin
 */

const { rapikanError } = require('../../engine/pesanError');
const crypto = require('crypto');
const { db }   = require('../../engine/store');
const mess = require('../../config/mess');
const { isJlidUser, isLid, toPn, lidToPn, participantJids } = require('../../engine/jid');

// ─── In-memory stores ────────────────────────────────────────────────────────
const tembakStore    = new Map(); // sender -> target jid
const giveawayStore  = new Map(); // groupJid -> { title, prize, host, participants: Set }
const suitGames      = new Map(); // roomId -> room object
const tictactoeGames = new Map(); // roomId -> game object
const dungeonRooms   = new Map(); // roomId -> dungeon room object
const koboyStore     = new Map(); // sender -> { penjahat, botId, expires }
const airdropStore   = new Map(); // sender -> { angka, botId, expires }

const DAILY_COOLDOWN  = 86400 * 1000;
const DAILY_REWARD    = 500;
const KERJA_COOLDOWN  = 3600 * 1000;       // 1 jam
const MANCING_COOLDOWN = 30 * 60 * 1000;  // 30 menit

const IKAN_TABLE = [
  { nama: 'Ikan Mas',       tier: 'Kecil',  min: 30,   max: 80,   emoji: '🐟', xp: 3  },
  { nama: 'Ikan Lele',      tier: 'Kecil',  min: 40,   max: 100,  emoji: '🐟', xp: 3  },
  { nama: 'Ikan Nila',      tier: 'Sedang', min: 100,  max: 200,  emoji: '🐠', xp: 6  },
  { nama: 'Ikan Gurame',    tier: 'Sedang', min: 150,  max: 280,  emoji: '🐠', xp: 7  },
  { nama: 'Ikan Tuna',      tier: 'Besar',  min: 300,  max: 500,  emoji: '🐡', xp: 12 },
  { nama: 'Ikan Salmon',    tier: 'Besar',  min: 350,  max: 600,  emoji: '🐡', xp: 13 },
  { nama: 'Ikan Arwana',    tier: 'Langka', min: 800,  max: 1500, emoji: '🦈', xp: 25 },
  { nama: 'Ikan Duyung',    tier: 'Langka', min: 1000, max: 2000, emoji: '🧜', xp: 30 },
  { nama: 'Sampah Plastik', tier: 'Sampah', min: 0,    max: 5,    emoji: '🗑️', xp: 0  },
];

// Bobot kemunculan berdasarkan tier
const IKAN_WEIGHTS = { Kecil: 40, Sedang: 30, Besar: 15, Langka: 5, Sampah: 10 };

const SUIT_WIN_MAP  = { batu: 'gunting', gunting: 'kertas', kertas: 'batu' };

const STORE_ITEMS = [
  { id: 1,  name: 'Pedang Kayu',   price: 200,   type: 'weapon', lv: 1, effect: '+5 ATK' },
  { id: 2,  name: 'Tameng Besi',   price: 350,   type: 'armor',  lv: 1, effect: '+4 DEF' },
  { id: 3,  name: 'Ramuan Health', price: 150,   type: 'potion', effect: '+50 Health' },
  { id: 4,  name: 'Buku Sihir',    price: 500,   type: 'magic',  effect: '+20 MP' },
  { id: 5,  name: 'Kunci Emas',    price: 1000,  type: 'special',effect: 'Buka kotak misteri' },
  { id: 6,  name: 'Pedang Besi',   price: 2500,  type: 'weapon', lv: 2, effect: '+10 ATK' },
  { id: 7,  name: 'Tameng Baja',   price: 3000,  type: 'armor',  lv: 2, effect: '+8 DEF' },
  { id: 8,  name: 'Pedang Baja',   price: 12000, type: 'weapon', lv: 3, effect: '+15 ATK' },
  { id: 9,  name: 'Tameng Titan',  price: 15000, type: 'armor',  lv: 3, effect: '+12 DEF' },
  { id: 10, name: 'Pedang Naga',   price: 60000, type: 'weapon', lv: 4, effect: '+20 ATK' },
  { id: 11, name: 'Tameng Naga',   price: 75000, type: 'armor',  lv: 4, effect: '+16 DEF' },
  // Minuman: satu-satunya cara beli energi pakai Money (regen tetap 1 poin / 2 menit).
  { id: 12, name: 'Kopi',           price: 250,   type: 'drink',  energi: 10, effect: '+10 Energi' },
  { id: 13, name: 'Susu Segar',     price: 600,   type: 'drink',  energi: 25, effect: '+25 Energi' },
  { id: 14, name: 'Minuman Energi', price: 1200,  type: 'drink',  energi: 50, effect: '+50 Energi' },
  // ── Senjata per kelas ─────────────────────────────────────────────────────
  // Level boleh sama antar kelas: gear yang kepasang nyimpen id itemnya,
  // jadi bisa ganti gaya bertarung tanpa turun level.
  { id: 15, name: 'Pedang Excalibur',    price: 180000,  type: 'weapon', lv: 5, kelas: 'fighter', effect: '+25 ATK' },
  { id: 16, name: 'Tongkat Merlin',      price: 180000,  type: 'weapon', lv: 5, kelas: 'sihir',   effect: '+25 ATK' },
  { id: 17, name: 'Buku Doa Suci',       price: 180000,  type: 'weapon', lv: 5, kelas: 'support', effect: '+25 ATK' },
  { id: 18, name: 'Pedang Titan',        price: 500000,  type: 'weapon', lv: 6, kelas: 'fighter', effect: '+32 ATK' },
  { id: 19, name: 'Tongkat Naga Api',    price: 500000,  type: 'weapon', lv: 6, kelas: 'sihir',   effect: '+32 ATK' },
  { id: 20, name: 'Buku Heal Agung',     price: 500000,  type: 'weapon', lv: 6, kelas: 'support', effect: '+32 ATK' },
  { id: 21, name: 'Pedang Dewa',         price: 1500000, type: 'weapon', lv: 7, kelas: 'fighter', effect: '+42 ATK' },
  { id: 22, name: 'Tongkat Zeus',        price: 1500000, type: 'weapon', lv: 7, kelas: 'sihir',   effect: '+42 ATK' },
  { id: 23, name: 'Buku Dewa Penyembuh', price: 1500000, type: 'weapon', lv: 7, kelas: 'support', effect: '+42 ATK' },
  // ── Jubah (slot armor) ────────────────────────────────────────────────────
  { id: 24, name: 'Jubah Pengelana',     price: 180000,  type: 'armor',  lv: 5, effect: '+20 DEF' },
  { id: 25, name: 'Jubah Sihir',         price: 500000,  type: 'armor',  lv: 6, effect: '+26 DEF' },
  { id: 26, name: 'Jubah Naga Suci',     price: 1500000, type: 'armor',  lv: 7, effect: '+34 DEF' },
];

// ─── Bahan mentah, craft, skill, penjara ─────────────────────────────────────
// Semua state baru (bahan, cooldown, skill, penjara) nempel di hewan_json yang
// UDAH ADA — jadi nol kolom DB baru. Kuncinya di bawah ini.
const KEY_BAHAN = 'bahan';   // { Batu: 3, Besi: 1, ... }
const KEY_CD    = 'cd';      // { tambang: <epoch ms boleh lagi>, copet: ..., ... }
const KEY_SKILL = 'skill';   // { atk, def, spd, hp }
const KEY_JAIL  = 'jail';    // <epoch ms bebas>, 0/kosong = bebas

/** Pilih acak berbobot dari list item yang punya `.w`. */
function pilihBobot(list) {
  const total = list.reduce((a, b) => a + (Number(b.w) || 0), 0);
  let r = Math.random() * total;
  for (const it of list) { r -= Number(it.w) || 0; if (r <= 0) return it; }
  return list[0];
}

// 3 spot grind bahan. Bedanya cuma tabelnya.
const SPOT_BAHAN = {
  tambang: { nama: '⛏️ Tambang', biaya: 20, xp: 8,
    isi: [ { n: 'Batu',    w: 45, min: 1, max: 5 },
           { n: 'Besi',    w: 30, min: 1, max: 3 },
           { n: 'Emas',    w: 18, min: 1, max: 2 },
           { n: 'Berlian', w: 7,  min: 1, max: 1 } ] },
  kebon:   { nama: '🌾 Kebon',   biaya: 15, xp: 6,
    isi: [ { n: 'Padi',   w: 40, min: 2, max: 6 },
           { n: 'Jagung', w: 35, min: 1, max: 5 },
           { n: 'Cabai',  w: 20, min: 1, max: 3 },
           { n: 'Tebu',   w: 5,  min: 1, max: 2 } ] },
  tebang:  { nama: '🪓 Tebang',  biaya: 15, xp: 6,
    isi: [ { n: 'Kayu',   w: 50, min: 2, max: 7 },
           { n: 'Bambu',  w: 35, min: 1, max: 5 },
           { n: 'Rotan',  w: 15, min: 1, max: 3 } ] },
};
const SPOT_COOLDOWN = 15 * 60 * 1000;

// Kejahatan: hadiah gede, tapi ada peluang gagal → hukuman (menit) di penjara.
const KEJAHATAN = {
  copet:  { nama: '🥷 *C O P E T*',  biaya: 10, min: 50,   max: 400,  gagal: 0.45, hukuman: 5,  cooldown: 20 * 60 * 1000 },
  maling: { nama: '🕵️ *M A L I N G*', biaya: 20, min: 200,  max: 1500, gagal: 0.50, hukuman: 10, cooldown: 45 * 60 * 1000 },
  rampok: { nama: '🔫 *R A M P O K*', biaya: 35, min: 800,  max: 5000, gagal: 0.55, hukuman: 20, cooldown: 2 * 60 * 60 * 1000 },
};

// Command yang diblokir waktu lagi di penjara (yang ngasih duit/bahan).
// Sisanya (profil, inventory, money, beli, repair, bebaskan) tetap jalan.
const CMD_RISIKO = new Set([
  'kerja', 'gajian', 'mancing', 'berburu', 'dungeon', 'adventure',
  'tambang', 'kebon', 'tebang', 'copet', 'maling', 'rampok',
  'bertarung', 'transfer', 'gacha', 'slot', 'coinflip', 'taruhan',
]);

// Resep craft: id = nomor item di STORE_ITEMS, bahan = { nama: jumlah }.
// Urut dari murah ke mahal biar `.craft` enak dibaca.
const RESEP = [
  { id: 1,  bahan: { Kayu: 3 } },
  { id: 3,  bahan: { Cabai: 2, Padi: 1 } },
  { id: 2,  bahan: { Besi: 2, Kayu: 2 } },
  { id: 6,  bahan: { Besi: 4, Batu: 3, Kayu: 2 } },
  { id: 7,  bahan: { Besi: 5, Batu: 4 } },
  { id: 4,  bahan: { Tebu: 3, Padi: 2 } },
  { id: 8,  bahan: { Besi: 8, Emas: 3, Rotan: 2 } },
  { id: 9,  bahan: { Besi: 10, Batu: 8, Bambu: 3 } },
  { id: 5,  bahan: { Emas: 5, Berlian: 1 } },
  { id: 10, bahan: { Berlian: 3, Emas: 10, Rotan: 5 } },
  { id: 11, bahan: { Berlian: 4, Emas: 12, Bambu: 5 } },
];

// Skill: 4 stat, beli pakai Money. Harga naik tiap level.
const SKILL_NAMA = { atk: '⚔️ Attack', def: '🛡️ Defense', spd: '💨 Speed', hp: '❤️ Health' };
const SKILL_MAKS = 100;
const biayaSkill = (lv) => 200 * (Number(lv) + 1);

/**
 * Hitung berapa level skill yang kebeli sekaligus.
 * Biaya naik tiap level, jadi dihitung satu-satu sampai uang habis / mentok maks.
 *   hitungBeliSkill(0, 10, 4400) → { target: 10, dapat: 4, biaya: 4400 }
 */
function hitungBeliSkill(lvAwal, jumlahMinta, uang) {
  const lv     = Math.max(0, Number(lvAwal) || 0);
  const target = Math.min(Math.max(1, Number(jumlahMinta) || 1), Math.max(0, SKILL_MAKS - lv));
  let biaya = 0, dapat = 0;
  for (let i = 0; i < target; i++) {
    const h = biayaSkill(lv + i);
    if (biaya + h > (Number(uang) || 0)) break;
    biaya += h; dapat++;
  }
  return { target, dapat, biaya };
}

// STORE_ITEMS nggak punya field emoji — ambil dari tipe-nya.
const EMOJI_ITEM = { weapon: '🗡️', armor: '🛡️', potion: '🧪', magic: '📕', special: '🔑', drink: '🥤' };
const emojiItem  = (it) => EMOJI_ITEM[(it || {}).type] || '📦';

// ─── Energi ──────────────────────────────────────────────────────────────────
// Energi = ongkos aktivitas grind. Regen otomatis, jadi nggak butuh `.tidur`.
const ENERGI_MAKS       = 100;
const ENERGI_REGEN_MENIT = 2;   // 1 poin / 2 menit

// regen cuma jalan saat ada command. Kalau nanti butuh energi "live",
// panggil energiSekarang() juga di `.profil`/`.rpg` (udah aman, cuma baca).
/** Nilai energi terkini (udah dihitung regen-nya) — TANPA nulis DB. */
function energiSekarang(member) {
  const menit = Math.max(0, (Date.now() - toEpochMs(member.last_energi)) / 60000);
  const naik  = Math.floor(menit / ENERGI_REGEN_MENIT);
  // Belum pernah ada jam regen (user lama) → anggap full, jangan hukum user lama.
  if (!member.last_energi) return ENERGI_MAKS;
  return Math.min(ENERGI_MAKS, (Number(member.energi) || 0) + naik);
}

/**
 * Gerbang energi: regen dulu, cek cukup, baru tulis DB sekali.
 * Return { ok, energi } — kalau ok:false, DB nggak disentuh.
 */
async function pakaiEnergi(botId, jid, member, biaya) {
  const energi = energiSekarang(member);
  if (energi < biaya) return { ok: false, energi, biaya };
  await updateMember(botId, jid, {
    energi: energi - biaya,
    last_energi: new Date().toISOString().slice(0, 19).replace('T', ' '),
    // read-modify-write, bukan `energi = energi - ?`. Dua command
    // barengan bisa bikin 1 poin hilang — nggak masalah buat RPG chat.
  });
  return { ok: true, energi: energi - biaya, biaya };
}

/** Pesan seragam kalau energi kurang. */
function pesanEnergiKurang(energi, biaya) {
  const kurang = biaya - energi;
  const menit  = Math.ceil(kurang * ENERGI_REGEN_MENIT);
  return (
    `😴 *Energi kamu cuma ${energi}/${ENERGI_MAKS}* — butuh *${biaya}*.\n\n` +
    `Istirahat *${menit} menit* biar pulih ${kurang} poin.`
  );
}

/** Bar energi buat profil. */
function barEnergi(energi) {
  const isi = Math.round((energi / ENERGI_MAKS) * 10);
  return `${'█'.repeat(isi)}${'░'.repeat(10 - isi)} ${energi}/${ENERGI_MAKS}`;
}

// ─── Gear ────────────────────────────────────────────────────────────────────
const DUR_MAKS   = 100;
const BIAYA_REPAIR = 0.10;   // 10% harga item

/** Harga item store dengan type & lv tertentu — buat hitung biaya repair. */
function hargaGear(type, lv, itemId) {
  const id = Number(itemId) || 0;
  const item = (id > 0 ? STORE_ITEMS.find(i => i.id === id) : null)
    || STORE_ITEMS.find(i => i.type === type && i.lv === Number(lv));
  return item ? item.price : 0;
}

/** Biaya repair gear di level tertentu. 0 = nggak ada gear / level nggak dikenal. */
function biayaRepair(type, lv, itemId) {
  return Math.ceil(hargaGear(type, lv, itemId) * BIAYA_REPAIR);
}

/**
 * Baca argumen `.atm` / `.bank` jadi satu aksi. Pure — nggak nyentuh DB.
 *   []                    → { aksi: 'info' }
 *   ['100']               → { aksi: 'setor', jumlah: 100 }      (angka polos)
 *   ['all'] / ['semua']   → { aksi: 'setor', semua: true }
 *   ['simpan','100']      → { aksi: 'setor', jumlah: 100 }
 *   ['pull','100']        → { aksi: 'tarik', jumlah: 100 }
 *   ['pull','all']        → { aksi: 'tarik', semua: true }
 *   ngawur                → { aksi: 'bantuan' }
 */
function bacaAtm(args) {
  const a = (args[0] || '').toLowerCase();
  const b = (args[1] || '').toLowerCase();
  const semuaKata = w => w === 'all' || w === 'semua';

  if (!a || a === 'info' || a === 'saldo') return { aksi: 'info' };
  if (a === 'pull' || a === 'tarik' || a === 'ambil') {
    return semuaKata(b) ? { aksi: 'tarik', semua: true }
                        : { aksi: 'tarik', jumlah: parseInt(b, 10) };
  }
  // angka polos = setor. `.atm 100`
  if (/^\d+$/.test(a)) return { aksi: 'setor', jumlah: parseInt(a, 10) };
  if (semuaKata(a)) return { aksi: 'setor', semua: true };
  if (a === 'simpan' || a === 'setor' || a === 'taro') {
    return semuaKata(b) ? { aksi: 'setor', semua: true }
                        : { aksi: 'setor', jumlah: parseInt(b, 10) };
  }
  return { aksi: 'bantuan' };
}

// ─── Gear terpasang ──────────────────────────────────────────────────────────
// Level + durability disimpan di hewan_json.gear, bukan kolom baru.
// kalau nanti gear perlu query lintas-user (mis. "siapa paling banyak
// pedang naga"), pindah ke tabel `rpg_gear` (bot_id, jid, slot, lv, dur).

/** Level gear terpasang. 0 = belum punya. */
function gearLevel(member, slot) {
  const g = bacaGear(member)[slot];
  return g ? (Number(g.lv) || 0) : 0;
}

/** Durability gear terpasang. */
function gearDur(member, slot) {
  const g = bacaGear(member)[slot];
  return g ? (Number(g.dur) || 0) : 0;
}

/** Gear cuma nambah ATK/DEF kalau ada level DAN durability-nya belum habis. */
function gearAktif(member, slot) {
  return gearLevel(member, slot) > 0 && gearDur(member, slot) > 0;
}

/** Pasang/naikkan gear — mutasi objek `data` (hasil bacaJson). */
function pasangGear(data, slot, lv, dur, itemId) {
  const d    = Math.min(DUR_MAKS, Math.max(0, Number(dur) || 0));
  const lama = (data[KEY_GEAR] || {})[slot] || {};
  const id   = itemId != null ? (Number(itemId) || 0) : (Number(lama.it) || 0);
  const isi  = { lv: Number(lv) || 0, dur: d };
  if (id > 0) isi.it = id;
  data[KEY_GEAR] = { ...(data[KEY_GEAR] || {}), [slot]: isi };
}

/** Item gear yang sedang kepasang (null kalau belum punya / item lama tanpa id). */
function gearItem(member, slot) {
  const g = bacaGear(member)[slot];
  if (!g) return null;
  const id = Number(g.it) || 0;
  if (id > 0) return STORE_ITEMS.find(i => i.id === id) || null;
  return STORE_ITEMS.find(i => i.type === slot && i.lv === Number(g.lv)) || null;
}

/** Kurangi durability gear. Return dur baru (0 kalau udah habis/nggak ada gear). */
function kurangiDur(data, slot, kurang) {
  const g = (data[KEY_GEAR] || {})[slot];
  if (!g) return 0;
  const dur = Math.max(0, (Number(g.dur) || 0) - kurang);
  pasangGear(data, slot, g.lv, dur);
  return dur;
}

/** Teks gear buat profil/inventory. */
function statGear(member, slot) {
  const lv = gearLevel(member, slot);
  if (lv < 1) return 'Belum punya';
  const dur  = gearDur(member, slot);
  const it   = gearItem(member, slot);
  const nama = it ? it.name : (slot === 'weapon' ? 'Senjata' : 'Armor');
  return dur > 0 ? `${nama} Lv.${lv} (dur ${dur}%)` : `${nama} Lv.${lv} — 💥 RUSAK`;
}

/** Baris gear yang baru berubah, buat ditempel ke pesan hasil pertarungan. */
function barisDur(data, slot, ikon, label) {
  const g = (data[KEY_GEAR] || {})[slot];
  if (!g) return '';
  return (Number(g.dur) || 0) > 0
    ? `\n${ikon} ${label} Lv.${g.lv} — dur *${g.dur}%*`
    : `\n💥 *${label} Lv.${g.lv} RUSAK!* Perbaiki: \`.repair\``;
}

// ─── Inventory item (disimpan di hewan_json, schema sengaja ga diubah) ───────
// 1 kolom JSON, bukan tabel `inventory` baru. Pisah ke tabel kalau
// item udah perlu query lintas-user (mis. leaderboard pemilik item).
const KEY_ITEM = 'item';
const KEY_GEAR = 'gear';

/** Parse hewan_json → objek. Rusak/kosong → {}. */
function bacaJson(member) {
  try {
    const raw = member.hewan_json;
    if (!raw) return {};
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return (obj && typeof obj === 'object' && !Array.isArray(obj))
      ? JSON.parse(JSON.stringify(obj))
      : {};
  } catch { return {}; }
}

/** Map item (id → jumlah) dari hewan_json. */
function bacaItem(member) {
  const inv = bacaJson(member)[KEY_ITEM];
  return (inv && typeof inv === 'object' && !Array.isArray(inv)) ? inv : {};
}

/** Map gear terpasang (weapon/armor → {lv, dur}) dari hewan_json. */
function bacaGear(member) {
  const g = bacaJson(member)[KEY_GEAR];
  return (g && typeof g === 'object' && !Array.isArray(g)) ? g : {};
}

/** Map bahan mentah (nama → jumlah) dari hewan_json. */
function bacaBahan(member) {
  const b = bacaJson(member)[KEY_BAHAN];
  return (b && typeof b === 'object' && !Array.isArray(b)) ? b : {};
}

/** Skill (atk/def/spd/hp) dari hewan_json — selalu 4 kunci, default 0. */
function bacaSkill(member) {
  const s = bacaJson(member)[KEY_SKILL];
  const out = { atk: 0, def: 0, spd: 0, hp: 0 };
  if (s && typeof s === 'object') {
    for (const k of Object.keys(out)) out[k] = Math.max(0, Math.min(SKILL_MAKS, Number(s[k]) || 0));
  }
  return out;
}

// ─── Penjara & cooldown (dua-duanya di hewan_json, nol kolom DB baru) ────────

/** Sisa waktu di penjara dalam ms. 0 = bebas. */
function sisaPenjara(member) {
  const bebas = Number(bacaJson(member)[KEY_JAIL]) || 0;
  return Math.max(0, bebas - Date.now());
}

function pesanPenjara(ms, p) {
  const m = Math.floor(ms / 60000);
  const d = Math.floor((ms % 60000) / 1000);
  return `🚔 *Kamu sedang di penjara!*\n\nBebas dalam *${m}m ${d}d*.\n\n` +
    `Mau keluar sekarang? Bayar tebusan: *${p}bebaskan*`;
}

/** Sisa cooldown command baru (disimpan di hewan_json.cd). */
function sisaCdJson(member, nama) {
  const cd = bacaJson(member)[KEY_CD] || {};
  return Math.max(0, (Number(cd[nama]) || 0) - Date.now());
}

/** Set cooldown command di objek `data` (hasil bacaJson) — mutasi. */
function setCdJson(data, nama, ms) {
  data[KEY_CD] = { ...(data[KEY_CD] || {}), [nama]: Date.now() + ms };
}

/** Level gear yang beneran dipakai di pertarungan: ada lv DAN durability > 0. */
function gearDipakai(member, slot) {
  return gearAktif(member, slot) ? gearLevel(member, slot) : 0;
}

// ─── XP threshold per level ───────────────────────────────────────────────────
function xpForLevel(level) {
  return level <= 0 ? 1 : level * 100;
}

// ─── Role berdasarkan level ───────────────────────────────────────────────────
function getRankByLevel(level) {
  if (level >= 50) return 'Legenda';
  if (level >= 40) return 'Master';
  if (level >= 30) return 'Expert';
  if (level >= 20) return 'Veteran';
  if (level >= 10) return 'Warrior';
  if (level >= 5)  return 'Fighter';
  if (level >= 1)  return 'Adventurer';
  return 'Newbie';
}

// ─── DB helpers ──────────────────────────────────────────────────────────────

/**
 * Konversi timestamp (ms) ke string DATETIME MySQL yang valid.
 * Kolom last_* di DB bertipe DATETIME — mysql2 akan nolak/rusak angka ms mentah.
 */
function toDbTime(ms) {
  if (ms === undefined || ms === null || ms === 0) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * Baca nilai last_* dari MySQL (bisa string DATETIME, Date, atau ms number legacy)
 * → return epoch ms. Kalau nggak bisa di-parse → 0.
 */
function toEpochMs(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000; // ms atau detik
  if (raw instanceof Date) return raw.getTime();
  const t = Date.parse(String(raw).replace(' ', 'T'));
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Sisa cooldown dalam ms. lastRaw bisa string DATETIME / Date / ms.
 * Return <= 0 kalau udah boleh claim.
 */
function cdRemain(lastRaw, cooldownMs) {
  const last = toEpochMs(lastRaw);
  if (!last) return 0;
  return cooldownMs - (Date.now() - last);
}

/**
 * klaimBerkala(botId, jid, kolomWaktu, ambangMs, tambah, absolut) — klaim
 * ber-cooldown yang TIDAK bisa dobel saat dispam.
 *
 * Masalah pola lama: `cek last_x` di JS → hitung reward → `UPDATE`. Dua
 * request bersamaan dua-duanya lolos cek (last_x masih lama), dua-duanya
 * dapat reward. Cooldown 24 jam pun tidak menolong karena ceknya di memori.
 *
 * Solusinya satu UPDATE bersyarat: syarat cooldown jadi bagian WHERE, jadi
 * MySQL sendiri yang memutuskan pemenangnya. `affectedRows === 1` berarti
 * KITA yang menang; `0` berarti sudah ada yang klaim / belum lewat.
 *
 * `tambah`   = kolom yang NILAINYA DITAMBAH ke nilai sekarang (`money = money + ?`).
 *              Dipakai untuk reward. Aman dari lost-update.
 * `absolut`  = kolom yang NILAINYA DITIMPA (`xp = ?`, `level = ?`).
 *              Dipakai untuk hasil hitungan JS (calcXpLevel). Hanya boleh
 *              diisi kalau request ini yang menang — kalau tidak, nilai
 *              hitungan JS bisa menimpa perubahan request lain.
 *
 * PENTING: `xp` & `level` JANGAN masuk `tambah`. Mereka hasil `calcXpLevel`
 * (nilai absolut), bukan penambahan — dulu sempat saya masukkan ke `tambah`
 * dan `xp = xp + newXp` bikin XP dua kali lipat.
 *
 * # ponytail: satu query, tanpa transaksi terpisah. Cukup karena semua yang
 * perlu atomik sudah di dalam WHERE.
 */
const KOLOM_ANGKA = new Set(['money', 'lim', 'bank_money', 'healt', 'energi']);

async function klaimBerkala(botId, jid, kolomWaktu, ambangMs, tambah = {}, absolut = {}) {
  return db.rpg.klaimBerkala(botId, jid, { kolomWaktu, ambangMs, tambah, absolut });
}

/**
 * klaimBerEnergi(botId, jid, { kolomWaktu, ambangMs, biayaEnergi, energiMaks, energiBaru, tambah, absolut })
 * — klaim ber-cooldown YANG SEKALIGUS memotong energi, dalam SATU query.
 *
 * Kenapa terpisah dari klaimBerkala: handler ber-energi (mancing/berburu/kerja)
 * dulu memotong energi DULUAN (`pakaiEnergi`), baru update reward. Kalau reward
 * gagal (cooldown sudah lewat di request paralel), energi sudah terlanjur
 * terpotong tanpa imbalan. Menggabungkan semuanya jadi satu UPDATE menutup itu.
 *
 * Syarat energi & cooldown jadi bagian WHERE — MySQL yang memutuskan menang,
 * bukan JS. `affectedRows === 1` = kita dapat reward + energi terpotong
 * sekaligus; `0` = tidak ada yang berubah (energi kurang ATAU masih cooldown).
 *
 * Energi dihitung dengan regen seperti `energiSekarang()`, tapi nilai regen
 * dikirim pemanggil lewat `energiBaru` supaya rumus regen tetap satu tempat.
 *
 * # ponytail: dua query (hitung energi → UPDATE). Energi regen berbasis waktu,
 * jadi tidak ada lost-update nyata; yang penting cooldown tidak dobel.
 */
async function klaimBerEnergi(botId, jid, opsi) {
  return db.rpg.klaimBerEnergi(botId, jid, opsi);
}

/** Ambil atau buat row RPG member di DB */
async function getOrCreateMember(botId, jid, name) {
  if (!isJlidUser(jid)) return undefined;   // grup/newsletter/LID: nggak punya baris RPG
  await db.rpg.pastikan(botId, jid, name);
  return db.rpg.find(botId, jid);
}

/**
 * updateMoneyDelta(botId, jid, delta) — ganti money atomik di dalam SATU row.
 *
 * Dipakai oleh command yang hanya menyentuh satu akun (coinflip, slot, claim,
 * daily, dll). return { ok, money } — `ok:false` artinya saldo tidak cukup.
 *
 * KUNCI `money` dengan SELECT ... FOR UPDATE di transaksi supaya dua request
 * bersamaan tidak baca saldo yang sama dan dua-duanya lolos cek. Tanpa ini,
 * flood command yang baca-lalu-tulis duplikasi uang.
 *
 * # ponytail: getConnection() + BEGIN/COMMIT = 2 round-trip. Akali dengan
 * `UPDATE ... WHERE money + ? >= 0` kalau throughput penting.
 */
async function updateMoneyDelta(botId, jid, delta) {
  return db.rpg.ubahMoney(botId, jid, delta);
}

/**
 * transferMoney(botId, pengirim, penerima, nominal, potong = nominal) — pindah
 * uang antara dua akun dalam SATU transaksi dengan mengunci kedua baris.
 *
 * `potong` = nominal yang didebit dari pengirim (default sama dengan `nominal`).
 * Dipakai `.transfer` supaya pajak benar-benar dipotong: pengirim bayar
 * `potong`, penerima dapat `nominal`, selisihnya hangus sebagai pajak.
 *
 * Urutan kunci: JID pengirim DAN penerima diurutkan leksikografis supaya
 * dua transfer berlawanan (A→B dan B→A) tidak deadlock — InnoDB lock selalu
 * dalam urutan yang sama.
 */
async function transferMoney(botId, pengirim, penerima, nominal, potong = nominal) {
  return db.rpg.transferMoney(botId, pengirim, penerima, nominal, potong);
}

/**
 * transferLimit(botId, pengirim, penerima, nominal) — pindah kuota `lim` dari
 * satu member ke member lain dalam SATU transaksi, tanpa pajak.
 *
 * Sama seperti transferMoney: kedua baris dikunci dalam urutan JID terurut
 * supaya transfer berlawanan (A->B dan B->A) tidak deadlock.
 */
async function transferLimit(botId, pengirim, penerima, nominal) {
  return db.rpg.transferLimit(botId, pengirim, penerima, nominal);
}


// ── limit transfer harian ───────────────────────────────────────────────────
const TRANSFER_LIMIT_HARIAN = 15; // maksimal transfer per pengirim per hari (WIB)

/** Tanggal WIB hari ini (YYYY-MM-DD). DB server jalan di UTC, jadi digeser +7 jam. */
function hariWIB() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Jumlah transfer yang sudah dilakukan pengirim hari ini. */
async function hitungTransferHari(botId, jid) {
  return db.rpg.hitungTransferHari(botId, jid, hariWIB());
}

/** Catat transfer sukses: audit trail + dasar hitung limit harian. */
async function catatTransfer(botId, dari, ke, nominal, diterima, pajak) {
  return db.rpg.catatTransfer(botId, dari, ke, nominal, diterima, pajak, hariWIB());
}

/** Ambil row RPG member — TANPA auto-create. Return undefined kalau belum ada. */
async function findMember(botId, jid) {
  return db.rpg.find(botId, jid);
}

/** Update field RPG member. Value number utk kolom last_* otomatis dikonversi ke DATETIME string. */
async function updateMember(botId, jid, fields) {
  const isi = { ...fields };
  for (const k of Object.keys(isi)) {
    if (k.startsWith('last_') && typeof isi[k] === 'number') isi[k] = toDbTime(isi[k]);
  }
  return db.rpg.ubah(botId, jid, isi);
}

function formatNum(n) {
  return Number(n).toLocaleString('id-ID');
}

/**
 * Tambah XP + hitung level-up berantai (satu-satunya jalur nambah XP biar
 * konsisten). Balikin { member, newLevel, leveledUp, levelsGained }.
 */
// Satu-satunya rumus XP→level. Semua command yang nambah XP WAJIB lewat sini,
// supaya level-up berantai konsisten dan tidak ada user stranded (XP > threshold
// tapi level rendah) — bug yang pernah terjadi saat gacha nambah XP mentah.
function calcXpLevel(xp, level, gain) {
  xp    = (Number(xp) || 0) + gain;
  level = Number(level) || 1;
  while (xp >= xpForLevel(level)) {
    xp -= xpForLevel(level);
    level++;
  }
  return { xp, level };
}

async function applyXpGain(botId, jid, amount, extraFields = {}) {
  const m = await getOrCreateMember(botId, jid, null);
  const startLevel = Number(m.level) || 1;
  const { xp, level } = calcXpLevel(m.xp, startLevel, amount);
  await updateMember(botId, jid, { xp, level, ...extraFields });
  return { member: { ...m, xp, level }, newLevel: level, leveledUp: level > startLevel, levelsGained: level - startLevel };
}

// ─── Helper: satu handler buat 3 spot bahan (tambang/kebon/tebang) ───────────
// Bedanya cuma tabel SPOT_BAHAN — jadi nggak perlu 3 case yang isinya kembar.
async function galiBahan(ctx, kunci) {
  const { reply, botData, sender, pushName } = ctx;
  const p      = botData.prefix;
  const spot   = SPOT_BAHAN[kunci];
  const botId  = botData.id;
  const member = await getOrCreateMember(botId, sender, pushName);

  const sisaCd = sisaCdJson(member, kunci);
  if (sisaCd > 0) {
    const m = Math.floor(sisaCd / 60000);
    const d = Math.floor((sisaCd % 60000) / 1000);
    await reply(`${spot.nama} masih sepi. Balik lagi dalam *${m}m ${d}d*.`);
    return true;
  }

  const cukup = await pakaiEnergi(botId, sender, member, spot.biaya);
  if (!cukup.ok) { await reply(pesanEnergiKurang(cukup.energi, spot.biaya)); return true; }

  // 1–3 kali roll dari tabel berbobot
  const dapat = {};
  const roll  = Math.floor(Math.random() * 3) + 1;
  for (let i = 0; i < roll; i++) {
    const b = pilihBobot(spot.isi);
    const n = Math.floor(Math.random() * (b.max - b.min + 1)) + b.min;
    dapat[b.n] = (dapat[b.n] || 0) + n;
  }

  const data  = bacaJson(member);
  const bahan = bacaBahan(member);
  for (const [n, j] of Object.entries(dapat)) bahan[n] = (bahan[n] || 0) + j;
  data[KEY_BAHAN] = bahan;
  setCdJson(data, kunci, SPOT_COOLDOWN);

  const xpGet = spot.xp + (member.premium ? 2 : 0);
  const { xp, level } = calcXpLevel(member.xp, member.level || 1, xpGet);
  await updateMember(botId, sender, { xp, level, hewan_json: JSON.stringify(data) });

  let txt = `${spot.nama} — *HASIL*\n\n` +
    Object.entries(dapat).map(([n, j]) => `• ${n} ×${j}`).join('\n') +
    `\n\n✨ XP: *+${xpGet}*`;
  if (level > (member.level || 1)) txt += `\n\n🎉 *LEVEL UP!* Level *${level}* (${getRankByLevel(level)})`;
  txt += `\n⚡ Energi sisa: *${cukup.energi}*`;
  await reply(txt);
  return true;
}

// ─── Helper: weighted random ikan ────────────────────────────────────────────
function pickIkan() {
  const tier = pilihBobot(Object.entries(IKAN_WEIGHTS).map(([t, w]) => ({ t, w }))).t;
  const pool = IKAN_TABLE.filter(i => i.tier === tier);
  return pool[Math.floor(Math.random() * pool.length)];
}
function renderTTTBoard(board) {
  const nums = ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣'];
  const cells = board.map((c, i) => c === '⬜' ? nums[i] : c);
  return `${cells[0]}${cells[1]}${cells[2]}\n${cells[3]}${cells[4]}${cells[5]}\n${cells[6]}${cells[7]}${cells[8]}`;
}

function checkTTTWinner(board) {
  const wins = [
    [0,1,2],[3,4,5],[6,7,8], // baris
    [0,3,6],[1,4,7],[2,5,8], // kolom
    [0,4,8],[2,4,6],         // diagonal
  ];
  for (const [a,b,c] of wins) {
    if (board[a] !== '⬜' && board[a] === board[b] && board[b] === board[c]) return board[a];
  }
  return board.includes('⬜') ? null : 'draw';
}

function getMentioned(ctx) {
  return ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
}

/**
 * Siapa yang dituju `.tf`/command sejenis.
 *
 * Urutan: mention asli (tag) -> nomor yang ditulis tangan (`@62812...` di teks,
 * di WhatsApp itu cuma teks biasa, bukan mention) -> orang yang pesannya dikutip.
 * Tanpa ini, `.tf @62812... 1000` selalu dianggap "tanpa target" walau orangnya
 * jelas ada di grup — keluhan "user tidak ditemukan padahal .me-nya level 1".
 * LID (`...@lid`) dipetakan ke nomor lewat engine/jid; kalau belum ketemu,
 * biarkan LID-nya (pemanggil yang memutuskan).
 */
async function lengkapiLid(client, jidGrup, lid) {
  try {
    const meta = await client.group.queryGroupMetadata(jidGrup);
    // participantJids() sekalian mengisi peta LID->nomor (lihat engine/jid).
    participantJids(meta?.participants || []);
  } catch { /* metadata tak tersedia — tetap coba cache yang ada */ }
  return lidToPn(lid);
}

function jidTarget(ctx, sisaArgs = []) {
  const info = ctx.msg?.message?.extendedTextMessage?.contextInfo
            || ctx.msg?.message?.imageMessage?.contextInfo || {};
  const tag = (info.mentionedJid || [])[0];
  if (tag) return lidToPn(tag);

  // WAJIB pakai '@' — angka polos di argumen adalah nominal, bukan nomor.
  const tok = sisaArgs.find((a) => /^@\d{7,15}$/.test(String(a)));
  if (tok) return toPn(tok.slice(1));

  const kutip = info.participant;
  if (kutip && kutip !== ctx.sender) return lidToPn(kutip);
  return null;
}

// ─── Helper: resolve mention jid (support LID) ───────────────────────────────
function resolveMentionNum(jid) {
  return jid.split('@')[0];
}

module.exports = async function funRpgHandler(ctx) {
  const { command, args, reply, client, jid, sender, pushName, botData, isGroup, isCmd, body, msg, mentioned } = ctx;
  const p = botData.prefix;

  // ── Dungeon gass listener (non-command) ──────────────────────────────────
  if (!isCmd && isGroup) {
    const bodyLower = (body || '').toLowerCase().trim();
    if (bodyLower === 'gass') {
      const room = [...dungeonRooms.values()].find(r =>
        r.jid === jid && r.p1 === sender && r.state === 'WAITING'
      );
      if (room) {
        const botId  = botData.id;
        const players = [room.p1, room.p2, room.p3, room.p4].filter(Boolean);
        room.state = 'PLAYING';

        // Kirim pesan mulai
        const playerMentions = players.map(p => `@${resolveMentionNum(p)}`).join(', ');
        await client.message.send(jid,
          `⚔️ *DUNGEON DIMULAI!*\n\n🏰 Room: *${room.name}*\nPlayer: ${playerMentions}\n\nSedang berperang di dungeon...`,
          { mentions: players }
        );

        // Hitung battle setelah 5 detik
        setTimeout(async () => {
          try {
            const MONSTER_LIST = [
              { nama: 'Goblin',    hp: 50,  reward: { min: 200,  max: 500  }, xp: 10 },
              { nama: 'Orc',      hp: 80,  reward: { min: 400,  max: 800  }, xp: 18 },
              { nama: 'Troll',    hp: 120, reward: { min: 600,  max: 1200 }, xp: 28 },
              { nama: 'Dragon',   hp: 200, reward: { min: 1000, max: 2500 }, xp: 50 },
              { nama: 'Demon',    hp: 150, reward: { min: 800,  max: 2000 }, xp: 40 },
              { nama: 'Skeleton', hp: 60,  reward: { min: 250,  max: 600  }, xp: 12 },
            ];
            const monster  = MONSTER_LIST[Math.floor(Math.random() * MONSTER_LIST.length)];
            // Skill atk tim nambah peluang menang — biar `.skill` kerasa di dungeon.
            // monster nyerang 1×, jadi buff-nya ⅓ pasukan (def diabaikan,
            // dungeon lama juga nggak pakai def). Naikin kalau sekalian rombak dungeon.
            let skTim = 0;
            for (const pJid of [...new Set(players)]) {
              try { skTim += bacaSkill(await getOrCreateMember(botId, pJid, resolveMentionNum(pJid))).atk; } catch {}
            }
            const menang   = Math.random() < Math.min(0.9, 0.5 + (skTim / 3) / 500);
            const rewardKoin = menang
              ? Math.floor(Math.random() * (monster.reward.max - monster.reward.min + 1)) + monster.reward.min
              : 0;
            const rewardXp = menang ? monster.xp : Math.floor(monster.xp * 0.3);

            // Update semua player
            for (const pJid of players) {
              try {
                const pm = await getOrCreateMember(botId, pJid, resolveMentionNum(pJid));
                const { xp: newXp, level: newLevel } = calcXpLevel(pm.xp, pm.level || 1, rewardXp);
                await updateMember(botId, pJid, {
                  money:        (Number(pm.money) || 0) + rewardKoin,
                  xp:           newXp,
                  level:        newLevel,
                  last_dungeon: new Date().toISOString().slice(0, 19).replace('T', ' '),
                });
              } catch {}
            }

            dungeonRooms.delete(room.id);

            const resultTxt = menang
              ? `🏆 *MENANG!* Berhasil mengalahkan *${monster.nama}*!\n\n💰 Reward : *+${formatNum(rewardKoin)}* per player\n✨ XP     : *+${rewardXp} XP* per player`
              : `💀 *KALAH!* *${monster.nama}* terlalu kuat!\n\n✨ XP     : *+${rewardXp} XP* (hiburan) per player`;

            await client.message.send(jid,
              `⚔️ *HASIL DUNGEON — ${room.name}*\n\n👹 Monster: *${monster.nama}* (HP: ${monster.hp})\n\n${resultTxt}\n\nPlayer: ${playerMentions}`,
              { mentions: players }
            );
          } catch {}
        }, 5000);
        return true;
      }
    }
  }

  // ── Tictactoe move listener (non-command) ────────────────────────────────
  if (!isCmd && isGroup) {
    const moveNum = parseInt((body || '').trim(), 10);
    if (moveNum >= 1 && moveNum <= 9) {
      const room = [...tictactoeGames.values()].find(r =>
        r.jid === jid && (r.p1 === sender || r.p2 === sender) && r.status === 'playing'
      );
      if (room) {
        if (room.turn !== sender) {
          // Bukan gilirannya — abaikan diam-diam
        } else {
          const idx = moveNum - 1;
          if (room.board[idx] !== '⬜') {
            await reply('❌ Kotak itu sudah diisi! Pilih kotak lain.');
          } else {
            const symbol = room.p1 === sender ? '❌' : '⭕';
            room.board[idx] = symbol;

            const winner = checkTTTWinner(room.board);
            if (winner) {
              tictactoeGames.delete(room.roomId);
              const m1 = resolveMentionNum(room.p1);
              const m2 = resolveMentionNum(room.p2);
              if (winner === 'draw') {
                await client.message.send(jid,
                  `❌⭕ *TICTACTOE — HASIL*\n\n${renderTTTBoard(room.board)}\n\n🤝 *SERI!* Permainan berakhir imbang!`,
                  { mentions: [room.p1, room.p2] }
                );
              } else {
                const winnerJid  = winner === '❌' ? room.p1 : room.p2;
                const winnerMention = resolveMentionNum(winnerJid);
                await client.message.send(jid,
                  `❌⭕ *TICTACTOE — HASIL*\n\n${renderTTTBoard(room.board)}\n\n🏆 *@${winnerMention} MENANG!* Selamat!`,
                  { mentions: [room.p1, room.p2] }
                );
              }
            } else {
              const nextTurn   = room.turn === room.p1 ? room.p2 : room.p1;
              room.turn        = nextTurn;
              const nextSymbol = room.p1 === nextTurn ? '❌' : '⭕';
              const nextMention = resolveMentionNum(nextTurn);
              await client.message.send(jid,
                `❌⭕ *TICTACTOE*\n\n${renderTTTBoard(room.board)}\n\nGiliran: @${nextMention} (${nextSymbol})`,
                { mentions: [nextTurn] }
              );
            }
          }
        }
        return true;
      }
    }
  }

  // ── Suit jawaban listener (non-command) ──────────────────────────────────
  if (!isCmd && isGroup) {
    const bodyLower = (body || '').toLowerCase().trim();
    if (['batu', 'gunting', 'kertas'].includes(bodyLower)) {
      const EMOJI_MAP = { batu: '✊', gunting: '✌️', kertas: '✋' };
      const SUIT_WIN_MAP2 = { batu: 'gunting', gunting: 'kertas', kertas: 'batu' };

      // Cari room yang relevan di grup ini
      const room = [...suitGames.values()].find(r =>
        r.jid === jid && (r.p === sender || r.p2 === sender) && r.status === 'waiting'
      );
      if (room) {
        const isP1 = room.p === sender;
        if (isP1 && !room.pilih) {
          room.pilih = bodyLower;
          await reply(`✅ Pilihanmu *${bodyLower}* ${EMOJI_MAP[bodyLower]} sudah dicatat! Menunggu lawan...`);
        } else if (!isP1 && !room.pilih2) {
          room.pilih2 = bodyLower;
          await reply(`✅ Pilihanmu *${bodyLower}* ${EMOJI_MAP[bodyLower]} sudah dicatat! Menunggu lawan...`);
        }

        // Kalau keduanya sudah pilih, tentukan pemenang
        if (room.pilih && room.pilih2) {
          clearTimeout(room.timeoutId);
          suitGames.delete(room.roomId);

          const m1 = resolveMentionNum(room.p);
          const m2 = resolveMentionNum(room.p2);
          let resultTxt = `✊✌️✋ *HASIL SUIT*\n\n`;
          resultTxt += `@${m1} ${EMOJI_MAP[room.pilih]} ${room.pilih}\n`;
          resultTxt += `@${m2} ${EMOJI_MAP[room.pilih2]} ${room.pilih2}\n\n`;

          if (room.pilih === room.pilih2) {
            resultTxt += `🤝 *SERI!* Tidak ada yang menang.`;
          } else if (SUIT_WIN_MAP2[room.pilih] === room.pilih2) {
            resultTxt += `🏆 @${m1} *MENANG!*`;
          } else {
            resultTxt += `🏆 @${m2} *MENANG!*`;
          }

          await client.message.send(jid, resultTxt,
            { mentions: [room.p, room.p2] }
          );
        }
        return true;
      }
    }
  }

  // ── Koboy jawaban listener (non-command) ────────────────────────────────
  if (!isCmd) {
    const bodyLower = (body || '').toLowerCase().trim();
    if (['kiri', 'kanan'].includes(bodyLower)) {
      const session = koboyStore.get(sender);
      if (session && Date.now() < session.expires) {
        koboyStore.delete(sender);
        const { penjahat, botId } = session;
        const now = Date.now();

        if (bodyLower === penjahat.sisi) {
          // Tembakan tepat sasaran — menang
          const member   = await getOrCreateMember(botId, sender, pushName);
          const newMoney = (Number(member.money) || 0) + penjahat.reward;
          await updateMember(botId, sender, { money: newMoney, last_koboy: now });
          await reply(
            `🤠 *KOBOY — TEMBAKAN TEPAT!*\n\n` +
            `🎯 Kamu menembak ke *${bodyLower}* — BENAR!\n` +
            `${penjahat.emoji} *${penjahat.nama}* berhasil ditangkap!\n\n` +
            `💰 Reward: *+${formatNum(penjahat.reward)}*\n` +
            `Total: *${formatNum(newMoney)}*\n\n` +
            `_Koboy kembali patroli dalam 3 jam_`
          );
        } else {
          // Tembakan meleset — tidak dapat reward, cooldown tetap jalan
          const member = await getOrCreateMember(botId, sender, pushName);
          await updateMember(botId, sender, { last_koboy: now });
          await reply(
            `🤠 *KOBOY — MELESET!*\n\n` +
            `💨 Kamu menembak ke *${bodyLower}* — SALAH!\n` +
            `${penjahat.emoji} *${penjahat.nama}* berhasil kabur!\n\n` +
            `_Tidak ada reward. Koboy kembali patroli dalam 3 jam_`
          );
        }
        return true;
      }
    }

    // ── Airdrop jawaban listener ─────────────────────────────────────────
    const angkaInput = parseInt((body || '').trim(), 10);
    if (!isNaN(angkaInput) && angkaInput >= 1 && angkaInput <= 10) {
      const session = airdropStore.get(sender);
      if (session && Date.now() < session.expires) {
        airdropStore.delete(sender);
        const { angka, botId } = session;
        const now    = Date.now();
        const member = await getOrCreateMember(botId, sender, pushName);

        if (angkaInput === angka) {
          // Tepat — reward besar
          const koinGet  = Math.floor(Math.random() * 1001) + 500; // 500–1500
          const newMoney = (Number(member.money) || 0) + koinGet;
          await updateMember(botId, sender, { money: newMoney, last_airdrop: now });
          await reply(
            `📦 *AIRDROP — TEPAT!*\n\n` +
            `🎯 Angka rahasia: *${angka}* — kamu benar!\n\n` +
            `💰 Reward: *+${formatNum(koinGet)}*\n` +
            `Total: *${formatNum(newMoney)}*\n\n` +
            `_Airdrop berikutnya dalam 2 jam_`
          );
        } else {
          // Salah — reward kecil hiburan
          const koinGet  = Math.floor(Math.random() * 51) + 10; // 10–60
          const newMoney = (Number(member.money) || 0) + koinGet;
          const selisih  = Math.abs(angkaInput - angka);
          const hint     = selisih <= 2 ? '🔥 Hampir!' : selisih <= 4 ? '😅 Lumayan dekat' : '❄️ Jauh sekali';
          await updateMember(botId, sender, { money: newMoney, last_airdrop: now });
          await reply(
            `📦 *AIRDROP — SALAH!*\n\n` +
            `Kamu tebak *${angkaInput}*, angka rahasia: *${angka}*\n` +
            `${hint}\n\n` +
            `💰 Hiburan: *+${formatNum(koinGet)}*\n` +
            `Total: *${formatNum(newMoney)}*\n\n` +
            `_Airdrop berikutnya dalam 2 jam_`
          );
        }
        return true;
      }
    }
  }

  if (!isCmd) return false;

  // Satu gerbang penjara: cuma command yang ngasih duit/bahan yang diblokir.
  // Lihat saldo, tas, toko, dan `.bebaskan` tetap jalan — biar bisa nebus diri.
  if (CMD_RISIKO.has(command)) {
    try {
      const mJail = await getOrCreateMember(botData.id, sender, pushName);
      const sisa  = sisaPenjara(mJail);
      if (sisa > 0) { await reply(pesanPenjara(sisa, p)); return true; }
    } catch { /* DB lagi rewel → biarin handler-nya yang ngeluh */ }
  }

  switch (command) {

    // ── jodoh ──────────────────────────────────────────────────────────────
    case 'jodoh': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      try {
        const meta    = await client.group.queryGroupMetadata(jid);
        const others  = meta.participants.filter(m => {
          const num = m.phoneNumber || m.jid || '';
          return !num.includes(sender.split('@')[0]);
        });
        if (others.length === 0) { await reply('Tidak ada member lain di grup'); return true; }
        const partnerP  = others[Math.floor(Math.random() * others.length)];
        const partnerJid = partnerP.phoneNumber || partnerP.jid;
        const compat    = Math.floor(Math.random() * 51) + 50;
        const emoji     = compat >= 90 ? '🔥 Pasangan sempurna!' : compat >= 70 ? '😊 Cocok banget!' : '🙈 Lumayan cocok~';
        await client.message.send(jid,
          `💕 *Jodoh Hari Ini*\n\n@${resolveMentionNum(sender)} ❤️ @${resolveMentionNum(partnerJid)}\n\nKompatibilitas: *${compat}%*\n\n${emoji}`,
          { mentions: [sender, partnerJid] }
        );
      } catch (e) { await reply(`Gagal mencari jodoh: ${rapikanError(e)}`); }
      return true;
    }

    // ── tembak ────────────────────────────────────────────────────────────
    case 'tembak': {
      const mentioned = getMentioned(ctx);
      if (!mentioned[0]) { await reply(`Penggunaan: ${p}tembak @target`); return true; }
      const target = mentioned[0];
      tembakStore.set(sender, target);
      await client.message.send(jid,
        `🎯 *${pushName}* menembak hati @${resolveMentionNum(target)}!\n\nApa kamu mau menerima? Ketik ${p}terima atau ${p}tolak`,
        { mentions: [target] }
      );
      return true;
    }

    // ── terima ────────────────────────────────────────────────────────────
    case 'terima': {
      const shooter = [...tembakStore.entries()].find(([, t]) => t === sender)?.[0];
      if (!shooter) { await reply('Tidak ada yang menembak kamu'); return true; }
      tembakStore.delete(shooter);
      await client.message.send(jid,
        `💘 *${pushName}* menerima tembakan dari @${resolveMentionNum(shooter)}!\n\nSelamat, kalian resmi jadian! 🎉`,
        { mentions: [shooter, sender] }
      );
      return true;
    }

    // ── tolak ─────────────────────────────────────────────────────────────
    case 'tolak': {
      const shooter = [...tembakStore.entries()].find(([, t]) => t === sender)?.[0];
      if (!shooter) { await reply('Tidak ada yang menembak kamu'); return true; }
      tembakStore.delete(shooter);
      await client.message.send(jid,
        `💔 *${pushName}* menolak tembakan dari @${resolveMentionNum(shooter)}.\n\nMaaf ya... 😢`,
        { mentions: [shooter, sender] }
      );
      return true;
    }

    // ── confess ───────────────────────────────────────────────────────────
    case 'confess': {
      const mentioned = getMentioned(ctx);
      const msg       = args.filter(a => !a.startsWith('@')).join(' ');
      if (!mentioned[0] || !msg) { await reply(`Penggunaan: ${p}confess @target <pesan>`); return true; }
      const target = mentioned[0];
      await client.message.send(jid,
        `💌 *Confess Anonim*\n\nUntuk @${resolveMentionNum(target)}:\n\n"${msg}"`,
        { mentions: [target] }
      );
      return true;
    }

    // ── kapan ─────────────────────────────────────────────────────────────
    case 'kapan': {
      const things  = ['nikah', 'wisuda', 'dapat kerja', 'beli rumah', 'dapat jodoh', 'sukses'];
      const answers = ['Minggu depan InsyaAllah', 'Bulan depan', 'Tahun ini', '3 tahun lagi', 'Segera', 'Rahasia Allah'];
      const thing   = args.join(' ') || things[Math.floor(Math.random() * things.length)];
      const ans     = answers[Math.floor(Math.random() * answers.length)];
      await reply(`🔮 *Kapan ${thing}?*\n\nJawaban: *${ans}*`);
      return true;
    }

    // ─────────────────────────────────────────────────────────────────────
    // GIVEAWAY
    // ─────────────────────────────────────────────────────────────────────

    case 'mulaigiveaway': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      if (giveawayStore.has(jid)) { await reply('Sudah ada giveaway aktif'); return true; }
      const [prize, ...titleParts] = args;
      const title = titleParts.join(' ') || 'Hadiah Spesial';
      if (!prize) { await reply(`Penggunaan: ${p}mulaigiveaway <hadiah> <judul>`); return true; }
      giveawayStore.set(jid, { title, prize, host: sender, participants: new Set() });
      await client.message.send(jid,
        `🎁 *GIVEAWAY DIMULAI!*\n\nJudul  : ${title}\nHadiah : ${prize}\nHost   : @${resolveMentionNum(sender)}\n\nKetik ${p}ikut untuk ikutan!`,
        { mentions: [sender] }
      );
      return true;
    }

    case 'ikut': {
      if (!giveawayStore.has(jid)) { await reply(`Belum ada giveaway aktif. Tunggu admin ketik ${p}mulaigiveaway`); return true; }
      const gw = giveawayStore.get(jid);
      if (gw.participants.has(sender)) { await reply('Kamu sudah terdaftar!'); return true; }
      gw.participants.add(sender);
      await reply(`✅ *${pushName}* berhasil ikut giveaway!\nTotal peserta: ${gw.participants.size}`);
      return true;
    }

    case 'rollgiveaway': {
      const gw = giveawayStore.get(jid);
      if (!gw) { await reply('Tidak ada giveaway aktif'); return true; }
      const participants = [...gw.participants];
      if (participants.length === 0) { await reply('Tidak ada peserta giveaway'); return true; }
      const winner = participants[Math.floor(Math.random() * participants.length)];
      gw.winner = winner;
      await client.message.send(jid,
        `🎊 *PEMENANG GIVEAWAY*\n\nJudul  : ${gw.title}\nHadiah : ${gw.prize}\n\n🏆 Pemenang: @${resolveMentionNum(winner)}\n\nSelamat! Hubungi host untuk klaim hadiah.`,
        { mentions: [winner, gw.host] }
      );
      return true;
    }

    case 'cekgiveaway': {
      const gw = giveawayStore.get(jid);
      if (!gw) { await reply('Tidak ada giveaway aktif'); return true; }
      await reply(
        `🎁 *Info Giveaway*\n\nJudul    : ${gw.title}\nHadiah   : ${gw.prize}\nPeserta  : ${gw.participants.size}\nPemenang : ${gw.winner ? `@${resolveMentionNum(gw.winner)}` : 'Belum diroll'}`
      );
      return true;
    }

    case 'cekmenang': {
      const gw = giveawayStore.get(jid);
      if (!gw || !gw.winner) { await reply('Belum ada pemenang'); return true; }
      await client.message.send(jid,
        `🏆 Pemenang giveaway *${gw.title}* adalah @${resolveMentionNum(gw.winner)}`,
        { mentions: [gw.winner] }
      );
      return true;
    }

    case 'hapusgiveaway': {
      if (!giveawayStore.has(jid)) { await reply('Tidak ada giveaway aktif'); return true; }
      giveawayStore.delete(jid);
      await reply('🗑️ Giveaway dihapus');
      return true;
    }

    // ─────────────────────────────────────────────────────────────────────
    // PROFIL
    // ─────────────────────────────────────────────────────────────────────

    case 'profil':
    case 'profile':
    case 'me': {
      try {
        // Target: reply pesan → sender pesan itu; mention → yang di-tag; default → diri sendiri
        let target = sender;
        const quotedP = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const quotedSenderP = msg.message?.extendedTextMessage?.contextInfo?.participant;
        if (quotedSenderP) target = quotedSenderP;
        else if (mentioned?.[0]) target = mentioned[0];

        const isSelf = target === sender;
        // Kalau yang di-reply/di-tag adalah bot-nya sendiri → bukan member
        const botPhone = (botData.bot_number || '').replace(/\D/g, '');
        if (!isSelf && target.split('@')[0] === botPhone) {
          await reply('Itu akun bot-nya sendiri 😄 bukan member.\nReply/tag *orang* buat liat profil mereka.');
          return true;
        }
        let m;
        if (isSelf) {
          m = await getOrCreateMember(botData.id, target, pushName);
        } else {
          m = await findMember(botData.id, target);
        }
        // Satu guard buat dua jalur: LID yang belum ke-petakan ke nomor juga
        // balik `undefined` dari getOrCreateMember.
        if (!m) {
          await reply(isSelf
            ? 'Profil lu belum kebaca nih — coba ketik command lain dulu, terus ulang *.me*.'
            : `User @${resolveMentionNum(target)} belum terdaftar.\n_Orangnya belum pernah chat bot — suruh dia ketik command apa aja dulu._`);
          return true;
        }
        // Auto-repair: kalau XP numpuk > threshold (bug lama gacha), langsung
        // level-up & sisakan XP yang bener
        let xp    = Number(m.xp) || 0;
        let level = Number(m.level) || 1;
        let leveledUp = false;
        while (xp >= xpForLevel(level)) {
          xp -= xpForLevel(level);
          level++;
          leveledUp = true;
        }
        if (leveledUp) {
          await updateMember(botData.id, target, { xp, level });
          m.xp = xp; m.level = level;
        }
        const phone   = target.split('@')[0];
        const numFmt  = phone.replace(/^62/, '+62 ').replace(/(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3');
        const xpNeeded = xpForLevel(Number(m.level));
        const rank    = getRankByLevel(Number(m.level));

        // Format tanggal
        const fmtDate = (d) => {
          if (!d) return '-';
          const dt = new Date(d);
          return `${dt.getDate().toString().padStart(2,'0')}/${(dt.getMonth()+1).toString().padStart(2,'0')}/${dt.getFullYear()}`;
        };

        const txt =
          `┌─⊷ PROFILE${isSelf ? '' : ` — @${resolveMentionNum(target)}`}\n` +
          `┃👤 • Name: ${m.name || (isSelf ? pushName : resolveMentionNum(target))}\n` +
          `┃📞 • Number: ${numFmt}\n` +
          `┃🔗 • Link: https://wa.me/${phone}\n` +
          `└──────────────\n\n` +
          `┌─⊷ RPG INFO\n` +
          `┃📊 • Level: ${m.level}\n` +
          `┃🔰 • Rank: ${rank}\n` +
          `┃✨ • XP: ${formatNum(m.xp)} / ${formatNum(xpNeeded)}\n` +
          `┃💰 • Money: ${formatNum(m.money)}\n` +
          `┃💎 • Limit: ${m.lim}\n` +
          `└──────────────\n\n` +
          `┌─⊷ STAT & GEAR\n` +
          `┃❤️ • Health: ${Number(m.healt) || 0}/100\n` +
          `┃⚡ • Energi: ${barEnergi(energiSekarang(m))}\n` +
          `┃🗡️ • Senjata: ${statGear(m, 'weapon')}\n` +
          `┃🛡️ • Armor: ${statGear(m, 'armor')}\n` +
          `┃🏦 • Bank: ${formatNum(m.bank_money || 0)}\n` +
          `┃💼 • Kerja: ${m.job ? `${m.job} (${Number(m.jobexp) || 0}%)` : 'Belum melamar'}\n` +
          (() => { const s = bacaSkill(m); return (s.atk + s.def + s.hp) > 0
            ? `┃⚡ • Skill: atk ${s.atk} · def ${s.def} · hp ${s.hp}\n` : ''; })() +
          (sisaPenjara(m) > 0
            ? `┃⛓️ • Penjara: ${Math.ceil(sisaPenjara(m) / 60000)} menit lagi\n` : '') +
          `└──────────────\n\n` +
          `┌─⊷ STATUS\n` +
          `┃📌 • Registered: ${m.registered ? 'Yes' : 'No'}\n` +
          `┃⭐ • Premium: ${m.premium ? 'Yes' : 'No'}\n` +
          `┃⏳ • Premium Expired: ${fmtDate(m.premium_expired)}\n` +
          `┃🕐 • Last Claim: ${fmtDate(m.last_claim)}\n` +
          `└──────────────`;

        if (isSelf) {
          await reply(txt);
        } else {
          await client.message.send(jid, txt, { mentions: [target] });
        }
      } catch (e) {
        await reply(`Gagal load profil: ${rapikanError(e)}`);
      }
      return true;
    }

    // ─────────────────────────────────────────────────────────────────────
    // RPG
    // ─────────────────────────────────────────────────────────────────────

    case 'rpg': {
      try {
        const m    = await getOrCreateMember(botData.id, sender, pushName);
        const rank = getRankByLevel(Number(m.level));
        await reply(
          `⚔️ *Profil RPG*\n\n` +
          `Nama   : ${pushName}\n` +
          `Level  : ${m.level} (${rank})\n` +
          `XP     : ${formatNum(m.xp)}/${formatNum(xpForLevel(Number(m.level)))}\n` +
          `Money  : ${formatNum(m.money)} 🪙\n` +
          `Limit  : ${m.lim}\n` +
          `─── STAT ───\n` +
          `❤️ Health : ${Number(m.healt) || 0}/100\n` +
          `⚡ Energi : ${barEnergi(energiSekarang(m))}\n` +
          `🗡️ Senjata : ${statGear(m, 'weapon')}\n` +
          `🛡️ Armor  : ${statGear(m, 'armor')}\n` +
          `🏦 Bank   : ${formatNum(m.bank_money || 0)}\n` +
          `💼 Kerja  : ${m.job ? `${m.job} (${Number(m.jobexp) || 0}%)` : 'Belum melamar'}`
        );
      } catch (e) { await reply(`Gagal: ${rapikanError(e)}`); }
      return true;
    }

    case 'claim':
    case 'daily': {
      try {
        const botId = botData.id;
        const m = await getOrCreateMember(botId, sender, pushName);
        if (!m) { await reply('❌ User tidak valid.'); return true; }

        // Cek ramah di JS dulu: kalau masih cooldown, tidak perlu hit DB lagi.
        const sisaCd = cdRemain(m.last_claim, DAILY_COOLDOWN);
        if (sisaCd > 0) {
          const remaining = Math.ceil(sisaCd / 3600000);
          await reply(`⏳ Kamu sudah klaim hari ini. Coba lagi dalam *${remaining} jam*`);
          return true;
        }

        // Premium tier: reward 2x + bonus lebih besar + limit +50
        const isPrem = ctx.isPremium || false;
        const base   = isPrem ? DAILY_REWARD * 2 : DAILY_REWARD;
        const bonus  = isPrem
          ? Math.floor(Math.random() * 500) + 200
          : Math.floor(Math.random() * 200);
        const total  = base + bonus;

        // UPDATE bersyarat: syarat cooldown jadi bagian WHERE. Kalau dua
        // request datang bersamaan, hanya SATU yang affectedRows=1 — yang
        // lain tidak dapat reward. Ini pengganti cek-di-JS yang bisa dobel.
        const dapat = await klaimBerkala(botId, sender, 'last_claim', DAILY_COOLDOWN,
          { money: total, ...(isPrem ? { lim: 50 } : {}) });
        if (!dapat) {
          await reply(`⏳ Kamu sudah klaim hari ini. Coba lagi besok.`);
          return true;
        }

        const sesudah = await findMember(botId, sender);
        const premTag = isPrem ? '\n⭐ *Bonus Premium aktif!*' : '';
        await reply(
          `🎁 *Daily Claim*${premTag}\n\n` +
          `+${base} base\n` +
          `+${bonus} bonus\n` +
          (isPrem ? `+50 limit\n` : '') +
          `\nTotal: ${formatNum(sesudah?.money ?? total)} 🪙\nLimit: ${sesudah?.lim ?? '-'}`
        );
      } catch (e) { await reply(`Gagal: ${rapikanError(e)}`); }
      return true;
    }

    case 'store': {
      const barisItem = item =>
        `${item.id}. *${item.name}* — ${formatNum(item.price)} 🪙\n   ${item.effect}` +
        `${item.lv ? ` _(gear Lv.${item.lv})_` : ''}` +
        `${item.kelas ? ` _(kelas: ${item.kelas})_` : ''}`;
      const grup = [
        ['⚔️ SENJATA — fighter: pedang · sihir: tongkat · support/heal: buku', i => i.type === 'weapon'],
        ['🛡️ ARMOR & JUBAH', i => i.type === 'armor'],
        ['🧪 RAMUAN & SIHIR', i => i.type === 'potion' || i.type === 'magic'],
        ['🥤 MINUMAN ENERGI', i => i.type === 'drink'],
        ['🔑 LAINNYA', i => i.type === 'special'],
      ];
      const list = grup
        .map(([judul, filter]) => {
          const isi = STORE_ITEMS.filter(filter).map(barisItem).join('\n');
          return isi ? `*${judul}*\n${isi}` : '';
        })
        .filter(Boolean)
        .join('\n\n');
      await reply(
        `🏪 *Toko RPG*\n\n${list}\n\n` +
        `Beli  : ${p}beli <nomor>\n` +
        `Pakai : ${p}pakai <nomor>  _(potion / minuman)_\n` +
        `Gear rusak diperbaiki dengan ${p}repair`
      );
      return true;
    }

    case 'beli': {
      try {
        const id = parseInt((args[0] || '').trim(), 10);
        const item = STORE_ITEMS.find(i => i.id === id);
        if (!item) { await reply(`❌ Item nomor *${args[0] || '-'}* tidak ada di toko.\n\nLiat daftar: ${p}store`); return true; }

        const member = await getOrCreateMember(botData.id, sender, pushName);
        if ((Number(member.money) || 0) < item.price) {
          await reply(`❌ Money tidak cukup!\n\nHarga: *${formatNum(item.price)}*\nMoney kamu: *${formatNum(member.money || 0)}*`);
          return true;
        }

        const data = bacaJson(member);
        const inv  = bacaItem(member);
        inv[String(item.id)] = (Number(inv[String(item.id)]) || 0) + 1;

        const fields = { money: (Number(member.money) || 0) - item.price };
        let info = '';

        // Gear: langsung dipakai kalau lebih bagus ATAU gear lama udah rusak.
        // gear lama tetap dihitung walau dur 0 — kalau nggak, beli
        // Lv.1 pas rusak bikin "turun pangkat" dari Lv.3.
        if (item.type === 'weapon' || item.type === 'armor') {
          const slot   = item.type;
          const lvLama = gearLevel(member, slot);
          const rusak  = lvLama >= 1 && !gearAktif(member, slot);
          const sama   = item.lv === lvLama && (gearItem(member, slot) || {}).id !== item.id;
          if (item.lv > lvLama || rusak || sama) {
            pasangGear(data, slot, item.lv, DUR_MAKS, item.id);
            info = `\n\n${emojiItem(item)} *${item.name} langsung dipakai* (Lv.${item.lv}, dur ${DUR_MAKS}%).`;
          } else {
            info = `\n\n📦 Disimpan di inventory — gear Lv.${item.lv} nggak lebih bagus dari Lv.${lvLama} yang kamu pakai.`;
          }
        } else if (item.type === 'potion') {
          info = `\n\n🧪 Pakai dengan: ${p}pakai ${item.id}`;
        } else if (item.type === 'drink') {
          info = `\n\n🥤 Minum dengan: ${p}pakai ${item.id}`;
        }

        data[KEY_ITEM] = inv;
        fields.hewan_json = JSON.stringify(data);
        await updateMember(botData.id, sender, fields);

        await reply(
          `✅ *${item.name}* dibeli!\n\n` +
          `💸 Bayar : *${formatNum(item.price)}* 🪙\n` +
          `💰 Money : *${formatNum(fields.money)}*` + info
        );
      } catch (e) { await reply(`Gagal beli: ${rapikanError(e)}`); }
      return true;
    }

    // ── buyprem — beli premium pakai Money ────────────────────────────────
    case 'buyprem': {
      try {
        const botId = botData.id;
        const hariArg = parseInt((args[0] || '').trim(), 10);
        const hari = (!isNaN(hariArg) && hariArg > 0) ? hariArg : 1;
        if (hari > 365) { await reply('❌ Maksimal 365 hari sekali beli.'); return true; }

        const HARGA_PREM = 500000; // Money per hari premium
        const harga = HARGA_PREM * hari;

        const member = await getOrCreateMember(botId, sender, pushName);
        if (!member) { await reply('❌ User tidak valid.'); return true; }

        // Perpanjang dari expired lama kalau premium masih aktif, bukan dari
        // sekarang — biar hari yang dibayar nggak kebuang.
        const expLama = member.premium_expired ? new Date(member.premium_expired) : null;
        const masihPrem = member.premium === 1 && expLama && expLama > new Date();
        const base = masihPrem ? expLama.getTime() : Date.now();
        const baru = new Date(base + hari * 86400000);

        const ok = await db.rpg.beliPaket(botId, sender, { harga, absolut: { premium: 1, premium_expired: baru } });
        if (!ok) {
          const m2 = await findMember(botId, sender);
          await reply(
            `❌ Money tidak cukup!\n\n` +
            `Harga: *${formatNum(harga)}* 🪙 (${hari} hari)\n` +
            `Money kamu: *${formatNum(m2?.money || 0)}* 🪙\n\n` +
            `Cari Money pakai ${p}kerja, ${p}mancing, atau ${p}daily.`
          );
          return true;
        }
        const sesudah = await findMember(botId, sender);
        await reply(
          `⭐ *Premium aktif — dibayar pakai Money!*\n\n` +
          `+${hari} hari premium\nExpired: *${baru.toLocaleDateString('id-ID')}*\n\n` +
          `💰 Money: *${formatNum(sesudah?.money ?? 0)}* 🪙`
        );
      } catch (e) { await reply(`Gagal: ${rapikanError(e)}`); }
      return true;
    }

    // ── buylimit — beli limit pakai Money ─────────────────────────────────
    case 'buylimit': {
      try {
        const botId = botData.id;
        const jumlahArg = parseInt((args[0] || '').trim(), 10);
        const jumlah = (!isNaN(jumlahArg) && jumlahArg > 0) ? jumlahArg : 10;
        if (jumlah > 200) { await reply('❌ Maksimal 200 limit sekali beli.'); return true; }

        const HARGA_LIM = 200; // Money per 1 limit
        const harga = HARGA_LIM * jumlah;

        const member = await getOrCreateMember(botId, sender, pushName);
        if (!member) { await reply('❌ User tidak valid.'); return true; }

        const ok = await db.rpg.beliPaket(botId, sender, { harga, tambah: { lim: jumlah } });
        if (!ok) {
          const m2 = await findMember(botId, sender);
          await reply(
            `❌ Money tidak cukup!\n\n` +
            `Harga: *${formatNum(harga)}* 🪙 (${jumlah} limit)\n` +
            `Money kamu: *${formatNum(m2?.money || 0)}* 🪙\n\n` +
            `Cari Money pakai ${p}kerja, ${p}mancing, atau ${p}daily.`
          );
          return true;
        }
        const sesudah = await findMember(botId, sender);
        await reply(
          `🔋 *Limit ditambahkan!*\n\n` +
          `+${jumlah} limit\nLimit sekarang: *${sesudah?.lim ?? jumlah}*\n\n` +
          `💰 Money: *${formatNum(sesudah?.money ?? 0)}* 🪙`
        );
      } catch (e) { await reply(`Gagal: ${rapikanError(e)}`); }
      return true;
    }

    case 'inventory': {
      try {
        const m    = await getOrCreateMember(botData.id, sender, pushName);
        if (!m) { await reply('Tas lu belum kebaca nih — coba ulang sebentar lagi.'); return true; }
        const inv  = bacaItem(m);
        const rows = Object.entries(inv)
          .map(([id, n]) => {
            const item = STORE_ITEMS.find(i => String(i.id) === String(id));
            return { nama: item ? item.name : `Item #${id}`, n: Number(n) || 0, id };
          })
          .filter(r => r.n > 0)
          .sort((a, b) => a.nama.localeCompare(b.nama));

        const daftar = rows.length
          ? rows.map(r => `• *${r.nama}* ×${r.n}`).join('\n')
          : '_Kosong. Belanja dulu di ' + p + 'store_';

        await reply(
          `🎒 *Inventory*\n\n${daftar}\n\n` +
          `🗡️ Senjata : ${statGear(m, 'weapon')}\n` +
          `🛡️ Armor : ${statGear(m, 'armor')}\n` +
          `⚡ Energi : ${barEnergi(energiSekarang(m))}`
        );
      } catch (e) { await reply(`Gagal: ${rapikanError(e)}`); }
      return true;
    }

    case 'pakai': {
      try {
        const id = parseInt((args[0] || '').trim(), 10);
        const item = STORE_ITEMS.find(i => i.id === id);
        if (!item || item.type === 'magic' || item.type === 'special') {
          await reply(`❓ ${item ? `*${item.name}* belum bisa dipakai` : `Item nomor *${args[0] || '-'}* nggak ada`}.\n\nLiat daftar: ${p}store`);
          return true;
        }

        const m   = await getOrCreateMember(botData.id, sender, pushName);
        const inv = bacaItem(m);
        const punya = Number(inv[String(item.id)]) || 0;
        if (punya < 1) { await reply(`❌ Kamu nggak punya *${item.name}*.\n\nBeli dulu: ${p}beli ${item.id}`); return true; }

        const data = bacaJson(m);
        const fields = {};
        let txt;

        if (item.type === 'weapon' || item.type === 'armor') {
          const slot   = item.type;
          const lvLama = gearLevel(m, slot);
          const sama   = item.lv === lvLama && (gearItem(m, slot) || {}).id !== item.id;
          if (item.lv < lvLama || (item.lv === lvLama && !sama)) {
            await reply(`❌ ${slot === 'weapon' ? 'Senjata' : 'Armor'} kamu udah *Lv.${lvLama}* — lebih bagus dari *${item.name}* (Lv.${item.lv}).`);
            return true;
          }
          pasangGear(data, slot, item.lv, DUR_MAKS, item.id);
          txt = `${emojiItem(item)} *${item.name}* dipasang — Lv.${item.lv}, dur *${DUR_MAKS}%*`;
        } else if (item.type === 'drink') {
          const energi = energiSekarang(m);            // sudah termasuk regen
          if (energi >= ENERGI_MAKS) {
            await reply(`⚡ Energi kamu masih *penuh* (${ENERGI_MAKS}/${ENERGI_MAKS}).\n\nSimpan *${item.name}*-nya dulu, minum kalau energinya sudah berkurang.`);
            return true;                                // item tidak dikonsumsi
          }
          const energiBaru = Math.min(ENERGI_MAKS, energi + (Number(item.energi) || 0));
          fields.energi = energiBaru;
          fields.last_energi = new Date().toISOString().slice(0, 19).replace('T', ' ');
          txt = `🥤 *${item.name}* diminum!\n⚡ Energi: *${barEnergi(energiBaru)}* (+${energiBaru - energi})`;
        } else {
          const hpBaru = Math.min(100, (Number(m.healt) || 0) + 50);
          fields.healt = hpBaru;
          txt = `🧪 *${item.name}* diminum!\n❤️ Health: *${hpBaru}/100*`;
        }

        inv[String(item.id)] = punya - 1;
        if (inv[String(item.id)] < 1) delete inv[String(item.id)];
        data[KEY_ITEM] = inv;
        fields.hewan_json = JSON.stringify(data);
        await updateMember(botData.id, sender, fields);

        await reply(`${txt}\n🎒 Sisa : *${punya - 1}*`);
      } catch (e) { await reply(`Gagal: ${rapikanError(e)}`); }
      return true;
    }

    case 'repair': {
      try {
        const m = await getOrCreateMember(botData.id, sender, pushName);
        const data = bacaJson(m);

        const perlu = ['weapon', 'armor'].filter(slot => {
          const lv = gearLevel(m, slot);
          return lv > 0 && gearDur(m, slot) < DUR_MAKS;
        });

        if (!perlu.length) {
          const punya = ['weapon', 'armor'].filter(slot => gearLevel(m, slot) > 0);
          await reply(punya.length
            ? `✅ Gear kamu masih utuh semua — nggak ada yang perlu diperbaiki.`
            : `❌ Kamu belum punya gear.\n\nBeli dulu di ${p}store`);
          return true;
        }

        const rincian = perlu.map(slot => {
          const lv  = gearLevel(m, slot);
          const dur = gearDur(m, slot);
          const it  = gearItem(m, slot);
          return { slot, lv, dur, it, nama: it ? it.name : (slot === 'weapon' ? 'Senjata' : 'Armor'),
                   biaya: biayaRepair(slot, lv, it ? it.id : 0) };
        });
        const total = rincian.reduce((s, r) => s + r.biaya, 0);

        if ((Number(m.money) || 0) < total) {
          const list = rincian.map(r => `• ${r.slot === 'weapon' ? '🗡️' : '🛡️'} ${r.nama} Lv.${r.lv} (dur ${r.dur}%) — *${formatNum(r.biaya)}* 🪙`).join('\n');
          await reply(
            `❌ Money kamu nggak cukup buat benerin semua gear.\n\n${list}\n\n` +
            `Total butuh: *${formatNum(total)}* 🪙\nMoney kamu: *${formatNum(m.money || 0)}*`
          );
          return true;
        }

        const list = rincian.map(r => {
          const nama = `${r.slot === 'weapon' ? '🗡️' : '🛡️'} ${r.nama}`;
          pasangGear(data, r.slot, r.lv, DUR_MAKS, r.it ? r.it.id : 0);
          return `• ${nama} Lv.${r.lv} → dur *${DUR_MAKS}%* (_-${formatNum(r.biaya)}_ 🪙)`;
        }).join('\n');

        data[KEY_ITEM] = bacaItem(m);
        await updateMember(botData.id, sender, {
          money: (Number(m.money) || 0) - total,
          hewan_json: JSON.stringify(data),
        });

        await reply(
          `🔧 *Gear diperbaiki!*\n\n${list}\n\n` +
          `💸 Total : *${formatNum(total)}* 🪙\n` +
          `💰 Money : *${formatNum((Number(m.money) || 0) - total)}*`
        );
      } catch (e) { await reply(`Gagal repair: ${rapikanError(e)}`); }
      return true;
    }

    case 'topkoin': {
      // Khusus premium
      if (!ctx.isPremium) {
        await reply(mess.onlyPremium);
        return true;
      }
      try {
        const rows = await db.rpg.topKaya(botData.id);
        if (rows.length === 0) { await reply('Belum ada data RPG'); return true; }
        const list     = rows.map((r, i) => `${i + 1}. @${resolveMentionNum(r.jid)} — ${formatNum(r.money)} 🪙`).join('\n');
        const mentions = rows.map(r => r.jid);
        await client.message.send(jid, `🏆 *Top Money*\n\n${list}`, { mentions: mentions });
      } catch (e) { await reply(`Gagal: ${rapikanError(e)}`); }
      return true;
    }

    // ── suitpvp ───────────────────────────────────────────────────────────────
    // `.suit` sekarang milik plugins/17-arena.js (pilih lewat DM).
    case 'suitpvp': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }

      const SUIT_TIMEOUT = 90000;
      const SUIT_WIN_REWARD = 500;
      const EMOJI_MAP = { batu: '✊', gunting: '✌️', kertas: '✋' };

      const mentioned = getMentioned(ctx);
      const target = mentioned[0];

      if (!target) {
        await reply(`✊✌️✋ *SUIT PvP*\n\n> Tag orang yang mau kamu tantang!\n\nContoh: ${p}suitpvp @628xxx`);
        return true;
      }
      if (target === sender) {
        await reply('❌ Tidak bisa menantang diri sendiri!');
        return true;
      }

      // Cek apakah sender sudah dalam game
      const senderInGame = [...suitGames.values()].find(r => r.jid === jid && [r.p, r.p2].includes(sender));
      if (senderInGame) {
        await reply('❌ Kamu masih dalam game suit! Selesaikan dulu.');
        return true;
      }

      // Cek apakah target sudah dalam game
      const targetInGame = [...suitGames.values()].find(r => r.jid === jid && [r.p, r.p2].includes(target));
      if (targetInGame) {
        await reply('❌ Orang itu sedang bermain suit dengan orang lain!');
        return true;
      }

      const roomId = `suit_${jid}_${Date.now()}`;
      const mentionP  = resolveMentionNum(sender);
      const mentionP2 = resolveMentionNum(target);

      const timeoutId = setTimeout(async () => {
        if (suitGames.has(roomId)) {
          suitGames.delete(roomId);
          await client.message.send(jid,
            `⏱️ *TIMEOUT!*\n\n@${mentionP2} tidak merespon dalam 90 detik!\nSuit dibatalkan.`,
            { mentions: [target] }
          );
        }
      }, SUIT_TIMEOUT);

      suitGames.set(roomId, {
        roomId, jid,
        p: sender, p2: target,
        pilih: null, pilih2: null,
        status: 'waiting',
        timeoutId,
      });

      await client.message.send(jid,
        `✊✌️✋ *SUIT PvP*\n\n@${mentionP} menantang @${mentionP2} untuk bermain suit!\n\nBalas dengan: *batu*, *gunting*, atau *kertas*\n⏱️ Waktu: 90 detik`,
        { mentions: [sender, target] }
      );
      return true;
    }

    // ── berburu / hunt ────────────────────────────────────────────────────────
    case 'berburu':
    case 'hunt': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply('❌ User tidak valid.'); return true; }

      // Cek cooldown 1 jam
      const sisaCd = cdRemain(member.last_berburu, 3600000);
      if (sisaCd > 0) {
        const h = Math.floor(sisaCd / 3600000);
        const m = Math.floor((sisaCd % 3600000) / 60000);
        const s = Math.floor((sisaCd % 60000) / 1000);
        await reply(`Sepertinya kamu sudah kecapean!\nIstirahat dulu sekitar *${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}* untuk bisa melanjutkan berburu.`);
        return true;
      }

      const energiAwal = energiSekarang(member);
      if (energiAwal < 20) { await reply(pesanEnergiKurang(energiAwal, 20)); return true; }

      // 12 hewan, random 0-9 masing-masing
      const HEWAN = ['🐂','🐅','🐘','🐐','🐼','🐊','🐃','🐮','🐒','🐗','🐖','🐓'];
      const NAMA  = ['banteng','harimau','gajah','kambing','panda','buaya','kerbau','sapi','monyet','babi_hutan','babi','ayam'];
      const hasil = HEWAN.map(() => Math.floor(Math.random() * 10));

      // Hitung nilai koin: tiap hewan punya harga berbeda
      const HARGA = [500,800,700,300,600,900,400,350,250,450,200,150];
      const totalKoin = hasil.reduce((acc, jml, i) => acc + jml * HARGA[i], 0);

      // TRANSAKSI: kunci baris, cek ulang cooldown, merge hewan_json, tulis
      // semuanya. `hewan_json` itu read-modify-write JSON — tidak bisa
      // diekspresikan `col = col + ?`, jadi butuh kunci baris supaya dua
      // berburu paralel tidak saling menimpa hasil hewan.
      const txHasil = await db.rpg.transaksi(botId, sender, 'money, hewan_json, last_berburu', async (kini, tx) => {
        if (kini && cdRemain(kini.last_berburu, 3600000) <= 0) {
          // ditulis sebagai kolom terpisah, JANGAN JSON.stringify(map
          // hasil `member.hewan_json` — nilainya bisa string kalau driver balikin
          // JSON mentah, dan JSON.stringify(string) = string ber-quote dobel.
          const hewanData = bacaJson(kini);
          NAMA.forEach((n, i) => { hewanData[n] = (Number(hewanData[n]) || 0) + hasil[i]; });
          await tx.tambah({ money: totalKoin });
          await tx.set({ hewan_json: JSON.stringify(hewanData), energi: energiAwal - 20 });
          await tx.sekarang('last_berburu', 'last_energi');
          return true;
        }
        return false;
      });
      const dapat = txHasil.ok && txHasil.hasil === true;
      if (!dapat) {
        await reply(`Sepertinya kamu sudah kecapean!\n\nCoba lagi nanti.`);
        return true;
      }

      const sesudah = await findMember(botId, sender);

      // Kirim animasi 3 pesan dengan setTimeout
      await reply('🏹 Sedang mencari mangsa...');
      setTimeout(async () => {
        try { await client.message.send(jid, 'Mendapatkan sasaran! 🎯'); } catch {}
      }, 3000);
      setTimeout(async () => {
        try {
          const baris1 = `${HEWAN[0]} = [ ${hasil[0]} ]         ${HEWAN[6]} = [ ${hasil[6]} ]`;
          const baris2 = `${HEWAN[1]} = [ ${hasil[1]} ]         ${HEWAN[7]} = [ ${hasil[7]} ]`;
          const baris3 = `${HEWAN[2]} = [ ${hasil[2]} ]         ${HEWAN[8]} = [ ${hasil[8]} ]`;
          const baris4 = `${HEWAN[3]} = [ ${hasil[3]} ]         ${HEWAN[9]} = [ ${hasil[9]} ]`;
          const baris5 = `${HEWAN[4]} = [ ${hasil[4]} ]         ${HEWAN[10]} = [ ${hasil[10]} ]`;
          const baris6 = `${HEWAN[5]} = [ ${hasil[5]} ]         ${HEWAN[11]} = [ ${hasil[11]} ]`;
          await client.message.send(jid,
            `• *Hasil Berburu*\n\n*${baris1}*\n*${baris2}*\n*${baris3}*\n*${baris4}*\n*${baris5}*\n*${baris6}*\n\n💰 Nilai: *+${formatNum(totalKoin)}*\nTotal: *${formatNum(sesudah?.money ?? '-')}*\n⚡ Energi sisa: *${energiAwal - 20}*`
          );
        } catch {}
      }, 6000);
      return true;
    }

    // ── bertarung / fight ─────────────────────────────────────────────────────
    case 'bertarung':
    case 'fight': {
      if (!isGroup) { await reply('Bertarung hanya bisa dilakukan di grup!'); return true; }
      const botId    = botData.id;
      const mentioned = getMentioned(ctx);
      const opponent = mentioned[0];
      if (!opponent) { await reply(`Penggunaan: ${p}bertarung @user`); return true; }
      if (opponent === sender) { await reply('❌ Tidak bisa bertarung dengan diri sendiri!'); return true; }

      const member = await getOrCreateMember(botId, sender, pushName);
      const oppRow = await getOrCreateMember(botId, opponent, resolveMentionNum(opponent));

      // Cooldown 10 detik
      const cdSisa = cdRemain(member.last_bertarung, 10000);
      if (cdSisa > 0) {
        await reply(`Tunggu *${Math.ceil(cdSisa / 1000)} detik* sebelum bertarung lagi!`);
        return true;
      }

      // Bet random 10.000 – 500.000 koin
      const bet = Math.floor(Math.random() * 490001) + 10000;
      if ((Number(member.money) || 0) < bet) {
        await reply(`❌ Money tidak cukup untuk bertarung!\nDibutuhkan: *${formatNum(bet)}*\nMoney kamu: *${formatNum(member.money || 0)}*`);
        return true;
      }

      const ALASAN_MENANG = [
        'berhasil menggunakan kekuatan elemental untuk menghancurkan pertahanan lawan',
        'melancarkan serangan mematikan dengan gerakan akrobatik yang membingungkan lawan',
        'bermain cerdas dan memanfaatkan kelengahan lawan',
        'bot merasa kasihan dan memberikan kemenangan',
        'melawan orang yang kurang beruntung hari ini',
      ];
      const ALASAN_KALAH = [
        'lengah di saat kritis dan terkena serangan telak',
        'kurang latihan sehingga kewalahan menghadapi lawan',
        'terlalu percaya diri dan akhirnya keok',
        'kesialan menghampiri di momen genting',
        'kalah strategi dari lawan yang lebih berpengalaman',
      ];

      const senderMention  = resolveMentionNum(sender);
      const opponentMention = resolveMentionNum(opponent);

      await react('⚔️');
      await reply('Mempersiapkan arena...');

      setTimeout(async () => {
        try { await client.message.send(jid, 'Bertarung... ⚔️'); } catch {}
      }, 2000);

      setTimeout(async () => {
        try {
          // Skill atk nambah peluang menang — biar naikin skill kerasa.
          const skA = bacaSkill(member).atk, skB = bacaSkill(oppRow).atk;
          const menang  = Math.random() < (skA + 10) / (skA + skB + 20);
          const alasan  = menang
            ? ALASAN_MENANG[Math.floor(Math.random() * ALASAN_MENANG.length)]
            : ALASAN_KALAH[Math.floor(Math.random() * ALASAN_KALAH.length)];

          const winnerMoney = (Number(menang ? member.money : oppRow.money) || 0) + bet;
          const loserMoney  = Math.max(0, (Number(menang ? oppRow.money : member.money) || 0) - bet);

          if (menang) {
            await updateMember(botId, sender,   { money: winnerMoney, last_bertarung: new Date().toISOString().slice(0,19).replace('T',' ') });
            await updateMember(botId, opponent, { money: loserMoney });
          } else {
            await updateMember(botId, opponent, { money: winnerMoney });
            await updateMember(botId, sender,   { money: loserMoney, last_bertarung: new Date().toISOString().slice(0,19).replace('T',' ') });
          }

          const winnerJid  = menang ? sender : opponent;
          const winnerName = menang ? pushName : resolveMentionNum(opponent);

          let txt = `⚔️ *HASIL BERTARUNG*\n\n`;
          txt += `@${senderMention} vs @${opponentMention}\n\n`;
          txt += menang
            ? `🏆 *@${senderMention} MENANG!*\n${alasan}\n\n+${formatNum(bet)}\nKoin kamu: *${formatNum(winnerMoney)}*`
            : `💀 *@${senderMention} KALAH!*\n${alasan}\n\n-${formatNum(bet)}\nKoin kamu: *${formatNum(loserMoney)}*`;

          await client.message.send(jid, txt, { mentions: [sender, opponent] });
        } catch {}
      }, 4000);
      return true;
    }

    // ── lamarkerja ────────────────────────────────────────────────────────────
    case 'lamarkerja': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const JOB_LIST = {
        'gojek':               { minLevel: 1,  gaji: { min: 50000,  max: 100000  } },
        'kurir':               { minLevel: 1,  gaji: { min: 60000,  max: 200000  } },
        'sopir':               { minLevel: 1,  gaji: { min: 60000,  max: 200000  } },
        'karyawan indomaret':  { minLevel: 5,  gaji: { min: 100000, max: 300000  } },
        'kantoran':            { minLevel: 10, gaji: { min: 150000, max: 400000  } },
        'dokter':              { minLevel: 20, gaji: { min: 200000, max: 600000  } },
        'frontend developer':  { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'web developer':       { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'backend developer':   { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'fullstack developer': { minLevel: 20, gaji: { min: 250000, max: 700000  } },
        'game developer':      { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'pemain sepak bola':   { minLevel: 10, gaji: { min: 150000, max: 500000  } },
        'trader':              { minLevel: 10, gaji: { min: 100000, max: 800000  } },
        'hunter':              { minLevel: 5,  gaji: { min: 80000,  max: 300000  } },
        'polisi':              { minLevel: 30, gaji: { min: 300000, max: 500000  } },
      };

      const jobInput = args.join(' ').toLowerCase().trim();
      if (!jobInput || !JOB_LIST[jobInput]) {
        const list = Object.keys(JOB_LIST).map((j, i) =>
          `${i+1}. ${j.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')} (min level ${JOB_LIST[j].minLevel})`
        ).join('\n');
        await reply(`乂 *LIST JOB*\n\n${list}\n\nContoh: ${p}lamarkerja gojek`);
        return true;
      }

      const jobData = JOB_LIST[jobInput];
      if ((member.level || 1) < jobData.minLevel) {
        await reply(`❌ Level kamu belum cukup!\n\nDibutuhkan level *${jobData.minLevel}*, kamu baru level *${member.level || 1}*`);
        return true;
      }

      const kapital = jobInput.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
      await updateMember(botId, sender, { job: jobInput, jobexp: 0 });
      await reply('Sedang memproses lamaran...');
      setTimeout(async () => {
        try {
          await client.message.send(jid,
            `🎉 *Selamat, lamaran kerja kamu diterima!*\n\n` +
            `💼 Pekerjaan: *${kapital}*\n` +
            `⭐ Level min : ${jobData.minLevel}\n` +
            `💰 Gaji     : ${formatNum(jobData.gaji.min)}–${formatNum(jobData.gaji.max)}/hari\n\n` +
            `Ketik ${p}job untuk melihat detail pekerjaan.\nKetik ${p}gajian untuk ambil gaji harian.`
          );
        } catch {}
      }, 3000);
      return true;
    }

    // ── job ───────────────────────────────────────────────────────────────────
    case 'job': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      if (!member.job || member.job === 'Pengangguran') {
        await reply(`❌ Kamu belum punya pekerjaan!\n\nKetik ${p}lamarkerja untuk melamar pekerjaan.`);
        return true;
      }

      const kapital = member.job.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
      await reply(
        `💼 *JOB INFO*\n\n` +
        `👤 Nama       : *${member.name || pushName}*\n` +
        `💼 Pekerjaan  : *${kapital}*\n` +
        `📊 Job EXP    : *${member.jobexp || 0}%* / 500%\n\n` +
        `Job EXP meningkat setiap kamu mengambil gaji.\nKetik ${p}gajian untuk ambil gaji harian.`
      );
      return true;
    }

    // ── gajian ────────────────────────────────────────────────────────────────
    case 'gajian': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      if (!member.job || member.job === 'Pengangguran') {
        await reply(`❌ Kamu belum punya pekerjaan!\n\nKetik ${p}lamarkerja untuk melamar pekerjaan.`);
        return true;
      }

      // Cooldown 24 jam
      const sisaCd = cdRemain(member.last_gajian, 86400000);
      const now    = Date.now();

      if (sisaCd > 0) {
        const h = Math.floor(sisaCd / 3600000);
        const m = Math.floor((sisaCd % 3600000) / 60000);
        const s = Math.floor((sisaCd % 60000) / 1000);
        await reply(`Kamu sudah ambil gaji hari ini!\nTunggu *${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}* lagi.`);
        return true;
      }

      const JOB_GAJI = {
        'gojek': {min:50000,max:100000}, 'kurir': {min:60000,max:200000},
        'sopir': {min:60000,max:200000}, 'karyawan indomaret': {min:100000,max:300000},
        'kantoran': {min:150000,max:400000}, 'dokter': {min:200000,max:600000},
        'frontend developer': {min:180000,max:600000}, 'web developer': {min:180000,max:600000},
        'backend developer': {min:180000,max:600000}, 'fullstack developer': {min:250000,max:700000},
        'game developer': {min:180000,max:600000}, 'pemain sepak bola': {min:150000,max:500000},
        'trader': {min:100000,max:800000}, 'hunter': {min:80000,max:300000},
        'polisi': {min:300000,max:500000},
      };

      const gData   = JOB_GAJI[member.job] || { min: 50000, max: 100000 };
      const gaji    = Math.floor(Math.random() * (gData.max - gData.min + 1)) + gData.min;
      const kapital = member.job.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

      // UPDATE bersyarat: cooldown di WHERE. `jobexp` dibatasi 500 di SQL
      // (LEAST) supaya tidak perlu baca-ubah-tulis di JS.
      const batas = new Date(Date.now() - 86400000);
      const res = await db.rpg.gajian(botId, sender, gaji, batas);
      if (res.affectedRows !== 1) {
        await reply(`Kamu sudah ambil gaji hari ini!\n\nTunggu sampai besok.`);
        return true;
      }

      const sesudah = await findMember(botId, sender);
      const jobexp = Number(sesudah?.jobexp) || 0;

      await reply(
        `💼 *GAJIAN*\n\n` +
        `👤 ${member.name || pushName}\n` +
        `💼 Pekerjaan : *${kapital}*\n` +
        `💰 Gaji      : *+${formatNum(gaji)}*\n` +
        `📊 Job EXP   : *${jobexp}%* / 500%\n\n` +
        `Total: *${formatNum(sesudah?.money ?? '-')}*\n` +
        `⚡ Energi sisa: *${energiSekarang(sesudah || member)}*`
      );
      return true;
    }

    // ── dungeon ───────────────────────────────────────────────────────────────
    case 'dungeon': {
      if (!isGroup) { await reply('Dungeon hanya bisa dimainkan di grup!'); return true; }
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const roomName = args.join(' ').trim() || null;

      // Cek syarat: gear Lv >= 1 & durability masih ada, healt >= 90
      // pakai gearDipakai(), BUKAN gearLevel() — gear rusak (dur 0)
      // levelnya masih > 0, jadi gate-nya bocor kalau pakai level doang.
      const sword = gearDipakai(member, 'weapon');
      const armor = gearDipakai(member, 'armor');
      const healt = Number(member.healt) || 100;

      if (sword < 1) {
        await reply(
          gearLevel(member, 'weapon') >= 1
            ? `💥 *Senjatamu rusak!* Perbaiki dulu: ${p}repair`
            : `⚔️ Kamu butuh *senjata* untuk masuk dungeon!\n\nBeli dulu di ${p}store`
        );
        return true;
      }
      if (armor < 1) {
        await reply(
          gearLevel(member, 'armor') >= 1
            ? `💥 *Armormu rusak!* Perbaiki dulu: ${p}repair`
            : `🛡️ Kamu butuh *armor* untuk masuk dungeon!\n\nBeli dulu di ${p}store`
        );
        return true;
      }
      if (healt < 90) {
        await reply(`❤️ Health kamu terlalu rendah (*${healt}/100*)!\n\nMinum *Ramuan Health* (${p}beli 3 → ${p}pakai 3)`);
        return true;
      }

      // Cek cooldown
      const cdSisa = cdRemain(member.last_dungeon, 300000); // 5 menit cooldown
      if (cdSisa > 0) {
        const m = Math.floor(cdSisa / 60000);
        const s = Math.floor((cdSisa % 60000) / 1000);
        await reply(`Tunggu *${m}m ${s}d* sebelum masuk dungeon lagi!`);
        return true;
      }

      // Cek apakah sender sudah di dungeon
      const alreadyIn = [...dungeonRooms.values()].find(r =>
        [r.p1, r.p2, r.p3, r.p4].includes(sender)
      );
      if (alreadyIn) { await reply('Kamu masih di dalam Dungeon!'); return true; }

      // Energi dipotong TERAKHIR, setelah semua syarat lolos
      const cukupEnergi = await pakaiEnergi(botId, sender, member, 30);
      if (!cukupEnergi.ok) { await reply(pesanEnergiKurang(cukupEnergi.energi, 30)); return true; }

      // Cari room WAITING yang cocok
      const existingRoom = [...dungeonRooms.values()].find(r =>
        r.state === 'WAITING' && r.jid === jid && (roomName ? r.name === roomName : true)
      );

      if (existingRoom) {
        // Join room existing
        if (!existingRoom.p2) {
          existingRoom.p2 = sender;
        } else if (!existingRoom.p3) {
          existingRoom.p3 = sender;
        } else if (!existingRoom.p4) {
          existingRoom.p4 = sender;
        } else {
          await reply('Room dungeon sudah penuh (4 player)!');
          return true;
        }

        const players = [existingRoom.p1, existingRoom.p2, existingRoom.p3, existingRoom.p4].filter(Boolean);
        const playerMentions = players.map(p => `@${resolveMentionNum(p)}`).join(', ');
        await client.message.send(jid,
          `⚔️ *DUNGEON — ${existingRoom.name}*\n\n@${resolveMentionNum(sender)} bergabung!\n\nPlayer (${players.length}/4): ${playerMentions}\n\nKetik *gass* untuk mulai dungeon!`,
          { mentions: players }
        );
      } else {
        // Buat room baru
        const rName  = roomName || `Dungeon-${Date.now()}`;
        const roomId = `dungeon-${Date.now()}`;
        dungeonRooms.set(roomId, {
          id: roomId, jid, name: rName,
          p1: sender, p2: null, p3: null, p4: null,
          state: 'WAITING',
        });

        await client.message.send(jid,
          `⚔️ *DUNGEON DIBUKA!*\n\n` +
          `🏰 Room  : *${rName}*\n` +
          `👤 Host  : @${resolveMentionNum(sender)}\n\n` +
          `Ketik *${p}dungeon ${rName}* untuk bergabung (max 4 player)\n` +
          `Ketik *gass* untuk mulai solo atau setelah ada teman bergabung!`,
          { mentions: [sender] }
        );
      }
      return true;
    }

    // ── leaderboard / lb ─────────────────────────────────────────────────────
    case 'leaderboard':
    case 'lb': {
      const botId = botData.id;
      const mode  = (args[0] || '').toLowerCase();
      const isLevel = mode === 'level' || mode === 'lvl';

      if (isLevel) {
        const rows = await db.rpg.topLevel(botId);
        if (!rows.length) { await reply('Belum ada data RPG.'); return true; }
        let txt = `🏆 *TOP LEVEL*\n\n`;
        rows.forEach((r, i) => {
          const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
          txt += `${medal} *${r.name || 'Unknown'}*\n   Level ${r.level} — ${formatNum(r.xp)} XP\n`;
        });
        txt += `\nKetik ${p}lb untuk top Money`;
        await reply(txt);
      } else {
        const rows = await db.rpg.topSaldo(botId);
        if (!rows.length) { await reply('Belum ada data RPG.'); return true; }
        let txt = `💰 *TOP MONEY*\n\n`;
        rows.forEach((r, i) => {
          const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
          const total = (Number(r.money) || 0) + (Number(r.bank_money) || 0);
          txt += `${medal} *${r.name || 'Unknown'}*\n   ${formatNum(total)}\n`;
        });
        txt += `\nKetik ${p}lb level untuk top level`;
        await reply(txt);
      }
      return true;
    }

    // ── tambang / kebon / tebang — cari bahan mentah ──────────────────────────
    case 'tambang': case 'kebon': case 'tebang': {
      return galiBahan({ reply, botData, sender, pushName }, command);
    }

    // ── bahan — lihat kantong bahan ───────────────────────────────────────────
    case 'bahan': {
      const member = await getOrCreateMember(botData.id, sender, pushName);
      const bahan  = bacaBahan(member);
      const pakai  = [];
      for (const r of RESEP) {
        const it = STORE_ITEMS.find(i => i.id === r.id);
        if (it) pakai.push(`> ${emojiItem(it)} *${it.name}* ← ${Object.entries(r.bahan).map(([n, j]) => `${n} ${bahan[n] || 0}/${j}`).join(', ')}`);
      }
      const isi = Object.entries(bahan).filter(([, j]) => j > 0);
      await reply(
        `乂 *🧺 B A H A N* 乂\n\n` +
        (isi.length ? isi.map(([n, j]) => `  ◦ *${n}* : ${formatNum(j)}`).join('\n')
                    : '  ◦ _(kosong — coba .tambang / .kebon / .tebang)_') +
        `\n\n乂 *🔨 R E S E P* 乂\n\n` + pakai.join('\n') +
        `\n\n> *${p}craft <nama>* untuk bikin`
      );
      return true;
    }

    // ── craft — ubah bahan jadi item ──────────────────────────────────────────
    case 'craft': {
      const nama = args.join(' ').trim().toLowerCase();
      const member = await getOrCreateMember(botData.id, sender, pushName);

      if (!nama) {
        await reply(
          `乂 *🔨 C R A F T* 乂\n\n` +
          RESEP.map(r => {
            const it = STORE_ITEMS.find(i => i.id === r.id);
            return it ? `> ${emojiItem(it)} *${it.name}* ← ${Object.entries(r.bahan).map(([n, j]) => `${n} ${j}`).join(', ')}` : null;
          }).filter(Boolean).join('\n') +
          `\n\nContoh: *${p}craft Pedang Kayu*`
        );
        return true;
      }

      const resep = RESEP.find(r => {
        const it = STORE_ITEMS.find(i => i.id === r.id);
        return it && it.name.toLowerCase() === nama;
      });
      if (!resep) {
        await reply(`❌ Resep *${args.join(' ')}* nggak ada. Lihat daftarnya: *${p}craft*`);
        return true;
      }

      const item  = STORE_ITEMS.find(i => i.id === resep.id);
      const bahan = bacaBahan(member);
      const kurang = Object.entries(resep.bahan).filter(([n, j]) => (bahan[n] || 0) < j);
      if (kurang.length) {
        await reply(
          `❌ Bahan buat *${item.name}* masih kurang:\n\n` +
          kurang.map(([n, j]) => `• *${n}* : ${bahan[n] || 0}/${j}`).join('\n') +
          `\n\nLihat bahanmu: *${p}bahan*`
        );
        return true;
      }

      for (const [n, j] of Object.entries(resep.bahan)) bahan[n] -= j;
      const data = bacaJson(member);
      const inv  = bacaItem(member);
      data[KEY_BAHAN] = bahan;
      inv[String(item.id)] = (Number(inv[String(item.id)]) || 0) + 1;
      data[KEY_ITEM] = inv;

      // Gear bikinan sendiri cuma kepasang kalau lebih bagus / yang lama rusak —
      // sama aturannya kayak `.beli`, biar nggak "turun pangkat".
      let info;
      if (item.type === 'weapon' || item.type === 'armor') {
        const lvLama = gearLevel(member, item.type);
        if (item.lv > lvLama || (lvLama >= 1 && !gearAktif(member, item.type))) {
          pasangGear(data, item.type, item.lv, DUR_MAKS, item.id);
          info = `\n\n${emojiItem(item)} *${item.name}* otomatis kepasang — Lv.${item.lv}, dur *${DUR_MAKS}%*.`;
        } else {
          info = `\n\n📦 Masuk tas — gear Lv.${item.lv} nggak lebih bagus dari Lv.${lvLama} yang kepasang.`;
        }
      } else {
        info = item.type === 'potion' ? `\n\n🧪 Pakai dengan: *${p}pakai ${item.id}*` : `\n\nCek tas: *${p}inventory*`;
      }
      await updateMember(botData.id, sender, { hewan_json: JSON.stringify(data) });

      await reply(
        `🔨 *C R A F T  S U K S E S*\n\n` +
        `${emojiItem(item)} *${item.name}* ×1\n\n` +
        `Bahan terpakai:\n` + Object.entries(resep.bahan).map(([n, j]) => `• ${n} −${j}  _(sisa ${bahan[n]})_`).join('\n') +
        info
      );
      return true;
    }

    // ── skill — stat yang dibeli pakai Money ─────────────────────────────────
    case 'skill': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const skill  = bacaSkill(member);
      const sub    = (args[0] || '').toLowerCase();
      const map    = { atk: 'atk', attack: 'atk', serang: 'atk',
                       def: 'def', defense: 'def', pertahanan: 'def',
                       spd: 'spd', speed: 'spd', kecepatan: 'spd',
                       hp: 'hp', health: 'hp', darah: 'hp' };
      const kunci  = map[sub];

      const daftar = () => Object.entries(SKILL_NAMA).map(([k, lbl]) =>
        `  ◦ ${lbl} : *${skill[k]}*  →  naik: *${formatNum(biayaSkill(skill[k]))}*`
      ).join('\n');

      if (!kunci) {
        await reply(
          `乂 *⚔️ S K I L L* 乂\n\n${daftar()}\n\n` +
          `  ◦ 👛 Kantong : *${formatNum(Number(member.money) || 0)}*\n` +
          `  ◦ 📊 Total   : *${formatNum((Number(member.money) || 0) + (Number(member.bank_money) || 0))}*\n\n` +
          `> *${p}skill <atk|def|spd|hp> [jumlah]* — boleh langsung 5 / 10 level\n` +
          `> Contoh: *${p}skill atk 10*\n` +
          `> Maks level: *${SKILL_MAKS}*`
        );
        return true;
      }

      if (skill[kunci] >= SKILL_MAKS) { await reply(`❌ ${SKILL_NAMA[kunci]} sudah mentok *${SKILL_MAKS}*.`); return true; }

      const minta = parseInt(args[1], 10) || 1;
      const uang  = Number(member.money) || 0;
      const rencana = hitungBeliSkill(skill[kunci], minta, uang);

      if (rencana.dapat < 1) {
        const harga1 = biayaSkill(skill[kunci]);
        await reply(
          `❌ Money tidak cukup!\n\n` +
          `Naik 1 level butuh *${formatNum(harga1)}*, kamu punya *${formatNum(uang)}*.`
        );
        return true;
      }

      const lvAwal = skill[kunci];
      skill[kunci] += rencana.dapat;
      const data = bacaJson(member);
      data[KEY_SKILL] = skill;
      await updateMember(botId, sender, { money: uang - rencana.biaya, hewan_json: JSON.stringify(data) });

      await reply(
        `⚔️ *S K I L L  N A I K*\n\n` +
        `${SKILL_NAMA[kunci]} → *${skill[kunci]}* (dari ${lvAwal}, +${rencana.dapat} level)\n` +
        `💸 Biaya: *${formatNum(rencana.biaya)}*\n` +
        `👛 Kantong: *${formatNum(uang - rencana.biaya)}*` +
        (rencana.dapat < rencana.target
          ? `\n\n⚠️ Cuma kebeli *${rencana.dapat}* dari *${rencana.target}* level — uangnya kurang.`
          : '') +
        (skill[kunci] >= SKILL_MAKS ? `\n🎉 Mentok di maks *${SKILL_MAKS}*.` : '')
      );
      return true;
    }

    // ── penjara — status sel, atau (khusus Polisi) kurung orang ──────────────
    case 'penjara': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const target = getMentioned(ctx)[0];

      if (!target) {
        const sisa = sisaPenjara(member);
        if (!sisa) { await reply(`🚔 *P E N J A R A*\n\n_sel kosong — kamu warga taat hukum._`); return true; }
        await reply(pesanPenjara(sisa, p));
        return true;
      }

      if (member.job !== 'polisi') {
        await reply(`🚫 Cuma *Polisi* yang boleh ngurung orang.\n\nKerja sebagai polisi: *${p}lamarkerja*`);
        return true;
      }
      if (target === sender) { await reply('❌ Nggak bisa nangkep diri sendiri.'); return true; }

      const korban = await getOrCreateMember(botId, target, resolveMentionNum(target));
      const kd     = bacaJson(korban);
      kd[KEY_JAIL] = Date.now() + 10 * 60000;
      await updateMember(botId, target, { hewan_json: JSON.stringify(kd) });
      await reply(
        `🚔 *D I T A N G K A P!*\n\n` +
        `@${resolveMentionNum(target)} dikurung *10 menit* oleh Polisi *${pushName}*.\n\n` +
        `> Tebus: *${p}bebaskan*`
      );
      return true;
    }

    // ── bebaskan — bayar tebusan biar keluar sel ─────────────────────────────
    case 'bebaskan': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const sisa   = sisaPenjara(member);
      if (!sisa) { await reply(`✅ Kamu nggak sedang di penjara.`); return true; }

      const biaya = 200 * Math.max(1, Math.ceil(sisa / 60000));
      if ((Number(member.money) || 0) < biaya) {
        await reply(`❌ Tebusan *${formatNum(biaya)}* — Money kamu cuma *${formatNum(Number(member.money) || 0)}*.\n\nTunggu aja *${Math.ceil(sisa / 60000)} menit* atau minta tolong teman.`);
        return true;
      }
      const data = bacaJson(member);
      delete data[KEY_JAIL];
      await updateMember(botId, sender, { money: (Number(member.money) || 0) - biaya, hewan_json: JSON.stringify(data) });
      await reply(`🔓 *B E B A S!*\n\nKamu bayar tebusan *${formatNum(biaya)}* dan keluar dari sel.`);
      return true;
    }

    // ── copet / maling / rampok — kejahatan + risiko masuk penjara ───────────
    case 'copet': case 'maling': case 'rampok': {
      const botId   = botData.id;
      const member  = await getOrCreateMember(botId, sender, pushName);
      const co      = KEJAHATAN[command];

      const sisaJail = sisaPenjara(member);
      if (sisaJail) { await reply(pesanPenjara(sisaJail, p)); return true; }

      const sisaCd = sisaCdJson(member, command);
      if (sisaCd > 0) {
        const m = Math.floor(sisaCd / 60000), d = Math.floor((sisaCd % 60000) / 1000);
        await reply(`${co.nama} masih panas. Sembunyi dulu *${m}m ${d}d*.`);
        return true;
      }

      const cukup = await pakaiEnergi(botId, sender, member, co.biaya);
      if (!cukup.ok) { await reply(pesanEnergiKurang(cukup.energi, co.biaya)); return true; }

      const data  = bacaJson(member);
      const skill = bacaSkill(member);
      setCdJson(data, command, co.cooldown);

      if (Math.random() < co.gagal) {
        // Gagal — hadiahnya masuk sel. Gerbang `CMD_RISIKO` yang nahan sisanya.
        data[KEY_JAIL] = Date.now() + co.hukuman * 60000;
        await updateMember(botId, sender, { hewan_json: JSON.stringify(data) });
        await reply(
          `🚨 *T E R T A N G K A P!*\n\n` +
          `Aksimu kepergok polisi. Kamu dibui *${co.hukuman} menit*.\n\n` +
          `> Tebus: *${p}bebaskan*`
        );
        return true;
      }

      const hasil = Math.floor(co.min + Math.random() * (co.max - co.min));
      const bonus = 1 + Math.floor(skill.atk / 20);
      const uang  = hasil * bonus;
      await updateMember(botId, sender, { money: (Number(member.money) || 0) + uang, hewan_json: JSON.stringify(data) });

      await reply(
        `${co.nama} — *BERHASIL*\n\n` +
        `💰 Dapat: *${formatNum(uang)}*\n` +
        `👛 Kantong: *${formatNum((Number(member.money) || 0) + uang)}*` +
        (bonus > 1 ? `\n\n> ⚔️ Attack *${skill.atk}* → bonus ×${bonus}` : '') +
        `\n\n_⚠️ Gagal = masuk penjara_`
      );
      return true;
    }

    // ── money / dompet / saldo ────────────────────────────────────────────────
    case 'money': {
      // Nampilin duit: di kantong + di bank. Transaksinya di `.atm`.
      const member = await getOrCreateMember(botData.id, sender, pushName);
      const dompet = Number(member.money) || 0;
      const bank   = Number(member.bank_money) || 0;
      await reply(
        `乂 *💰 M O N E Y* 乂\n\n` +
        `  ◦ *👛 Kantong* : ${formatNum(dompet)}\n` +
        `  ◦ *🏦 Bank*    : ${formatNum(bank)}\n` +
        `  ◦ *📊 Total*   : ${formatNum(dompet + bank)}\n\n` +
        `> *${p}atm <jumlah>* untuk nabung\n` +
        `> *${p}atm pull <jumlah>* untuk tarik\n` +
        `> *${p}atm all* / *${p}atm pull all* — semua sekaligus`
      );
      return true;
    }

    // ── bank / atm ────────────────────────────────────────────────────────────
    case 'bank':
    case 'atm': {
      const botId  = botData.id;
      const { aksi, jumlah: minta, semua } = bacaAtm(args);
      const member = await getOrCreateMember(botId, sender, pushName);
      const dompet = Number(member.money) || 0;
      const bank   = Number(member.bank_money) || 0;

      // `.atm` polos = nanya, bukan nampilin saldo (lihat saldo: `.money`)
      if (aksi === 'info') {
        await reply(
          `🏦 *ATM — mau ngapain?*\n\n` +
          `📥 *Setor* — taruh Money kantong ke bank\n` +
          `   ${p}atm 100 — setor 100\n` +
          `   ${p}atm all — setor SEMUA Money di kantong\n\n` +
          `📤 *Tarik* — ambil Money dari bank\n` +
          `   ${p}atm pull 100 — tarik 100\n` +
          `   ${p}atm pull all — tarik SEMUA dari bank\n\n` +
          `💡 Lihat saldo: *${p}money*\n` +
          `_Kantong: *${formatNum(dompet)}* | Bank: *${formatNum(bank)}*_`
        );
        return true;
      }

      if (aksi === 'setor') {
        const n = semua ? dompet : minta;
        if (!n || isNaN(n) || n <= 0) {
          await reply(semua
            ? `❌ Kantong kamu kosong, nggak ada yang bisa disetor.`
            : `Penggunaan: ${p}atm <jumlah>\natau: ${p}atm all — setor semua Money di kantong`);
          return true;
        }
        if (!semua && n < 10) { await reply('❌ Minimal simpan 10 Money!'); return true; }
        if (dompet < n) {
          await reply(`❌ Money di kantong nggak cukup!\n\nKantong: *${formatNum(dompet)}*`);
          return true;
        }
        await updateMember(botId, sender, { money: dompet - n, bank_money: bank + n });
        await reply(
          `🏦 *SETOR BANK*${semua ? ' (SEMUA)' : ''}\n\n` +
          `✅ *${formatNum(n)} Money* masuk bank!\n\n` +
          `👛 Kantong : *${formatNum(dompet - n)}*\n` +
          `🏦 Bank    : *${formatNum(bank + n)}*`
        );
        return true;
      }

      if (aksi === 'tarik') {
        const n = semua ? bank : minta;
        if (!n || isNaN(n) || n <= 0) {
          await reply(semua
            ? `❌ Bank kamu kosong, nggak ada yang bisa ditarik.`
            : `Penggunaan: ${p}atm pull <jumlah>\natau: ${p}atm pull all`);
          return true;
        }
        if (!semua && n < 10) { await reply('❌ Minimal tarik 10 Money!'); return true; }
        if (bank < n) {
          await reply(`❌ Saldo bank nggak cukup!\n\nBank: *${formatNum(bank)}*`);
          return true;
        }
        await updateMember(botId, sender, { money: dompet + n, bank_money: bank - n });
        await reply(
          `🏦 *TARIK BANK*${semua ? ' (SEMUA)' : ''}\n\n` +
          `✅ *${formatNum(n)} Money* ditarik ke kantong!\n\n` +
          `👛 Kantong : *${formatNum(dompet + n)}*\n` +
          `🏦 Bank    : *${formatNum(bank - n)}*`
        );
        return true;
      }

      await reply(
        `🏦 *ATM — Perintah*\n\n` +
        `${p}atm <jumlah> — setor ke bank (contoh: ${p}atm 100)\n` +
        `${p}atm all — setor SEMUA uang di kantong\n` +
        `${p}atm pull <jumlah> — tarik dari bank (contoh: ${p}atm pull 100)\n` +
        `${p}atm pull all — tarik semua dari bank\n` +
        `${p}bank simpan/tarik <jumlah> — sama aja\n\n` +
        `💡 Lihat saldo: *${p}money*`
      );
      return true;
    }

    // ── mancing ───────────────────────────────────────────────────────────────
    case 'mancing': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply('❌ User tidak valid.'); return true; }

      // Cek ramah di JS (biar pesannya spesifik), penjaga sebenarnya di DB.
      const sisaCd = cdRemain(member.last_mancing, MANCING_COOLDOWN);
      if (sisaCd > 0) {
        const mnt = Math.floor(sisaCd / 60000);
        const dtk = Math.floor((sisaCd % 60000) / 1000);
        await reply(`🎣 Joran masih basah!\n\nCoba lagi dalam *${mnt}m ${dtk}d*`);
        return true;
      }
      const energiAwal = energiSekarang(member);
      if (energiAwal < 15) { await reply(pesanEnergiKurang(energiAwal, 15)); return true; }

      // Animasi mancing (single message langsung)
      const ikan   = pickIkan();
      const reward = ikan.tier === 'Sampah' ? 0
        : Math.floor(Math.random() * (ikan.max - ikan.min + 1)) + ikan.min;
      const xpGet  = ikan.xp + (ctx.isPremium ? 2 : 0);

      // Hitung level up
      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // Satu query: cooldown + potong energi + reward. Tidak ada energi
      // terpotong tanpa imbalan kalau request paralel menang duluan.
      const dapat = await klaimBerEnergi(botId, sender, {
        kolomWaktu:  'last_mancing',
        ambangMs:    MANCING_COOLDOWN,
        biayaEnergi: 15,
        energiMaks:  ENERGI_MAKS,
        energiBaru:  energiAwal - 15,
        tambah:      { money: reward },
        absolut:     { xp: newXp, level: newLevel },
      });
      if (!dapat) {
        await reply(`🎣 Joran masih basah!\n\nCoba lagi nanti.`);
        return true;
      }

      const sesudah = await findMember(botId, sender);
      const TIER_LABELS = { Kecil: '🟢 Kecil', Sedang: '🟡 Sedang', Besar: '🟠 Besar', Langka: '🔴 Langka', Sampah: '⚫ Sampah' };

      let txt =
        `🎣 *MANCING*\n\n` +
        `${ikan.emoji} Dapat: *${ikan.nama}*\n` +
        `📦 Tier : ${TIER_LABELS[ikan.tier]}\n`;

      if (ikan.tier === 'Sampah') {
        txt += `\n😅 Wah, dapat sampah! Lebih beruntung next time~`;
      } else {
        txt +=
          `💰 Nilai: *+${formatNum(reward)}*\n` +
          `✨ XP   : *+${xpGet} XP*`;
        if (newLevel > (member.level || 1)) {
          txt += `\n\n🎉 *LEVEL UP!* Naik ke level *${newLevel}* (${getRankByLevel(newLevel)})`;
        }
        if (ctx.isPremium) txt += `\n⭐ Bonus XP premium diterapkan!`;
        txt += `\n\nTotal: *${formatNum(sesudah?.money ?? '-')}*\n⚡ Energi sisa: *${energiAwal - 15}*`;
      }

      await reply(txt);
      return true;
    }

    // ── uptname — ganti nama user (auto-register friendly) ──────────────────
    case 'uptname': {
      const botId = botData.id;

      // Owner bisa ganti nama orang lain via mention/reply
      let targetJid  = sender;
      let targetLabel = 'dirimu';
      if (ctx.isOwner) {
        const mentioned = ctx.mentions?.[0];
        const quotedJid = ctx.quoted?.sender;
        if (mentioned) {
          targetJid    = mentioned;
          targetLabel  = `@${mentioned.split('@')[0]}`;
        } else if (quotedJid) {
          targetJid    = quotedJid;
          targetLabel  = `@${quotedJid.split('@')[0]}`;
        }
      }

      let nama = args.join(' ').trim();
      // Tanpa argumen → pakai pushName si target (sinkron sama nama WA sekarang)
      if (!nama) {
        const isSelf = targetJid === sender;
        const srcName = isSelf ? (pushName || 'User') : (ctx.pushName || 'User');
        const baseName = srcName.replace(/[^a-zA-Z0-9 ]/g, '').trim().slice(0, 20);
        nama = baseName || 'User';
      }

      if (nama.length < 3 || nama.length > 30) { await reply('❌ Nama harus 3–30 karakter!'); return true; }

      // Auto-buat row kalau belum ada, lalu set nama
      await getOrCreateMember(botId, targetJid, nama);
      await db.rpg.setName(botId, targetJid, nama);

      await reply(
        `✅ *Nama berhasil diubah!*\n\n` +
        `👤 ${targetLabel === 'dirimu' ? 'Namamu sekarang' : `Nama ${targetLabel} sekarang`}: *${nama}*`
      );
      return true;
    }

    // ── unreg ─────────────────────────────────────────────────────────────────
    case 'unreg': {
      const botId = botData.id;

      // Owner bisa unreg target via mention/reply, user biasa unreg diri sendiri
      let targetJid  = sender;
      let targetLabel = 'dirimu sendiri';

      if (ctx.isOwner) {
        const mentioned = ctx.mentions?.[0];
        const quotedJid = ctx.quoted?.sender;
        if (mentioned) {
          targetJid   = mentioned;
          targetLabel = `@${mentioned.split('@')[0]}`;
        } else if (quotedJid) {
          targetJid   = quotedJid;
          targetLabel = `@${quotedJid.split('@')[0]}`;
        }
      }

      const checkRows = [await db.rpg.find(botId, targetJid)];

      if (!checkRows[0] || !checkRows[0].registered) {
        await reply(`❌ ${targetJid === sender ? 'Kamu' : targetLabel} belum terdaftar!`);
        return true;
      }

      const namaTarget = checkRows[0].name || targetLabel;

      // Reset data — hapus registered dan nama, reset semua stat
      await db.rpg.unreg(botId, targetJid);

      if (targetJid === sender) {
        await reply(`✅ Akunmu (*${namaTarget}*) telah dihapus dari bot ini.\n\nKamu akan terdaftar otomatis lagi saat kirim command apa pun.`);
      } else {
        await reply(`✅ Akun *${namaTarget}* berhasil di-unreg oleh owner.`);
      }
      return true;
    }

    // ── kerja ─────────────────────────────────────────────────────────────────
    case 'kerja': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply('❌ User tidak valid.'); return true; }

      // Cek cooldown
      const sisaCd = cdRemain(member.last_kerja, KERJA_COOLDOWN);
      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        const dtk = Math.floor((sisaCd % 60000) / 1000);
        await reply(`⏳ Kamu masih lelah!\n\nIstirahat dulu: *${jam}j ${mnt}m ${dtk}d*`);
        return true;
      }
      const energiAwal = energiSekarang(member);
      if (energiAwal < 25) { await reply(pesanEnergiKurang(energiAwal, 25)); return true; }

      const JOBS = [
        { nama: 'Petani',    min: 80,  max: 200, xp: 5  },
        { nama: 'Nelayan',   min: 100, max: 250, xp: 7  },
        { nama: 'Pedagang',  min: 150, max: 350, xp: 10 },
        { nama: 'Penjaga',   min: 120, max: 280, xp: 8  },
        { nama: 'Pengrajin', min: 130, max: 300, xp: 9  },
        { nama: 'Pemburu',   min: 200, max: 450, xp: 12 },
      ];
      const job    = JOBS[Math.floor(Math.random() * JOBS.length)];
      const reward = Math.floor(Math.random() * (job.max - job.min + 1)) + job.min;
      const xpGet  = job.xp + (ctx.isPremium ? 3 : 0);

      // Hitung level up
      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // Satu query: cooldown + energi + reward.
      const dapat = await klaimBerEnergi(botId, sender, {
        kolomWaktu:  'last_kerja',
        ambangMs:    KERJA_COOLDOWN,
        biayaEnergi: 25,
        energiMaks:  ENERGI_MAKS,
        energiBaru:  energiAwal - 25,
        tambah:      { money: reward },
        absolut:     { xp: newXp, level: newLevel },
      });
      if (!dapat) {
        await reply(`⏳ Kamu masih lelah!\n\nCoba lagi nanti.`);
        return true;
      }

      const sesudah = await findMember(botId, sender);
      let txt =
        `💼 *KERJA — ${job.nama}*\n\n` +
        `💰 Dapat: *+${formatNum(reward)}*\n` +
        `✨ XP   : *+${xpGet} XP*`;
      if (newLevel > (member.level || 1)) {
        txt += `\n\n🎉 *LEVEL UP!* Kamu naik ke level *${newLevel}* (${getRankByLevel(newLevel)})`;
      }
      if (ctx.isPremium) txt += `\n⭐ Bonus XP premium sudah diterapkan!`;
      txt += `\n\nTotal: *${formatNum(sesudah?.money ?? '-')}*\n⚡ Energi sisa: *${energiAwal - 25}*`;
      await reply(txt);
      return true;
    }

    // ── transfer / tf ─────────────────────────────────────────────────────────
    // .tf money @user 1000  → pindah Money (pajak 2%)
    // .tf limit @user 20    → pindah kuota limit (tanpa pajak)
    // .tf @user 1000        → tanpa opsi = money, command lama tetap jalan
    case 'tflimit':
    case 'tfl':
    case 'bagilimit':
    case 'transfer':
    case 'tf': {
      if (!isGroup) { await reply('Transfer hanya bisa dilakukan di grup.'); return true; }
      const botId     = botData.id;
      const dariAlias = ['tflimit', 'tfl', 'bagilimit'].includes(command);

      // Opsi jenis transfer di kata pertama; tanpa opsi = money.
      const JENIS_TF = { money: 'money', uang: 'money', koin: 'money', limit: 'limit', lim: 'limit' };
      const kata0    = (args[0] || '').toLowerCase();
      let jenis      = dariAlias ? 'limit' : 'money';
      let sisaArgs   = args;
      if (!dariAlias && JENIS_TF[kata0]) { jenis = JENIS_TF[kata0]; sisaArgs = args.slice(1); }

      let target    = jidTarget(ctx, sisaArgs);
      const nominal = parseInt(sisaArgs.filter(a => !a.startsWith('@')).join(''), 10);

      // Grup mode LID: tag datang sebagai `...@lid`. Pilih kunci yang barisnya
      // sudah ada (nomor kalau member itu tercatat sebagai nomor, LID kalau
      // grupnya memang pakai LID) — supaya transfer masuk ke akun yang sama
      // dengan yang dilihat `.me`, bukan bikin baris bayangan.
      if (target && isLid(target)) {
        const pn = await lengkapiLid(client, jid, target);
        if (pn !== target) {
          const barisPn  = await findMember(botId, pn);
          const barisLid = barisPn ? null : await findMember(botId, target);
          target = barisLid ? target : pn;
        }
      }

      if (!target || !nominal || isNaN(nominal)) {
        if (jenis === 'limit') {
          const sudah = await hitungTransferHari(botId, sender);
          const saya  = await findMember(botId, sender);
          await reply(
            '💎 *TRANSFER LIMIT*\n\n' +
            'Limit kamu: *' + (Number(saya && saya.lim) || 0) + '*\n' +
            'Kuota transfer hari ini: *' + sudah + '/' + TRANSFER_LIMIT_HARIAN + '*\n\n' +
            'Penggunaan: ' + p + 'tf limit @user <jumlah>\n' +
            'Contoh: ' + p + 'tf limit @John 20'
          );
          return true;
        }
        await reply(
          'Penggunaan:\n' +
          p + 'tf money @user <jumlah>\n' +
          p + 'tf limit @user <jumlah>\n\n' +
          'Contoh: ' + p + 'tf money @John 1000\n' +
          '_Tanpa opsi = money._'
        );
        return true;
      }
      if (target === sender) { await reply('❌ Tidak bisa transfer ke diri sendiri!'); return true; }
      if (nominal <= 0) { await reply('❌ Jumlah tidak valid!'); return true; }
      if (jenis === 'money' && nominal < 10) { await reply('❌ Minimal transfer 10 Money!'); return true; }

      // Pastikan kedua row ada — di luar transaksi; idempotent.
      const pengirim = await getOrCreateMember(botId, sender, pushName);
      if (!pengirim) { await reply('❌ User tidak valid.'); return true; }
      let targetRow = await findMember(botId, target);
      if (!targetRow) targetRow = await getOrCreateMember(botId, target, resolveMentionNum(target));
      if (!targetRow) {
        await reply(
          '❌ User tidak ditemukan.\n\n' +
          'Tag/kutip pesannya, atau tulis nomornya langsung — contoh: ' + p + 'tf 62812xxxx 1000'
        );
        return true;
      }

      const sudah = await hitungTransferHari(botId, sender);
      if (sudah >= TRANSFER_LIMIT_HARIAN) {
        await reply(
          '❌ *Limit transfer harian habis!*\n\n' +
          'Maksimal *' + TRANSFER_LIMIT_HARIAN + '×* transfer per hari (money maupun limit).\n' +
          'Sudah dipakai: *' + sudah + '/' + TRANSFER_LIMIT_HARIAN + '*\n\n' +
          'Coba lagi besok ya.'
        );
        return true;
      }

      // ── jenis limit: potong kuota limit, tanpa pajak ──
      if (jenis === 'limit') {
        let resLim;
        try {
          resLim = await transferLimit(botId, sender, target, nominal);
        } catch (e) {
          await reply('❌ Gagal transfer limit: ' + rapikanError(e));
          return true;
        }
        if (!resLim.ok) {
          if (resLim.reason === 'insufficient') {
            await reply(
              '❌ Limit tidak cukup!\n\n' +
              'Limit kamu: *' + (Number(pengirim.lim) || 0) + '*\n' +
              'Dibutuhkan: *' + nominal + '*'
            );
          } else {
            await reply('❌ Transfer limit gagal, coba lagi nanti.');
          }
          return true;
        }

        try {
          await catatTransfer(botId, sender, target, nominal, nominal, 0);
        } catch (e) {
          console.error('[transfer] gagal catat riwayat limit:', e.message);
        }

        await client.message.send(jid,
          '💎 *TRANSFER LIMIT BERHASIL*\n\n' +
          'Dari  : @' + resolveMentionNum(sender) + '\n' +
          'Ke    : @' + resolveMentionNum(target) + '\n' +
          'Jumlah: *' + nominal + ' limit*\n\n' +
          'Sisa limit kamu: *' + resLim.dariBaru + '*\n' +
          'Limit @' + resolveMentionNum(target) + ': *' + resLim.keBaru + '*\n' +
          'Kuota transfer hari ini: *' + (sudah + 1) + '/' + TRANSFER_LIMIT_HARIAN + '*',
          { mentions: [sender, target] }
        );
        return true;
      }

      // ── jenis money: potong tax 2% ──
      const tax      = Math.floor(nominal * 0.02);
      const diterima = nominal - tax;

      // transferMoney mengunci kedua row dalam satu transaksi — anti double-spend.
      let res;
      try {
        res = await transferMoney(botId, sender, target, diterima, nominal);
      } catch (e) {
        await reply(`❌ Gagal transfer: ${rapikanError(e)}`);
        return true;
      }
      if (!res.ok) {
        if (res.reason === 'insufficient') {
          await reply(`❌ Money tidak cukup!\n\nMoney kamu: *${formatNum(pengirim.money || 0)}*\nDibutuhkan: *${formatNum(nominal)}*`);
        } else {
          await reply('❌ Transfer gagal, coba lagi nanti.');
        }
        return true;
      }

      try {
        await catatTransfer(botId, sender, target, nominal, diterima, tax);
      } catch (e) {
        console.error('[transfer] gagal catat riwayat:', e.message);
      }

      await client.message.send(jid,
        `💸 *TRANSFER BERHASIL*\n\n` +
        `Dari  : @${resolveMentionNum(sender)}\n` +
        `Ke    : @${resolveMentionNum(target)}\n` +
        `Jumlah: *${formatNum(nominal)}*\n` +
        `Pajak : *${formatNum(tax)}* (2%)\n` +
        `Diterima: *${formatNum(diterima)}*\n\n` +
        `Sisa Money kamu: *${formatNum(res.dariBaru)}*\n` +
        `Kuota transfer hari ini: *${sudah + 1}/${TRANSFER_LIMIT_HARIAN}*`,
        { mentions: [sender, target] }
      );
      return true;
    }

    // ── coinflip ──────────────────────────────────────────────────────────────
    case 'coinflip':
    case 'cf': {
      const botId  = botData.id;
      const pilihan = (args[0] || '').toLowerCase();
      const nominal = parseInt(args[1] || args[0], 10);

      if (!['heads', 'tails', 'h', 't', 'angka', 'gambar'].includes(pilihan) || !nominal || isNaN(nominal)) {
        await reply(
          `🪙 *COIN FLIP*\n\n` +
          `Penggunaan: ${p}coinflip <heads/tails> <jumlah>\n\n` +
          `Contoh: ${p}coinflip heads 200\n` +
          `Alias: h = heads, t = tails, angka = heads, gambar = tails`
        );
        return true;
      }
      if (nominal < 10) { await reply('❌ Minimal taruhan 10 Money!'); return true; }
      if (nominal > 50000) { await reply('❌ Maksimal taruhan 50.000 Money!'); return true; }

      // Pastikan row ada. Cek saldo di sini untuk pesan yang manusiawi;
      // updateMoneyDelta mengunci baris yang sama dan revalidasi atomik.
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member || (Number(member.money) || 0) < nominal) {
        await reply(`❌ Money tidak cukup!\n\nMoney kamu: *${formatNum(member?.money || 0)}*`);
        return true;
      }

      const isHeads = ['heads', 'h', 'angka'].includes(pilihan);
      const result  = Math.random() < 0.5 ? 'heads' : 'tails';
      const menang  = isHeads === (result === 'heads');
      const delta   = menang ? nominal : -nominal;

      // updateMoneyDelta mengunci row + validasi saldo atomik — flood coinflip
      // tidak bisa bikin saldo jadi negatif atau duplikasi kemenangan.
      const r = await updateMoneyDelta(botId, sender, delta);
      if (!r.ok) {
        if (r.reason === 'insufficient') {
          await reply(`❌ Money tidak cukup (saldo berubah saat taruhan).`);
        } else {
          await reply(`❌ Gagal: ${rapikanError(new Error(r.reason))}`);
        }
        return true;
      }

      await reply(
        `🪙 *COIN FLIP*\n\n` +
        `Pilihanmu : *${isHeads ? 'Heads (Angka)' : 'Tails (Gambar)'}*\n` +
        `Hasil     : *${result === 'heads' ? '🔵 Heads (Angka)' : '🟡 Tails (Gambar)'}*\n\n` +
        (menang
          ? `🎉 *MENANG!* +${formatNum(nominal)}`
          : `😢 *KALAH!* -${formatNum(nominal)}`) +
        `\n\nSisa Money: *${formatNum(r.money)}*`
      );
      return true;
    }

    // ── tictactoe ─────────────────────────────────────────────────────────────
    case 'tictactoe_old':
    case 'ttt_old': {
      if (!isGroup) { await reply('Tictactoe hanya bisa dimainkan di grup!'); return true; }
      const mentioned = getMentioned(ctx);
      const target    = mentioned[0];
      if (!target) { await reply(`Penggunaan: ${p}tictactoe @lawan\n\nContoh: ${p}ttt @John`); return true; }
      if (target === sender) { await reply('❌ Tidak bisa main melawan diri sendiri!'); return true; }

      const roomId = `ttt:${jid}:${sender}:${target}`;
      // Cek apakah sudah ada game aktif di grup ini
      const activeRoom = [...tictactoeGames.values()].find(r => r.jid === jid);
      if (activeRoom) { await reply('❌ Masih ada game Tictactoe aktif di grup ini! Selesaikan dulu.'); return true; }

      const board = Array(9).fill('⬜');
      tictactoeGames.set(roomId, {
        roomId, jid,
        p1: sender, p2: target,
        board,
        turn: sender, // p1 mulai
        status: 'playing',
      });

      const mentionP1 = resolveMentionNum(sender);
      const mentionP2 = resolveMentionNum(target);

      await client.message.send(jid,
        `❌⭕ *TICTACTOE*\n\n` +
        `@${mentionP1} (❌) vs @${mentionP2} (⭕)\n\n` +
        `${renderTTTBoard(board)}\n\n` +
        `Giliran: @${mentionP1} (❌)\n\n` +
        `Cara main: ketik angka 1–9 sesuai posisi:\n` +
        `1️⃣2️⃣3️⃣\n4️⃣5️⃣6️⃣\n7️⃣8️⃣9️⃣`,
        { mentions: [sender, target] }
      );
      return true;
    }

    // ── .gacha ────────────────────────────────────────────────────────────────
    case 'gacha': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const GACHA_COST = 300;
      const GACHA_TABLE = [
        // [ nama, rarity, koin_min, koin_max, xp, emoji, weight ]
        { nama: 'Batu Biasa',      rarity: 'Common',    koin: [0,   0],    xp: 0,  emoji: '🪨', weight: 35 },
        { nama: 'Koin Receh',      rarity: 'Common',    koin: [50,  150],  xp: 2,  emoji: '🪙', weight: 30 },
        { nama: 'Ramuan Kecil',    rarity: 'Common',    koin: [100, 200],  xp: 5,  emoji: '🧪', weight: 15 },
        { nama: 'Pedang Rusak',    rarity: 'Uncommon',  koin: [200, 400],  xp: 10, emoji: '⚔️', weight: 10 },
        { nama: 'Tameng Retak',    rarity: 'Uncommon',  koin: [200, 400],  xp: 10, emoji: '🛡️', weight: 7  },
        { nama: 'Jimat Keberuntungan', rarity: 'Rare',  koin: [500, 900],  xp: 25, emoji: '🍀', weight: 2  },
        { nama: 'Kristal Langka',  rarity: 'Rare',      koin: [800, 1500], xp: 40, emoji: '💎', weight: 1  },
      ];

      if ((member.money || 0) < GACHA_COST) {
        await reply(`❌ Money tidak cukup!\nBiaya gacha: *${formatNum(GACHA_COST)}*\nKoin kamu: *${formatNum(member.money || 0)}*`);
        return true;
      }

      // Weighted random pick
      const totalW = GACHA_TABLE.reduce((a, b) => a + b.weight, 0);
      let rand = Math.random() * totalW;
      let hasil = GACHA_TABLE[0];
      for (const item of GACHA_TABLE) {
        rand -= item.weight;
        if (rand <= 0) { hasil = item; break; }
      }

      const koinDapat = hasil.koin[0] === 0 ? 0 : Math.floor(Math.random() * (hasil.koin[1] - hasil.koin[0] + 1)) + hasil.koin[0];

      // Uang & XP dipisah: uang lewat updateMoneyDelta (kunci baris + cek saldo
      // atomik), XP lewat applyXpGain (satu-satunya jalur XP, hitung level).
      // Dulu keduanya satu updateMember({money}) — baca-lalu-tulis `member.money`
      // yang bisa dua kali lolos cek saldo saat gacha dispam.
      const rMoney = await updateMoneyDelta(botId, sender, -GACHA_COST + koinDapat);
      if (!rMoney.ok) {
        await reply(rMoney.reason === 'insufficient'
          ? `❌ Money tidak cukup!\nBiaya gacha: *${formatNum(GACHA_COST)}*`
          : '❌ Gagal memproses gacha, coba lagi.');
        return true;
      }
      const newMoney = rMoney.money;
      const res      = await applyXpGain(botId, sender, hasil.xp);

      const rarityEmoji = { Common: '⚪', Uncommon: '🟢', Rare: '🔵', Epic: '🟣', Legendary: '🟡' };
      await reply(
        `🎰 *GACHA*\n\n` +
        `Biaya: -${formatNum(GACHA_COST)}\n\n` +
        `╔══════════════╗\n` +
        `║  ${hasil.emoji} ${hasil.nama.padEnd(12)}\n` +
        `║  ${rarityEmoji[hasil.rarity] || '⚪'} ${hasil.rarity}\n` +
        `╚══════════════╝\n\n` +
        `💰 Dapat: +${formatNum(koinDapat)}\n` +
        `⭐ XP: +${hasil.xp}\n` +
        (res.leveledUp ? `\n🎉 *LEVEL UP!* Naik ke level *${res.newLevel}* (${getRankByLevel(res.newLevel)})` : '') +
        `\n\nSisa Money: *${formatNum(newMoney)}*`
      );
      return true;
    }

    // ── .slot ─────────────────────────────────────────────────────────────────
    case 'slot': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const SLOT_COST = 100;
      const SLOT_SYMBOLS = ['🍒', '🍋', '🍇', '⭐', '💎', '🔔', '🍀'];
      // Bobot: simbol mahal lebih jarang
      const SLOT_WEIGHTS = [30, 25, 20, 12, 5, 5, 3];

      if ((member.money || 0) < SLOT_COST) {
        await reply(`❌ Money tidak cukup!\nBiaya slot: *${formatNum(SLOT_COST)}*\nKoin kamu: *${formatNum(member.money || 0)}*`);
        return true;
      }

      function pickSlotSymbol() {
        const total = SLOT_WEIGHTS.reduce((a, b) => a + b, 0);
        let r = Math.random() * total;
        for (let i = 0; i < SLOT_SYMBOLS.length; i++) {
          r -= SLOT_WEIGHTS[i];
          if (r <= 0) return SLOT_SYMBOLS[i];
        }
        return SLOT_SYMBOLS[0];
      }

      const reels = [pickSlotSymbol(), pickSlotSymbol(), pickSlotSymbol()];
      const [a, b, c] = reels;

      // Hitung kemenangan
      let multiplier = 0;
      let resultText = '😢 Tidak menang';
      if (a === b && b === c) {
        // Jackpot — tiga sama
        const jackpots = { '💎': 50, '🍀': 30, '⭐': 20, '🔔': 15, '🍇': 10, '🍒': 8, '🍋': 6 };
        multiplier = jackpots[a] || 5;
        resultText = `🎉 *JACKPOT! ${a}${b}${c}*`;
      } else if (a === b || b === c || a === c) {
        // Dua sama
        multiplier = 2;
        resultText = '✨ Dua sama! x2';
      } else if (reels.includes('💎')) {
        // Ada diamond = kembali modal
        multiplier = 1;
        resultText = '💎 Ada diamond, balik modal!';
      }

      const menang   = Math.floor(SLOT_COST * multiplier);
      // updateMoneyDelta: kunci baris + cek saldo atomik. Cek `member.money`
      // di atas cuma untuk pesan yang ramah; ini yang benar-benar menjaga.
      const delta    = -SLOT_COST + menang;
      const r        = await updateMoneyDelta(botId, sender, delta);
      if (!r.ok) {
        await reply(r.reason === 'insufficient'
          ? `❌ Money tidak cukup!\nBiaya slot: *${formatNum(SLOT_COST)}*`
          : '❌ Gagal memproses slot, coba lagi.');
        return true;
      }
      const newMoney = r.money;

      await reply(
        `🎰 *SLOT MACHINE*\n\n` +
        `╔═══════════╗\n` +
        `║ ${a}  ${b}  ${c} ║\n` +
        `╚═══════════╝\n\n` +
        `${resultText}\n` +
        `Bayar: -${formatNum(SLOT_COST)}\n` +
        `Dapat: +${formatNum(menang)}\n\n` +
        `Sisa Money: *${formatNum(newMoney)}*\n\n` +
        `_══ Jackpot ══_\n` +
        `_💎 x50  🍀 x30  ⭐ x20  🔔 x15_\n` +
        `_🍇 x10  🍒 x8   🍋 x6_`
      );
      return true;
    }

    // ── hourly ────────────────────────────────────────────────────────────────
    case 'hourly': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply('❌ User tidak valid.'); return true; }

      const HOURLY_COOLDOWN = 3600 * 1000; // 1 jam
      const sisaCd = cdRemain(member.last_hourly, HOURLY_COOLDOWN);

      if (sisaCd > 0) {
        const mnt = Math.floor(sisaCd / 60000);
        const dtk = Math.floor((sisaCd % 60000) / 1000);
        await reply(`⏳ *HOURLY* masih cooldown!\n\nCoba lagi dalam *${mnt}m ${dtk}d*`);
        return true;
      }

      const koinGet = Math.floor(Math.random() * 151) + 100; // 100–250
      const xpGet   = Math.floor(Math.random() * 6) + 5 + (ctx.isPremium ? 3 : 0); // 5–10 (+3 premium)

      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // UPDATE bersyarat: cooldown di WHERE, jadi spam tidak bisa dobel klaim.
      // money = reward (delta), xp/level = hasil hitungan JS (absolut).
      const dapat = await klaimBerkala(botId, sender, 'last_hourly', HOURLY_COOLDOWN,
        { money: koinGet },
        { xp: newXp, level: newLevel });
      if (!dapat) {
        await reply(`⏳ *HOURLY* masih cooldown!\n\nCoba lagi nanti.`);
        return true;
      }

      const sesudah = await findMember(botId, sender);
      let txt =
        `⏰ *HOURLY CLAIM*\n\n` +
        `💰 Money : *+${formatNum(koinGet)}*\n` +
        `✨ XP   : *+${xpGet}*`;
      if (newLevel > (member.level || 1)) txt += `\n\n🎉 *LEVEL UP!* → Level *${newLevel}* (${getRankByLevel(newLevel)})`;
      if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
      txt += `\n\nTotal: *${formatNum(sesudah?.money ?? '-')}*\nKlaim lagi dalam *1 jam*`;
      await reply(txt);
      return true;
    }

    // ── weekly ────────────────────────────────────────────────────────────────
    case 'weekly': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const WEEKLY_COOLDOWN = 7 * 86400 * 1000; // 7 hari
      const sisaCd = cdRemain(member.last_weekly, WEEKLY_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const hari = Math.floor(sisaCd / 86400000);
        const jam  = Math.floor((sisaCd % 86400000) / 3600000);
        const mnt  = Math.floor((sisaCd % 3600000) / 60000);
        await reply(`⏳ *WEEKLY* masih cooldown!\n\nCoba lagi dalam *${hari}h ${jam}j ${mnt}m*`);
        return true;
      }

      const koinGet  = Math.floor(Math.random() * 1001) + 2000; // 2000–3000
      const xpGet    = Math.floor(Math.random() * 51) + 50 + (ctx.isPremium ? 20 : 0); // 50–100 (+20 premium)
      const limGet   = 10; // +10 limit

      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // money & lim = delta (money = money + ?), xp/level = absolut.
      const dapat = await klaimBerkala(botId, sender, 'last_weekly', WEEKLY_COOLDOWN,
        { money: koinGet, lim: limGet },
        { xp: newXp, level: newLevel });
      if (!dapat) {
        await reply(`⏳ *WEEKLY* masih cooldown!\n\nCoba lagi nanti.`);
        return true;
      }

      const sesudah = await findMember(botId, sender);

      let txt =
        `📅 *WEEKLY CLAIM*\n\n` +
        `💰 Money : *+${formatNum(koinGet)}*\n` +
        `✨ XP    : *+${xpGet}*\n` +
        `🔋 Limit : *+${limGet}*`;
      if (newLevel > (member.level || 1)) txt += `\n\n🎉 *LEVEL UP!* → Level *${newLevel}* (${getRankByLevel(newLevel)})`;
      if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
      txt += `\n\nTotal: *${formatNum(sesudah?.money ?? '-')}*\nKlaim lagi dalam *7 hari*`;
      await reply(txt);
      return true;
    }

    // ── dailymisi ─────────────────────────────────────────────────────────────
    case 'dailymisi': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const MISI_COOLDOWN = 86400 * 1000; // 24 jam
      const sisaCd = cdRemain(member.last_dailymisi, 86400000);
      const now    = Date.now();

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        await reply(`⏳ Misi harian sudah selesai!\n\nKembali dalam *${jam}j ${mnt}m*`);
        return true;
      }

      // Random misi dari pool
      const MISI_POOL = [
        { nama: 'Kalahkan 5 monster hutan',     koin: [800,  1200], xp: 30, emoji: '🌲' },
        { nama: 'Kumpulkan 10 material langka',  koin: [1000, 1500], xp: 40, emoji: '💎' },
        { nama: 'Jelajahi gua misterius',        koin: [900,  1300], xp: 35, emoji: '🕳️' },
        { nama: 'Antar pesan ke desa terpencil', koin: [700,  1100], xp: 25, emoji: '📜' },
        { nama: 'Selamatkan penduduk desa',      koin: [1200, 2000], xp: 50, emoji: '🏘️' },
        { nama: 'Bunuh bos dungeon mini',        koin: [1500, 2500], xp: 60, emoji: '👹' },
        { nama: 'Cari harta karun terpendam',    koin: [1100, 1800], xp: 45, emoji: '🗺️' },
      ];
      const misi     = MISI_POOL[Math.floor(Math.random() * MISI_POOL.length)];
      const koinGet  = Math.floor(Math.random() * (misi.koin[1] - misi.koin[0] + 1)) + misi.koin[0];
      const xpGet    = misi.xp + (ctx.isPremium ? 15 : 0);

      // Bonus random
      const bonusRoll = Math.random();
      let bonusTxt = '';
      let bonusKoin = 0;
      if (bonusRoll < 0.15) {
        bonusKoin = Math.floor(koinGet * 0.5);
        bonusTxt  = `\n🍀 *BONUS LUCKY!* +${formatNum(bonusKoin)} ekstra!`;
      }

      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // money = delta, xp/level = absolut (hasil calcXpLevel).
      const dapat = await klaimBerkala(botId, sender, 'last_dailymisi', MISI_COOLDOWN,
        { money: koinGet + bonusKoin },
        { xp: newXp, level: newLevel });
      if (!dapat) {
        await reply(`⏳ Misi harian sudah selesai!\n\nKembali nanti.`);
        return true;
      }

      const sesudah = await findMember(botId, sender);

      let txt =
        `📋 *MISI HARIAN*\n\n` +
        `${misi.emoji} Misi: *${misi.nama}*\n\n` +
        `💰 Reward : *+${formatNum(koinGet)}*\n` +
        `✨ XP     : *+${xpGet}*` +
        bonusTxt;
      if (newLevel > (member.level || 1)) txt += `\n\n🎉 *LEVEL UP!* → Level *${newLevel}* (${getRankByLevel(newLevel)})`;
      if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
      txt += `\n\nTotal: *${formatNum(sesudah?.money ?? '-')}*\nMisi baru tersedia dalam *24 jam*`;
      await reply(txt);
      return true;
    }

    // ── adventure ─────────────────────────────────────────────────────────────
    case 'adventure': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const ADV_COOLDOWN = 2 * 3600 * 1000; // 2 jam
      const sisaCd = cdRemain(member.last_adventure, ADV_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        await reply(`⚔️ Kamu masih lelah setelah petualangan!\n\nIstirahat dulu: *${jam}j ${mnt}m*`);
        return true;
      }

      // Cek equipment — level gear ada di hewan_json.gear, durability menentukan
      // apakah bonusnya masih berlaku
      const sword = gearDipakai(member, 'weapon');
      const armor = gearDipakai(member, 'armor');
      const level = member.level || 1;
      const data  = bacaJson(member);

      if (sword < 1 || armor < 1) {
        await reply(
          `⚔️ *Kamu belum siap bertualang!*\n\n` +
          `Butuh senjata *dan* armor yang masih bisa dipakai (durability > 0).\n\n` +
          `🗡️ Senjata: ${statGear(member, 'weapon')}\n` +
          `🛡️ Armor: ${statGear(member, 'armor')}\n\n` +
          `Beli di: ${p}store  •  benerin: ${p}repair`
        );
        return true;
      }

      // Energi dipotong TERAKHIR, setelah semua syarat lolos — biar pemain
      // nggak kehilangan energi buat aktivitas yang tetep ditolak.
      const cukupEnergi = await pakaiEnergi(botId, sender, member, 40);
      if (!cukupEnergi.ok) { await reply(pesanEnergiKurang(cukupEnergi.energi, 40)); return true; }

      // Monster berdasarkan level
      const MONSTERS = [
        { nama: 'Tikus Hutan',    hp: 30,  atk: 5,  reward: [100, 200],   xp: 10, emoji: '🐀', minLv: 1  },
        { nama: 'Goblin Kecil',   hp: 50,  atk: 10, reward: [200, 400],   xp: 18, emoji: '👺', minLv: 2  },
        { nama: 'Serigala Lapar', hp: 80,  atk: 15, reward: [350, 600],   xp: 28, emoji: '🐺', minLv: 3  },
        { nama: 'Ork Berzirah',   hp: 120, atk: 22, reward: [600, 1000],  xp: 40, emoji: '🧌', minLv: 5  },
        { nama: 'Naga Muda',      hp: 200, atk: 35, reward: [1200, 2000], xp: 70, emoji: '🐉', minLv: 8  },
        { nama: 'Iblis Hutan',    hp: 300, atk: 50, reward: [2500, 4000], xp: 110, emoji: '😈', minLv: 12 },
      ];

      // Filter monster yang sesuai level, ambil yang terberat bisa dilawan
      const eligible = MONSTERS.filter(m => m.minLv <= level);
      const monster  = eligible[Math.floor(Math.random() * eligible.length)];

      // Hitung ATK & DEF player
      const sk = bacaSkill(member);
      const playerAtk = 10 + (level * 3) + (sword * 5) + sk.atk;
      const playerDef = 5  + (level * 2) + (armor * 4) + sk.def;
      const playerHp  = (Number(member.healt) || (50 + level * 10)) + (sk.hp * 5);

      // Simulasi pertarungan (max 10 ronde)
      let pHp = playerHp;
      let mHp = monster.hp;
      let ronde = 0;
      let log = [];

      while (pHp > 0 && mHp > 0 && ronde < 10) {
        ronde++;
        // Player serang monster
        const dmgToM = Math.max(1, playerAtk - Math.floor(Math.random() * 5));
        mHp -= dmgToM;
        // Monster serang player
        const dmgToP = Math.max(1, monster.atk - playerDef + Math.floor(Math.random() * 5));
        pHp -= dmgToP;
        if (ronde <= 3) log.push(`Ronde ${ronde}: Kamu -${dmgToM} Health monster | Monster -${dmgToP} Health kamu`);
      }

      const menang = mHp <= 0;
      const now2   = Date.now();

      if (menang) {
        const koinGet = Math.floor(Math.random() * (monster.reward[1] - monster.reward[0] + 1)) + monster.reward[0];
        const xpGet   = monster.xp + (ctx.isPremium ? 10 : 0);
        const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, level, xpGet);
        const newMoney = (Number(member.money) || 0) + koinGet;
        const newHp    = Math.max(10, Math.floor(pHp)); // HP sisa

        // Gear aus dipakai: -3 durability (menang), -5 kalau kalah
        kurangiDur(data, 'weapon', 3);
        kurangiDur(data, 'armor',  3);

        await updateMember(botId, sender, {
          money:         newMoney,
          xp:            newXp,
          level:         newLevel,
          healt:         newHp,
          hewan_json:    JSON.stringify(data),
          last_adventure: now2,
        });

        let txt =
          `⚔️ *ADVENTURE — MENANG!*\n\n` +
          `${monster.emoji} Musuh: *${monster.nama}*\n` +
          `🗡️ Sword: Lv.${sword} | 🛡️ Armor: Lv.${armor}\n\n` +
          log.join('\n') + (log.length ? '\n...\n' : '') +
          `\n✅ *${monster.nama} dikalahkan dalam ${ronde} ronde!*\n\n` +
          `💰 Reward : *+${formatNum(koinGet)}*\n` +
          `✨ XP     : *+${xpGet}*\n` +
          `❤️ Health sisa: *${newHp}*` +
          barisDur(data, 'weapon', '🗡️', 'Sword') +
          barisDur(data, 'armor',  '🛡️', 'Armor');
        if (newLevel > level) txt += `\n\n🎉 *LEVEL UP!* → Level *${newLevel}* (${getRankByLevel(newLevel)})`;
        if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
        txt += `\n\nTotal: *${formatNum(newMoney)}*\n⚡ Energi sisa: *${cukupEnergi.energi}*\nAdventure lagi dalam *2 jam*`;
        await reply(txt);
      } else {
        // Kalah — HP turun drastis, tidak dapat reward, gear lebih aus
        const newHp = Math.max(5, Math.floor(playerHp * 0.2));
        kurangiDur(data, 'weapon', 5);
        kurangiDur(data, 'armor',  5);
        await updateMember(botId, sender, {
          healt:          newHp,
          hewan_json:     JSON.stringify(data),
          last_adventure: now2,
        });
        await reply(
          `⚔️ *ADVENTURE — KALAH!*\n\n` +
          `${monster.emoji} Musuh: *${monster.nama}*\n` +
          `🗡️ Sword: Lv.${sword} | 🛡️ Armor: Lv.${armor}\n\n` +
          log.join('\n') + (log.length ? '\n...\n' : '') +
          `\n💀 Kamu tidak mampu mengalahkan *${monster.nama}*!\n\n` +
          `❤️ Health tersisa: *${newHp}* (kamu melarikan diri)` +
          barisDur(data, 'weapon', '🗡️', 'Sword') +
          barisDur(data, 'armor',  '🛡️', 'Armor') +
          `\n\n_Upgrade sword & armor di ${p}store, atau naikkan level dulu!_\n` +
          `Adventure lagi dalam *2 jam*`
        );
      }
      return true;
    }

    // ── koboy ─────────────────────────────────────────────────────────────────
    case 'koboy': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const KOBOY_COOLDOWN = 3 * 3600 * 1000; // 3 jam
      const sisaCd = cdRemain(member.last_koboy, KOBOY_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        await reply(`🤠 Kamu masih dalam perjalanan!\n\nKoboy kembali dalam *${jam}j ${mnt}m*`);
        return true;
      }

      // Cek apakah sudah ada game koboy aktif dari sender ini
      const PENJAHAT = [
        { nama: 'Billy the Bandit',   sisi: null, reward: 800000,  emoji: '🔫' },
        { nama: 'El Diablo',          sisi: null, reward: 1000000, emoji: '😈' },
        { nama: 'Black Jake',         sisi: null, reward: 1200000, emoji: '🖤' },
        { nama: 'The Outlaw',         sisi: null, reward: 950000,  emoji: '🤠' },
        { nama: 'Rattlesnake Rex',    sisi: null, reward: 1100000, emoji: '🐍' },
      ];
      const penjahat = PENJAHAT[Math.floor(Math.random() * PENJAHAT.length)];
      // Penjahat sembunyi di kiri atau kanan (acak)
      penjahat.sisi = Math.random() < 0.5 ? 'kiri' : 'kanan';

      // Simpan ke store sementara
      koboyStore.set(sender, {
        penjahat,
        botId,
        expires: Date.now() + 60000, // 60 detik untuk jawab
      });

      await reply(
        `🤠 *KOBOY — TANGKAP PENJAHAT!*\n\n` +
        `${penjahat.emoji} *${penjahat.nama}* terlihat bersembunyi!\n\n` +
        `👀 Dia ada di mana...?\n\n` +
        `Ketik *kiri* atau *kanan* untuk menembak!\n` +
        `⏳ Kamu punya waktu *60 detik*\n\n` +
        `🏆 Reward: *${formatNum(penjahat.reward)}*`
      );
      return true;
    }

    // ── airdrop ───────────────────────────────────────────────────────────────
    case 'airdrop': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const AIRDROP_COOLDOWN = 2 * 3600 * 1000; // 2 jam
      const sisaCd = cdRemain(member.last_airdrop, AIRDROP_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        await reply(`📦 Airdrop belum tersedia!\n\nCoba lagi dalam *${jam}j ${mnt}m*`);
        return true;
      }

      // Simpan angka rahasia ke store
      const angkaRahasia = Math.floor(Math.random() * 10) + 1; // 1–10
      airdropStore.set(sender, {
        angka:   angkaRahasia,
        botId,
        expires: Date.now() + 60000, // 60 detik
      });

      await reply(
        `📦 *AIRDROP TURUN!*\n\n` +
        `Sebuah kargo misterius jatuh dari langit!\n\n` +
        `🎯 Tebak angka *1–10* untuk membukanya!\n` +
        `⏳ Waktumu *60 detik*\n\n` +
        `Ketik saja angkanya langsung (contoh: *7*)`
      );
      return true;
    }

    // ── maling ────────────────────────────────────────────────────────────────
    case 'maling': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const MALING_COOLDOWN = 7 * 86400 * 1000; // 7 hari
      const sisaCd = cdRemain(member.last_maling, MALING_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const hari = Math.floor(sisaCd / 86400000);
        const jam  = Math.floor((sisaCd % 86400000) / 3600000);
        await reply(`🥷 Kamu masih dalam daftar pencarian!\n\nAman keluar lagi dalam *${hari}h ${jam}j*`);
        return true;
      }

      // 60% berhasil, 40% ketangkep
      const berhasil  = Math.random() < 0.60;
      const now2      = Date.now();

      if (berhasil) {
        const LOKASI = [
          { nama: 'Toko Kelontong',  min: 50,  max: 200  },
          { nama: 'Pasar Malam',     min: 80,  max: 300  },
          { nama: 'Rumah Kosong',    min: 100, max: 400  },
          { nama: 'Gudang Tua',      min: 150, max: 500  },
          { nama: 'Brankas Karatan', min: 200, max: 600  },
        ];
        const lokasi   = LOKASI[Math.floor(Math.random() * LOKASI.length)];
        const koinGet  = Math.floor(Math.random() * (lokasi.max - lokasi.min + 1)) + lokasi.min;
        const newMoney = (Number(member.money) || 0) + koinGet;

        await updateMember(botId, sender, {
          money:       newMoney,
          last_maling: now2,
        });

        await reply(
          `🥷 *MALING — BERHASIL!*\n\n` +
          `🏠 Lokasi: *${lokasi.nama}*\n\n` +
          `💰 Curi: *+${formatNum(koinGet)}*\n\n` +
          `Selamat! Tapi hati-hati, polisi bisa datang kapan saja...\n` +
          `Total: *${formatNum(newMoney)}*\n\n` +
          `_Cooldown 7 hari — biarkan suasana mereda_`
        );
      } else {
        // Ketangkep — denda 10% koin
        const denda    = Math.floor((Number(member.money) || 0) * 0.10);
        const newMoney = Math.max(0, (Number(member.money) || 0) - denda);

        await updateMember(botId, sender, {
          money:       newMoney,
          last_maling: now2,
        });

        await reply(
          `🥷 *MALING — KETANGKEP!*\n\n` +
          `🚔 Polisi berhasil menangkapmu!\n\n` +
          `💸 Denda: *-${formatNum(denda)}* (10%)\n\n` +
          `Kamu dibebaskan setelah bayar denda...\n` +
          `Total: *${formatNum(newMoney)}*\n\n` +
          `_Cooldown 7 hari — jangan coba-coba lagi dulu!_`
        );
      }
      return true;
    }

    default:
      return false;
  }
};

// Rank dari level — satu sumber kebenaran (dipakai juga 05-owner .cekprofil)
module.exports.getRankByLevel = getRankByLevel;

// Helper murni buat unit test (test/rpg-energi.js). Jangan dipakai dari plugin lain.
module.exports._uji = {
  energiSekarang, pesanEnergiKurang, barEnergi, biayaRepair, statGear, barisDur,
  gearDipakai, gearLevel, gearDur, gearAktif, pasangGear, kurangiDur, bacaAtm, formatNum,
  bacaJson, bacaItem, KEY_ITEM, KEY_GEAR,
  bacaBahan, bacaSkill, sisaPenjara, sisaCdJson, pilihBobot, biayaSkill, emojiItem,
  hitungTransferHari, catatTransfer, TRANSFER_LIMIT_HARIAN,
  KEY_BAHAN, KEY_SKILL, KEY_JAIL, KEY_CD, RESEP, KEJAHATAN, SPOT_BAHAN,
  SKILL_MAKS, SKILL_NAMA, CMD_RISIKO, hitungBeliSkill, gearItem, hargaGear,
  ENERGI_MAKS, ENERGI_REGEN_MENIT, DUR_MAKS, STORE_ITEMS,
};

// Helper atomic — di-export agar tes konkurensi (test/konkurensi-*.js)
// bisa memanggilnya langsung. Tidak dipanggil dari plugin lain; tinggal
// satu pintu dari handler di file ini.
module.exports.updateMoneyDelta = updateMoneyDelta;
module.exports.applyXpGain     = applyXpGain;
module.exports.transferMoney    = transferMoney;
module.exports.transferLimit    = transferLimit;
module.exports.klaimBerkala     = klaimBerkala;
module.exports.klaimBerEnergi   = klaimBerEnergi;

// Command yang kena limit untuk user biasa
module.exports.limitedCmds = new Set([
  'jodoh','tembak','terima','tolak','confess','kapan',
  'mulaigiveaway','ikut','rollgiveaway','cekgiveaway','cekmenang','hapusgiveaway',
  'profil','rpg','daily','claim','store','beli','inventory','pakai','topkoin',
  'suitpvp','suit','berburu','hunt','bertarung','fight',
  'lamarkerja','job','gajian','dungeon',
  'leaderboard','lb','bank','atm','money','mancing',
  'kerja','transfer','tf','coinflip','cf','tictactoe','ttt',
  'gacha','slot','hourly','weekly','dailymisi',
  'adventure','koboy','airdrop','maling','repair',
  'tambang','kebon','tebang','bahan','craft','skill',
  'penjara','bebaskan','copet','rampok',
]);
