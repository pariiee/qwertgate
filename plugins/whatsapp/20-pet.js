'use strict';

/**
 * plugins/whatsapp/20-pet.js — toko & kandang PET + TUNGGANGAN.
 *
 * Semua data nempel di `rpg_members.hewan_json` (kunci `pet`), jadi tidak ada
 * kolom/tabel baru:
 *   { pet: { beli: ['p2','t1'], aktif: { pet: 'p2', tunggangan: 't1' }, cd: 0 } }
 *
 * Perintah:
 *   .pet                — daftar toko
 *   .pet beli <id>      — beli (money dipotong lewat beliPaket, atomik)
 *   .pet pakai <id>     — pasang pet / tunggangan
 *   .pet lepas <id>     — lepas
 *   .pet kandang         — isi kandang + bonus aktif
 *   .pet kerja          — cari duit bareng pet (cooldown 30 menit, dapat money+XP)
 */

const db = require('../../engine/store').db;

const TOKO = [
  { id: 'p1', jenis: 'pet', nama: 'Anak Anjing', emoji: '🐶', harga: 1500, tier: 1, bonus: 3, desc: 'Ikut ngoro-ngoro bikin semangat kerja.' },
  { id: 'p2', jenis: 'pet', nama: 'Kucing Oren', emoji: '🐱', harga: 3000, tier: 1, bonus: 5, desc: 'Nangkep tikus gudang, kerja jadi tenang.' },
  { id: 'p3', jenis: 'pet', nama: 'Serigala', emoji: '🐺', harga: 7500, tier: 2, bonus: 8, desc: 'Penjaga malam yang setia.' },
  { id: 'p4', jenis: 'pet', nama: 'Elang', emoji: '🦅', harga: 15000, tier: 3, bonus: 12, desc: 'Nyari peluang dari atas, rezeki keliatan duluan.' },
  { id: 'p5', jenis: 'pet', nama: 'Naga Kecil', emoji: '🐉', harga: 40000, tier: 4, bonus: 20, desc: 'Langka. Katanya bawa hoki ke pemiliknya.' },
  { id: 't1', jenis: 'tunggangan', nama: 'Kuda Poni', emoji: '🐎', harga: 2500, tier: 1, bonus: 4, desc: 'Tunggangan pertama, larinya lumayan.' },
  { id: 't2', jenis: 'tunggangan', nama: 'Kuda Balap', emoji: '🏇', harga: 6000, tier: 2, bonus: 7, desc: 'Cepet, cocok buat kerja keliling desa.' },
  { id: 't3', jenis: 'tunggangan', nama: 'Unta', emoji: '🐫', harga: 10000, tier: 2, bonus: 10, desc: 'Tahan panas, bisa angkut barang banyak.' },
  { id: 't4', jenis: 'tunggangan', nama: 'Macan', emoji: '🐯', harga: 20000, tier: 3, bonus: 14, desc: 'Ngebut dan bikin orang segan.' },
  { id: 't5', jenis: 'tunggangan', nama: 'Griffin', emoji: '🦄', harga: 45000, tier: 4, bonus: 22, desc: 'Tunggangan mitos, terbang cepat.' },
];

const CD_KERJA = 30 * 60 * 1000;
const KEY = 'pet';

const cari = (q) => {
  const s = String(q || '').toLowerCase().trim();
  if (!s) return null;
  return TOKO.find((t) => t.id === s) || TOKO.find((t) => t.nama.toLowerCase() === s) || null;
};

const rupiah = (n) => Number(n || 0).toLocaleString('id-ID');
const digit = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');

function bacaJson(member) {
  try {
    const raw = member?.hewan_json;
    if (!raw) return {};
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return (o && typeof o === 'object' && !Array.isArray(o)) ? JSON.parse(JSON.stringify(o)) : {};
  } catch { return {}; }
}

function bacaPet(member) {
  const p = bacaJson(member)[KEY];
  const out = { beli: [], aktif: { pet: null, tunggangan: null }, cd: 0 };
  if (p && typeof p === 'object') {
    if (Array.isArray(p.beli)) out.beli = p.beli.filter((x) => typeof x === 'string');
    if (p.aktif && typeof p.aktif === 'object') {
      out.aktif.pet = p.aktif.pet || null;
      out.aktif.tunggangan = p.aktif.tunggangan || null;
    }
    out.cd = Number(p.cd) || 0;
  }
  return out;
}

function tulisPet(member, patch) {
  const data = bacaJson(member);
  const kini = bacaPet(member);
  data[KEY] = { ...kini, ...patch, aktif: { ...kini.aktif, ...(patch?.aktif || {}) } };
  return JSON.stringify(data);
}

/** Bonus total (persen) dari pet + tunggangan yang dipasang. */
function bonusAktif(member) {
  const p = bacaPet(member);
  const pet = TOKO.find((t) => t.id === p.aktif.pet) || null;
  const tung = TOKO.find((t) => t.id === p.aktif.tunggangan) || null;
  return {
    pet, tung,
    bonus: (pet?.bonus || 0) + (tung?.bonus || 0),
    tier: (pet?.tier || 0) + (tung?.tier || 0),
  };
}

function daftarToko() {
  const baris = (t) => `${t.emoji} *${t.nama}* — ${rupiah(t.harga)} 🪙 _(id: ${t.id})_\n   +${t.bonus}% hasil kerja · ${t.desc}`;
  return '🏪 *TOKO PET & TUNGGANGAN*\n\n' +
    '*🐾 PET (penjaga kandang)*\n' + TOKO.filter((t) => t.jenis === 'pet').map(baris).join('\n') + '\n\n' +
    '*🐎 TUNGGANGAN*\n' + TOKO.filter((t) => t.jenis === 'tunggangan').map(baris).join('\n') + '\n\n' +
    'Beli: *.pet beli p2* · Pasang: *.pet pakai p2*\n' +
    'Kerja bareng mereka: *.pet kerja* (+money & XP tiap 30 menit)';
}

function kandang(member, p) {
  const data = bacaPet(member);
  const { pet, tung, bonus } = bonusAktif(member);
  if (!data.beli.length) {
    return {
      pesan: '🏠 *KANDANG KOSONG*\n\nKamu belum punya pet atau tunggangan.\nLiat toko: *' + p + 'pet*',
    };
  }
  const isi = data.beli
    .map((id) => TOKO.find((t) => t.id === id))
    .filter(Boolean)
    .map((t) => {
      const pasang = data.aktif.pet === t.id || data.aktif.tunggangan === t.id;
      return `${t.emoji} ${t.nama} _(id: ${t.id})_${pasang ? ' — ✅ dipakai' : ''}`;
    })
    .join('\n');

  return {
    pesan: `🏠 *KANDANG KAMU* (${data.beli.length}/${TOKO.length})\n\n${isi}\n\n` +
      `Pet aktif   : ${pet ? `${pet.emoji} ${pet.nama}` : '-'}\n` +
      `Tunggangan  : ${tung ? `${tung.emoji} ${tung.nama}` : '-'}\n` +
      `Total bonus kerja: *+${bonus}%*\n\n` +
      `Pakai: *${p}pet pakai <id>* · Lepas: *${p}pet lepas <id>*\n` +
      `Cari duit: *${p}pet kerja*`,
  };
}

async function ambilMember(botId, jid) {
  try {
    const { lidToPn } = require('../../engine/jid');
    const row = (await db.rpg.find(botId, jid)) || (await db.rpg.find(botId, lidToPn(jid) || jid));
    return row || null;
  } catch { return null; }
}

const xpForLevel = (level) => (Number(level) <= 0 ? 1 : Number(level) * 100);

function calcXpLevel(xp, level, gain) {
  xp = (Number(xp) || 0) + gain;
  level = Number(level) || 1;
  while (xp >= xpForLevel(level)) { xp -= xpForLevel(level); level++; }
  return { xp, level };
}

module.exports = async function petHandler(ctx) {
  if (!ctx.isCmd) return false;
  if (String(ctx.command || '').toLowerCase() !== 'pet') return false;

  const botId = Number(ctx.botData?.id || 0);
  if (!botId) return false;
  const p = ctx.botData?.prefix || '.';
  const sub = String(ctx.args?.[0] || '').toLowerCase();
  const arg = ctx.args?.[1] || ctx.args?.[0] || '';

  const member = await ambilMember(botId, ctx.sender);
  if (!member) {
    return ctx.reply(`❌ Kamu belum terdaftar di RPG.\n\nKetik *${p}daftar* dulu, lalu cari money buat beli pet.`);
  }

  if (!sub || sub === 'toko' || sub === 'store' || sub === 'list') {
    return ctx.reply(daftarToko());
  }

  if (sub === 'kandang' || sub === 'isi' || sub === 'punya') {
    return ctx.reply(kandang(member, p).pesan);
  }

  if (sub === 'beli' || sub === 'buy') {
    const t = cari(arg);
    if (!t) return ctx.reply(`❌ Pet/tunggangan *${arg || '-'}* nggak ada di toko.\n\nLiat daftar: *${p}pet*`);
    const data = bacaPet(member);
    if (data.beli.includes(t.id)) return ctx.reply(`Kamu sudah punya *${t.emoji} ${t.nama}*.`);

    const ok = await db.rpg.beliPaket(botId, ctx.sender, { harga: t.harga });
    if (!ok) {
      const m2 = await ambilMember(botId, ctx.sender);
      return ctx.reply(`❌ Money nggak cukup!\n\nHarga *${t.nama}*: *${rupiah(t.harga)}* 🪙\nMoney kamu: *${rupiah(m2?.money ?? member.money)}* 🪙`);
    }

    const baru = data.beli.concat(t.id);
    try {
      await db.rpg.ubah(botId, ctx.sender, { hewan_json: tulisPet(member, { beli: baru }) });
    } catch (e) {
      await db.rpg.tambah(botId, ctx.sender, { money: t.harga }).catch(() => {});
      return ctx.reply(`Gagal menyimpan pet, money dikembalikan. (${e?.message || e})`);
    }

    const sesudah = await ambilMember(botId, ctx.sender);
    return ctx.reply(`✅ *${t.emoji} ${t.nama}* masuk kandang!\n\n` +
      `${t.desc}\nBonus kerja: *+${t.bonus}%*\n` +
      `💰 Money: *${rupiah(sesudah?.money ?? 0)}* 🪙\n\n` +
      `Pasang: *${p}pet pakai ${t.id}*`);
  }

  if (sub === 'pakai' || sub === 'equip' || sub === 'use') {
    const t = cari(arg);
    if (!t) return ctx.reply(`❌ Nggak ketemu: *${arg || '-'}*.\n\nLiat: *${p}pet kandang*`);
    const data = bacaPet(member);
    if (!data.beli.includes(t.id)) {
      return ctx.reply(`❌ Kamu belum punya *${t.nama}*.\n\nBeli dulu: *${p}pet beli ${t.id}* (${rupiah(t.harga)} 🪙)`);
    }
    const slot = t.jenis === 'pet' ? 'pet' : 'tunggangan';
    const aktif = { ...data.aktif, [slot]: t.id };
    await db.rpg.ubah(botId, ctx.sender, { hewan_json: tulisPet(member, { aktif }) });
    return ctx.reply(`✅ *${t.emoji} ${t.nama}* sekarang menemani kamu.\nBonus kerja total: *+${bonusAktif({ hewan_json: tulisPet(member, { aktif }) }).bonus}%*`);
  }

  if (sub === 'lepas' || sub === 'off' || sub === 'unequip') {
    const data = bacaPet(member);
    let aktif = { ...data.aktif };
    const t = cari(arg);
    if (t) {
      if (aktif.pet === t.id) aktif.pet = null;
      if (aktif.tunggangan === t.id) aktif.tunggangan = null;
    } else {
      aktif = { pet: null, tunggangan: null };
    }
    if (aktif.pet === data.aktif.pet && aktif.tunggangan === data.aktif.tunggangan) {
      return ctx.reply('Itu nggak sedang dipakai.');
    }
    await db.rpg.ubah(botId, ctx.sender, { hewan_json: tulisPet(member, { aktif }) });
    return ctx.reply('✅ Dilepas. Bonus kerja sekarang: *+' + bonusAktif({ hewan_json: tulisPet(member, { aktif }) }).bonus + '%*');
  }

  if (sub === 'kerja' || sub === 'work' || sub === 'cari') {
    const b = bonusAktif(member);
    if (!b.pet && !b.tung) {
      return ctx.reply(`❌ Kamu belum pasang pet atau tunggangan.\n\nLiat toko: *${p}pet*\nBeli → pasang (*${p}pet pakai <id>*) → baru bisa kerja.`);
    }

    const kiniMs = Date.now();
    const sisa = Math.max(0, (Number(bacaPet(member).cd) || 0) - kiniMs);
    if (sisa > 0) {
      const mnt = Math.floor(sisa / 60000);
      const dtk = Math.floor((sisa % 60000) / 1000);
      return ctx.reply(`😴 *${b.pet ? b.pet.nama : b.tung.nama}* masih capek.\nSisa: *${mnt}m ${dtk}d*`);
    }

    const dasar = 400 + Math.floor(Math.random() * 401); // 400–800
    const uang = Math.round(dasar * (1 + b.bonus / 100));
    const xpGain = 40 + b.tier * 15 + Math.floor(Math.random() * 21);

    const kolom = 'money, xp, level, hewan_json';
    const hasil = await db.rpg.transaksi(botId, ctx.sender, kolom, async (kini, tx) => {
      if (!kini) return null;
      const cdLama = Number(bacaPet(kini).cd) || 0;
      if (cdLama > Date.now()) return null;
      const { xp, level } = calcXpLevel(kini.xp, kini.level || 1, xpGain);
      const json = tulisPet(kini, { cd: Date.now() + CD_KERJA });
      await tx.tambah({ money: uang });
      await tx.set({ xp, level, hewan_json: json });
      return { xp, level, levelAwal: Number(kini.level) || 1, moneyAwal: Number(kini.money) || 0 };
    });

    if (!hasil.ok || !hasil.hasil) {
      return ctx.reply('😴 Barusan kamu sudah kerja bareng pet. Coba lagi nanti ya.');
    }

    const info = hasil.hasil;
    const naik = info.level > info.levelAwal ? `\n\n🎉 *LEVEL UP!* Level *${info.level}*` : '';
    return ctx.reply(`🐾 *KERJA BARENG ${(b.pet?.nama || b.tung?.nama || 'PET').toUpperCase()}*\n\n` +
      `💰 Dapat: *+${rupiah(uang)}* 🪙\n` +
      `✨ XP: *+${xpGain}*\n` +
      `📈 Bonus kerja: *+${b.bonus}%*` + naik +
      `\n\n💰 Total money: *${rupiah(info.moneyAwal + uang)}* 🪙\n` +
      `⏳ Kerja lagi: 30 menit`);
  }

  return ctx.reply(`Format:\n• *${p}pet* — toko\n• *${p}pet beli <id>* — beli\n• *${p}pet pakai <id>* — pasang\n• *${p}pet lepas <id>* — lepas\n• *${p}pet kandang* — isi kandang\n• *${p}pet kerja* — cari duit + XP (30 menit)`);
};
