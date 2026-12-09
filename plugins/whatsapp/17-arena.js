'use strict';

/**
 * plugins/whatsapp/17-arena.js
 * Tiga permainan ringan buat rame-rame di grup.
 *
 *   .sambung [.sk]           — sambung kata, min 2 orang, tanpa batas atas
 *   .kuis @lawan             — kuis 1v1, 5 soal, cepat-cepatan
 *   .suit [taruhan] @lawan   — suit; pilih diam-diam di DM, menang bawa taruhan
 *
 * Aturan rumah: satu grup cuma boleh punya satu sesi dari file ini.
 * Sesi hidup di RAM (hilang saat restart) — sama seperti game lain di repo ini.
 */

const { db } = require('../../engine/store');

const SESI = new Map();        // `${botId}:${jid}` -> sesi grup (sambung/kuis/suit)
const SUIT_TUNGGU = new Map(); // `${botId}:${jidPemain}` -> { sesi, giliran }

const WAKTU = {
  LOBI: 30_000,
  GILIRAN: 25_000,
  SOAL: 20_000,
  SUIT: 45_000,
  TERIMA: 60_000,   // batas lawan menyetujui taruhan
};

const TARUHAN_DEFAULT = 50;
const HADIAH_SAMBUNG = 300;
const MAKS_KATA = 30;        // target kata: begitu tercapai, game selesai
const HADIAH_KUIS = 250;
const HADIAH_KUIS_SERI = 100;

const CMD_SAMBUNG = new Set(['sambung', 'sk', 'sambungkata']);
const CMD_KUIS = new Set(['kuis', 'kuis1v1']);
const CMD_SUIT = new Set(['suit', 'suten', 'sut']);
const CMD_PILIH = new Set(['pilih', 'suitpilih']);

// ─── Helper umum ──────────────────────────────────────────────────────────────
const kunciGrup = (ctx) => ctx.jid;  // satu sesi per grup, lintas bot
const nomor = (jid) => String(jid || '').split('@')[0];
const rupiah = (n) => Number(n || 0).toLocaleString('id-ID');

/** Balas di chat asal; kalau ada `mentions`, pakai jalur yang bisa nge-tag. */
async function kirim(ctx, teks, mentions = []) {
  const footer = ctx.botData?.footer_text || '';
  const isi = footer ? `${teks}\n\n${footer}` : teks;
  try {
    if (mentions.length) return await ctx.client.message.send(ctx.jid, { text: isi, mentions });
    return await ctx.client.message.send(ctx.jid, isi);
  } catch {
    try { return await ctx.reply(teks); } catch { return null; }
  }
}

/** Kirim ke jid tertentu. Dipakai hasil suit: pemicunya DM, tujuannya grup. */
async function kirimJid(ctx, jid, teks, mentions = []) {
  const footer = ctx.botData?.footer_text || '';
  const isi = footer ? `${teks}\n\n${footer}` : teks;
  try {
    if (mentions.length) return await ctx.client.message.send(jid, { text: isi, mentions });
    return await ctx.client.message.send(jid, isi);
  } catch { return null; }
}

/** Kirim DM (dipakai suit — pilihan harus rahasia). */
async function dm(ctx, jid, teks) {
  try { return await ctx.client.message.send(jid, { text: teks }); } catch { return null; }
}

async function saldo(botId, jid) {
  try {
    const r = await db.rpg.find(botId, jid);
    return Number(r?.money || 0);
  } catch { return 0; }
}

async function ubahSaldo(botId, jid, delta) {
  if (!delta) return { ok: true };
  try { return await db.rpg.ubahMoney(botId, jid, delta); } catch { return { ok: false }; }
}

/** Hentikan satu sesi dengan rapi (timer + peta tunggu ikut dibersihkan). */
function bubar(kunci, sesi) {
  if (sesi?.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  if (sesi?.game === 'suit') {
    for (const p of sesi.pemain || []) SUIT_TUNGGU.delete(`${sesi.botId}:${p}`);
  }
  SESI.delete(kunci);
}

// ─── 1. SAMBUNG KATA ─────────────────────────────────────────────────────────
// Aturan: sambung per SUKU KATA (2 huruf terakhir), bukan per huruf, dan kata
// harus ada di kamus KBBI. Tanpa kamus, orang bebas nyambung pakai kata asal.
const KATA_AWAL = [
  'bunga', 'cinta', 'dunia', 'fajar', 'gajah', 'hujan', 'ilmu', 'jalan', 'kapal',
  'lampu', 'malam', 'nasi', 'obat', 'padi', 'rumah', 'sepatu', 'tangan', 'udang',
  'waktu', 'yakin', 'bulan', 'harimau', 'sekolah', 'kucing',
];

const fs = require('fs');
const path = require('path');
let KAMUS = null;

/** Kamus kata baku (assets/kata-id.txt). Dimuat sekali, lalu dipakai terus. */
function kamus() {
  if (KAMUS) return KAMUS;
  KAMUS = new Set();
  try {
    const berkas = path.join(__dirname, '../../assets/kata-id.txt');
    for (const baris of fs.readFileSync(berkas, 'utf8').split('\n')) {
      const k = baris.trim();
      if (k) KAMUS.add(k);
    }
  } catch (e) {
    console.log('[arena] kamus tidak terbaca:', e.message);
  }
  return KAMUS;
}

/** Ekor kata 2 huruf — inilah awalan yang wajib dipakai kata berikutnya. */
const sambunganKata = (kata) => String(kata || '').slice(-2).toLowerCase();

let GAUL = null;

/** Kamus bahasa sehari-hari (assets/kata-gaul.txt): ngakak, nggak, mager, dll. */
function kamusGaul() {
  if (GAUL) return GAUL;
  GAUL = new Set();
  try {
    const berkas = path.join(__dirname, '../../assets/kata-gaul.txt');
    for (const baris of fs.readFileSync(berkas, 'utf8').split('\n')) {
      const k = baris.trim();
      if (k) GAUL.add(k);
    }
  } catch (e) {
    console.log('[arena] kamus gaul tidak terbaca:', e.message);
  }
  return GAUL;
}

/**
 * Bentuk yang wajar walau nggak ada di kamus mana pun.
 * Dasarnya cuma pola: ada vokal, nggak ada 3 huruf sama berturut, nggak ada
 * 4 konsonan beruntun (penanda kata asal seperti "sdfgh"), tanpa x/q/z.
 */
function bentukWajar(kata) {
  if (kata.length < 4 || kata.length > 20) return false;
  if (!/[aiueo]/.test(kata)) return false;
  if (/(.)\1\1/.test(kata)) return false;
  if (/[bcdfghjklmnpqrstvwxyz]{4}/.test(kata)) return false;
  if (/[xqz]/.test(kata)) return false;
  // Huruf dobel ditolak: anjayy, alamm, gganteng, gantteng. Pengecualian cuma
  // "ngg" karena itu ejaan wajar (nggak, nggak).
  for (let i = 1; i < kata.length; i++) {
    if (kata[i] !== kata[i - 1]) continue;
    const sebelum = kata[i - 2];
    if (kata[i] === 'g' && sebelum === 'n') continue;
    return false;
  }
  return true;
}

/**
 * Kenapa aturannya begini: sambung per huruf terlalu gampang (asalkan diawali
 * huruf yang sama), jadi orang bisa ngarang. Sekarang sambungannya 2 huruf dan
 * katanya harus ada di kamus.
 * @returns {string|null} null kalau sah, atau alasan penolakan.
 */
function kataSah(kata, sambung) {
  if (!/^[a-z]{4,}$/.test(kata)) return 'minimal 4 huruf, tanpa spasi atau tanda';
  if (!kata.startsWith(sambung)) return `harus diawali *${sambung.toUpperCase()}*`;
  if (kamus().has(kata) || kamusGaul().has(kata)) return null;
  if (bentukWajar(kata)) return null;
  return 'bukan kata yang dikenali (cek ejaan)';
}

function daftarPemainSambung(sesi) {
  return sesi.pemain.map((p, i) => `${i + 1}. @${nomor(p)}`).join('\n');
}

function mulaiSambung(ctx, kunci, sesi, maks) {
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  if (sesi.pemain.length < 2) {
    bubar(kunci, sesi);
    kirim(ctx, '❌ Sambung kata dibatalkan — butuh minimal 2 pemain.');
    return;
  }

  const target = Number(maks);
  sesi.maks = Number.isFinite(target) && target >= 5 && target <= 200 ? Math.round(target) : MAKS_KATA;
  sesi.hitung = new Map(sesi.pemain.map((p) => [p, 0]));
  sesi.mulai = true;
  sesi.kata = KATA_AWAL[Math.floor(Math.random() * KATA_AWAL.length)];
  sesi.dipakai = new Set([sesi.kata]);
  sesi.giliran = 0;

  const sekarang = sesi.pemain[sesi.giliran];
  const sambung = sambunganKata(sesi.kata);
  kirim(
    ctx,
    `🔤 *SAMBUNG KATA — MULAI!*\n\nKata pembuka: *${sesi.kata}*\n\n` +
    `Giliran @${nomor(sekarang)}: kirim kata yang diawali *${sambung.toUpperCase()}* ` +
    `(min. 4 huruf, kata baku atau bahasa sehari-hari, nggak boleh yang sudah dipakai).\n` +
    `🎯 Target: *${sesi.maks} kata* — siapa paling banyak nyumbang kata, dia juaranya.\n` +
    `⏱ ${WAKTU.GILIRAN / 1000} detik.`,
    [sekarang],
  );
  pasangTimerSambung(ctx, kunci, sesi);
}

function pasangTimerSambung(ctx, kunci, sesi) {
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.deadline = Date.now() + WAKTU.GILIRAN;
  sesi.timer = setTimeout(() => {
    sesi.timer = null;
    if (!SESI.has(kunci) || !sesi.mulai) return;
    const gugur = sesi.pemain[sesi.giliran];
    sesi.pemain = sesi.pemain.filter((p) => p !== gugur);
    if (sesi.giliran >= sesi.pemain.length) sesi.giliran = 0;

    if (sesi.pemain.length <= 1) {
      const juara = sesi.pemain[0];
      bubar(kunci, sesi);
      if (juara) {
        ubahSaldo(ctx.botData.id, juara, HADIAH_SAMBUNG).catch(() => {});
        kirim(
          ctx,
          `🏆 *SAMBUNG KATA SELESAI*\n\n@${nomor(gugur)} kehabisan waktu dan gugur.\n` +
          `Juara: @${nomor(juara)} — hadiah *${rupiah(HADIAH_SAMBUNG)} money*.`,
          [gugur, juara],
        );
      } else {
        kirim(ctx, '🏁 Sambung kata selesai tanpa juara.');
      }
      return;
    }

    const berikut = sesi.pemain[sesi.giliran];
    const sambung = sambunganKata(sesi.kata);
    kirim(
      ctx,
      `⏱ @${nomor(gugur)} kehabisan waktu — gugur.\n\n` +
      `Giliran @${nomor(berikut)}: kata berawalan *${sambung.toUpperCase()}*. ` +
      `Sisa pemain: ${sesi.pemain.length}.`,
      [gugur, berikut],
    );
    pasangTimerSambung(ctx, kunci, sesi);
  }, WAKTU.GILIRAN);
}

async function selesaiSambung(ctx, kunci, sesi) {
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const hitung = sesi.hitung instanceof Map ? sesi.hitung : new Map();
  const urut = [...sesi.pemain].sort((a, b) => (hitung.get(b) || 0) - (hitung.get(a) || 0));
  const [juara, runner] = urut;
  const skorA = hitung.get(juara) || 0;
  const skorB = hitung.get(runner) || 0;
  const total = [...hitung.values()].reduce((a, b) => a + b, 0);
  const rincian = sesi.pemain.map((p) => `@${nomor(p)}: ${hitung.get(p) || 0} kata`).join('\n');

  bubar(kunci, sesi);

  if (!runner || skorA === skorB) {
    // Seri: hadiah dibagi rata supaya nggak ada yang rugi.
    const bagian = Math.round(HADIAH_SAMBUNG / (sesi.pemain.length || 1));
    for (const p of sesi.pemain) await ubahSaldo(ctx.botData.id, p, bagian);
    kirim(
      ctx,
      `🏁 *SAMBUNG KATA SELESAI* — target ${total}/${sesi.maks} kata tercapai.\n\n${rincian}\n\n` +
      `Seri! Masing-masing dapat ${rupiah(bagian)} money.`,
      [...sesi.pemain],
    );
    return;
  }

  await ubahSaldo(ctx.botData.id, juara, HADIAH_SAMBUNG);
  kirim(
    ctx,
    `🏆 *SAMBUNG KATA SELESAI* — target ${total}/${sesi.maks} kata tercapai.\n\n${rincian}\n\n` +
    `Juara: @${nomor(juara)} (+${rupiah(HADIAH_SAMBUNG)} money).`,
    [...sesi.pemain],
  );
}

async function jawabSambung(ctx, kunci, sesi) {
  const teks = String(ctx.body || '').trim().toLowerCase();
  const sambung = sambunganKata(sesi.kata);
  const siapa = sesi.pemain[sesi.giliran];

  // Obrolan yang jelas bukan kata ("wkwk", angka, emoji) diabaikan: giliran
  // tetap jalan, timer tetap menghitung.
  if (!/^[a-z]+$/.test(teks)) return false;

  if (sesi.dipakai.has(teks)) {
    await ctx.react('❌');
    await ctx.reply(`❌ *${teks}* sudah dipakai. Cari kata lain yang diawali *${sambung.toUpperCase()}*.`);
    return true;
  }

  const salah = kataSah(teks, sambung);
  if (salah) {
    await ctx.react('❌');
    await ctx.reply(`❌ *${teks}* ditolak — ${salah}.\nWajib diawali *${sambung.toUpperCase()}*.`);
    return true;
  }

  sesi.dipakai.add(teks);
  sesi.kata = teks;
  if (!(sesi.hitung instanceof Map)) sesi.hitung = new Map(sesi.pemain.map((p) => [p, 0]));
  sesi.hitung.set(siapa, (sesi.hitung.get(siapa) || 0) + 1);
  sesi.giliran = (sesi.giliran + 1) % sesi.pemain.length;
  await ctx.react('✅');

  // Target kata tercapai → selesai. Tanpa batas ini, permainan cuma berakhir
  // kalau ada yang kehabisan waktu.
  const totalKata = [...sesi.hitung.values()].reduce((a, b) => a + b, 0);
  if (totalKata >= (sesi.maks || MAKS_KATA)) {
    await selesaiSambung(ctx, kunci, sesi);
    return true;
  }

  const berikut = sesi.pemain[sesi.giliran];
  const sambungBaru = sambunganKata(teks);
  if (berikut === siapa) {
    kirim(
      ctx,
      `✅ *${teks}* diterima (${sesi.dipakai.size}/${sesi.maks || MAKS_KATA} kata).\nGiliran masih kamu — awali *${sambungBaru.toUpperCase()}*.`,
      [siapa],
    );
  } else {
    kirim(
      ctx,
      `✅ *${teks}* diterima (${sesi.dipakai.size}/${sesi.maks || MAKS_KATA} kata).\n\n` +
      `Giliran @${nomor(berikut)}: awali *${sambungBaru.toUpperCase()}*. ⏱ ${WAKTU.GILIRAN / 1000} detik.`,
      [berikut],
    );
  }
  pasangTimerSambung(ctx, kunci, sesi);
  return true;
}

// ─── 2. KUIS 1v1 ─────────────────────────────────────────────────────────────
const BANK_KUIS = [
  { q: 'Ibu kota Australia?', o: ['Sydney', 'Canberra', 'Melbourne', 'Perth'], a: 1 },
  { q: 'Planet terdekat dari Matahari?', o: ['Venus', 'Bumi', 'Merkurius', 'Mars'], a: 2 },
  { q: 'Lambang kimia emas?', o: ['Ag', 'Au', 'Fe', 'Cu'], a: 1 },
  { q: 'Berapa jumlah pemain inti sepak bola satu tim?', o: ['9', '10', '11', '12'], a: 2 },
  { q: 'Danau terluas di dunia?', o: ['Danau Victoria', 'Laut Kaspia', 'Danau Superior', 'Danau Baikal'], a: 1 },
  { q: 'Siapa penemu lampu pijar komersial?', o: ['Nikola Tesla', 'Thomas Edison', 'Alexander Bell', 'James Watt'], a: 1 },
  { q: 'Hasil 12 x 12?', o: ['124', '132', '144', '154'], a: 2 },
  { q: 'Hewan tercepat di darat?', o: ['Cheetah', 'Kuda', 'Antelop', 'Kanguru'], a: 0 },
  { q: 'Bahasa pemrograman buatan Guido van Rossum?', o: ['Ruby', 'Python', 'Perl', 'PHP'], a: 1 },
  { q: 'Ibu kota Jepang?', o: ['Osaka', 'Kyoto', 'Tokyo', 'Nagoya'], a: 2 },
  { q: 'Gunung tertinggi di dunia?', o: ['K2', 'Everest', 'Kilimanjaro', 'Mont Blanc'], a: 1 },
  { q: 'Satuan arus listrik?', o: ['Volt', 'Watt', 'Ampere', 'Ohm'], a: 2 },
  { q: 'Berapa jumlah sisi segi enam?', o: ['5', '6', '7', '8'], a: 1 },
  { q: 'Negara dengan penduduk terbanyak?', o: ['India', 'Cina', 'Amerika Serikat', 'Indonesia'], a: 0 },
  { q: 'Alat musik dengan 88 tuts?', o: ['Organ', 'Piano', 'Akordeon', 'Harpa'], a: 1 },
  { q: 'Laut terluas di dunia?', o: ['Laut Hindia', 'Laut Pasifik', 'Laut Atlantik', 'Laut Arktik'], a: 1 },
  { q: 'Siapa presiden pertama Indonesia?', o: ['Mohammad Hatta', 'Soekarno', 'Soeharto', 'B.J. Habibie'], a: 1 },
  { q: 'Bahan utama kertas?', o: ['Kapas', 'Kayu', 'Bambu', 'Jerami'], a: 1 },
  { q: 'Berapa hasil 7 x 8?', o: ['54', '56', '58', '64'], a: 1 },
  { q: 'Hewan yang bisa hidup tanpa kepala berhari-hari?', o: ['Ular', 'Kecoa', 'Cicak', 'Katak'], a: 1 },
  { q: 'Benua terkecil?', o: ['Eropa', 'Australia', 'Antartika', 'Afrika'], a: 1 },
  { q: 'Nama proses tumbuhan memasak makanan?', o: ['Respirasi', 'Fotosintesis', 'Transpirasi', 'Fermentasi'], a: 1 },
  { q: 'Berapa lama bumi berputar sekali pada porosnya?', o: ['12 jam', '24 jam', '36 jam', '48 jam'], a: 1 },
  { q: 'Ibu kota Prancis?', o: ['Lyon', 'Paris', 'Marseille', 'Nice'], a: 1 },
  { q: 'Organ tubuh pemompa darah?', o: ['Paru-paru', 'Hati', 'Jantung', 'Ginjal'], a: 2 },
  { q: 'Mata uang Jepang?', o: ['Won', 'Yuan', 'Yen', 'Baht'], a: 2 },
  { q: 'Bintang terdekat dari Bumi?', o: ['Sirius', 'Matahari', 'Alpha Centauri', 'Polaris'], a: 1 },
  { q: 'Berapa jumlah warna pelangi?', o: ['5', '6', '7', '8'], a: 2 },
  { q: 'Siapa penulis "Laskar Pelangi"?', o: ['Andrea Hirata', 'Tere Liye', 'Habiburrahman', 'Dee Lestari'], a: 0 },
  { q: 'Zat yang membuat daun hijau?', o: ['Karoten', 'Klorofil', 'Xantofil', 'Antosianin'], a: 1 },
];

function ambilSoal(jumlah) {
  const bank = [...BANK_KUIS];
  const hasil = [];
  while (hasil.length < jumlah && bank.length) {
    hasil.push(bank.splice(Math.floor(Math.random() * bank.length), 1)[0]);
  }
  return hasil;
}

function teksSoal(sesi) {
  const s = sesi.soal[sesi.nomor];
  const opsi = s.o.map((t, i) => `${'ABCD'[i]}. ${t}`).join('\n');
  return (
    `🎯 *KUIS 1v1* — soal ${sesi.nomor + 1}/${sesi.soal.length}\n` +
    `@${nomor(sesi.pemain[0])} skor ${sesi.skor[0]} • @${nomor(sesi.pemain[1])} skor ${sesi.skor[1]}\n\n` +
    `*${s.q}*\n\n${opsi}\n\n` +
    `Jawab *A/B/C/D* (tanpa titik). ⏱ ${WAKTU.SOAL / 1000} detik.`
  );
}

function kirimSoal(ctx, kunci, sesi) {
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.jawabSalah = new Set();
  sesi.timer = setTimeout(() => {
    sesi.timer = null;
    if (!SESI.has(kunci)) return;
    const benar = sesi.soal[sesi.nomor].o[sesi.soal[sesi.nomor].a];
    kirim(ctx, `⏱ Waktu habis — jawabannya *${benar}*. Lanjut soal berikutnya...`);
    lanjutSoal(ctx, kunci, sesi);
  }, WAKTU.SOAL);

  kirim(ctx, teksSoal(sesi), [...sesi.pemain]);
}

function lanjutSoal(ctx, kunci, sesi) {
  sesi.nomor += 1;
  if (sesi.nomor >= sesi.soal.length) {
    selesaiKuis(ctx, kunci, sesi);
    return;
  }
  setTimeout(() => {
    if (SESI.has(kunci)) kirimSoal(ctx, kunci, sesi);
  }, 1200);
}

async function selesaiKuis(ctx, kunci, sesi) {
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const [a, b] = sesi.pemain;
  const [sa, sb] = sesi.skor;
  bubar(kunci, sesi);

  if (sa === sb) {
    await ubahSaldo(ctx.botData.id, a, HADIAH_KUIS_SERI);
    await ubahSaldo(ctx.botData.id, b, HADIAH_KUIS_SERI);
    kirim(
      ctx,
      `🏁 *KUIS SELESAI* — seri *${sa} : ${sb}*!\n` +
      `Dua-duanya dapat ${rupiah(HADIAH_KUIS_SERI)} money.`,
      [a, b],
    );
    return;
  }

  const juara = sa > sb ? a : b;
  const kalah = sa > sb ? b : a;
  await ubahSaldo(ctx.botData.id, juara, HADIAH_KUIS);
  kirim(
    ctx,
    `🏆 *KUIS SELESAI* — ${sa} : ${sb}\n` +
    `Juara: @${nomor(juara)} (+${rupiah(HADIAH_KUIS)} money).\n` +
    `@${nomor(kalah)}, main lagi kapan-kapan.`,
    [juara, kalah],
  );
}

async function jawabKuis(ctx, kunci, sesi) {
  const teks = String(ctx.body || '').trim().toUpperCase();
  const pilih = 'ABCD'.indexOf(teks[0]);
  if (pilih < 0) return false;

  const idx = sesi.pemain.indexOf(ctx.sender);
  if (idx < 0) return false;
  if (sesi.jawabSalah.has(idx)) return true; // sudah salah di soal ini

  const s = sesi.soal[sesi.nomor];
  if (pilih !== s.a) {
    sesi.jawabSalah.add(idx);
    await ctx.react('❌');
    await kirim(ctx, `❌ @${nomor(ctx.sender)} salah di soal ini. Lawan masih bisa jawab.`, [ctx.sender]);
    if (sesi.jawabSalah.size >= sesi.pemain.length) {
      if (sesi.timer) clearTimeout(sesi.timer);
      sesi.timer = null;
      kirim(ctx, `Dua-duanya salah — jawabannya *${s.o[s.a]}*. Lanjut...`);
      lanjutSoal(ctx, kunci, sesi);
    }
    return true;
  }

  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  sesi.skor[idx] += 1;
  await ctx.react('🎯');
  kirim(
    ctx,
    `🎯 @${nomor(ctx.sender)} benar! *${s.o[s.a]}*\n` +
    `Skor: ${sesi.skor[0]} : ${sesi.skor[1]}`,
    [sesi.pemain[idx]],
  );
  lanjutSoal(ctx, kunci, sesi);
  return true;
}

// ─── 3. SUIT TARUHAN ─────────────────────────────────────────────────────────
const PILIHAN = { batu: '🪨', gunting: '✂️', kertas: '📄' };

function bacaPilihan(teks) {
  const t = String(teks || '').toLowerCase().trim();
  if (t === 'batu' || t === 'b' || t === 'rock' || t === 'r') return 'batu';
  if (t === 'gunting' || t === 'g' || t === 'scissors' || t === 's') return 'gunting';
  if (t === 'kertas' || t === 'k' || t === 'paper' || t === 'p') return 'kertas';
  return null;
}

/** Menang (1) / kalah (-1) / seri (0) untuk pilihan pertama. */
function hasilSuit(a, b) {
  if (a === b) return 0;
  if ((a === 'batu' && b === 'gunting') || (a === 'gunting' && b === 'kertas') || (a === 'kertas' && b === 'batu')) return 1;
  return -1;
}

async function selesaikanSuit(ctx, kunci, sesi, alasan) {
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const tujuan = sesi.jid || ctx.jid;
  const [a, b] = sesi.pemain;
  const pa = sesi.pilih[a] || null;
  const pb = sesi.pilih[b] || null;
  const tutup = () => bubar(kunci, sesi);

  // Wajib dua-duanya memilih. Kalau cuma satu, taruhan batal — ini yang
  // mencegah kantong orang lain dikuras tanpa dia main.
  if (!pa || !pb) {
    tutup();
    kirimJid(
      ctx,
      tujuan,
      `⌛ Suit dibatalkan — ${alasan || 'salah satu pihak nggak memilih'}.\n` +
      `Nggak ada money yang dipotong.`,
      [a, b],
    );
    return;
  }

  const hasil = hasilSuit(pa, pb);
  const barisPilihan =
    `@${nomor(a)}: ${PILIHAN[pa]} ${pa}\n` +
    `@${nomor(b)}: ${PILIHAN[pb]} ${pb}`;

  if (hasil === 0) {
    tutup();
    kirimJid(
      ctx,
      tujuan,
      `⚔️ *SUIT* — @${nomor(a)} ${PILIHAN[pa]} ${pa}  vs  ${PILIHAN[pb]} ${pb} @${nomor(b)}\n\n` +
      `Seri! Taruhan dikembalikan, nggak ada yang hilang.`,
      [a, b],
    );
    return;
  }

  const juara = hasil > 0 ? a : b;
  const kalah = hasil > 0 ? b : a;

  let catatan = '';
  if (sesi.taruhan > 0) {
    const potong = await ubahSaldo(ctx.botData.id, kalah, -sesi.taruhan);
    if (potong?.ok) {
      await ubahSaldo(ctx.botData.id, juara, sesi.taruhan);
      catatan = `\n💰 @${nomor(juara)} +${rupiah(sesi.taruhan)} • @${nomor(kalah)} −${rupiah(sesi.taruhan)}`;
    } else {
      catatan = `\n⚠️ Saldo @${nomor(kalah)} nggak cukup, taruhan dilewati (menang tanpa hadiah).`;
    }
  }

  tutup();
  kirimJid(
    ctx,
    tujuan,
    `⚔️ *SUIT*\n\n${barisPilihan}\n\n🏆 Pemenang: @${nomor(juara)}${catatan}`,
    [a, b, juara],
  );
}

/** Lawan menekan "terima": buka tahap pilih untuk dua-duanya. */
async function setujuSuit(ctx, sesi) {
  if (!sesi || sesi.fase !== 'terima') return;
  sesi.fase = 'pilih';
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }

  const instruksi =
    `⚔️ *SUIT — pilih diam-diam*\n\n` +
    `Balas di chat ini, jangan di grup:\n` +
    `• batu 🪨\n• gunting ✂️\n• kertas 📄\n\n` +
    `⏱ ${WAKTU.SUIT / 1000} detik.`;

  for (const p of sesi.pemain) {
    SUIT_TUNGGU.set(`${sesi.botId}:${p}`, { sesi, peran: 'pilih' });
    await dm(ctx, p, instruksi);
  }

  const penantang = sesi.pemain[0];
  const lawan = sesi.pemain[1];
  await kirimJid(
    ctx,
    sesi.jid,
    `✅ @${nomor(lawan)} setuju ikut taruhan.\n` +
    `Sekarang dua-duanya pilih batu/gunting/kertas di DM bot (${WAKTU.SUIT / 1000} detik).\n` +
    `Uang baru berpindah setelah dua-duanya memilih.`,
    [penantang, lawan],
  );

  sesi.timer = setTimeout(() => {
    sesi.timer = null;
    if (SESI.get(sesi.jid) === sesi) selesaikanSuit(ctx, sesi.jid, sesi, 'waktu pilih habis');
  }, WAKTU.SUIT);
}

/** Batal karena ditolak / nggak dijawab. Nggak ada uang yang bergerak. */
async function batalSuit(ctx, sesi, alasan) {
  if (!sesi) return;
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const kunci = sesi.jid;
  const [a, b] = sesi.pemain;
  bubar(kunci, sesi);
  kirimJid(
    ctx,
    kunci,
    `⌛ Suit dibatalkan — ${alasan}.\nNggak ada money yang dipotong.`,
    [a, b],
  );
}

// ─── Handler utama ───────────────────────────────────────────────────────────
module.exports = async function arenaHandler(ctx) {
  const { isGroup, isCmd, command, sender } = ctx;
  const kunci = kunciGrup(ctx);
  const sesi = SESI.get(kunci);
  // Satu grup bisa dilayani beberapa bot. Yang menjalankan sesi cuma bot
  // pemiliknya; bot lain diam supaya nggak ada dua game/dua balasan.
  if (sesi && sesi.botId !== ctx.botData.id) return false;

  // ── Balasan suit di DM: tahap setuju, lalu tahap pilih ─────────────────────
  // Taruhan nggak boleh jalan tanpa persetujuan orang yang ditantang. Semua
  // uang baru bergerak setelah dua-duanya setuju DAN dua-duanya sudah pilih.
  if (!isGroup) {
    const kunciTunggu = `${ctx.botData.id}:${sender}`;
    const tunggu = SUIT_TUNGGU.get(kunciTunggu);
    if (!tunggu) return false;
    const { sesi: sesiSuit, peran } = tunggu;

    if (peran === 'terima') {
      const jawab = String(isCmd ? ctx.args[0] : ctx.body || '').trim().toLowerCase();
      if (['terima', 'ikut', 'ya', 'y', 'ok', 'gas', 'boleh'].includes(jawab)) {
        await setujuSuit(ctx, sesiSuit);
        return true;
      }
      if (['tolak', 'tidak', 'gak', 'nggak', 'no', 'batal'].includes(jawab)) {
        await batalSuit(ctx, sesiSuit, 'ditolak lawan');
        return true;
      }
      await dm(ctx, sender, 'Balas *terima* buat ikut taruhan, atau *tolak* buat menolak.');
      return true;
    }

    if (isCmd && !CMD_PILIH.has(command)) return false;
    const pilihan = bacaPilihan(isCmd ? ctx.args[0] : ctx.body);
    if (!pilihan) {
      await dm(ctx, sender, 'Pilih salah satu: *batu*, *gunting*, atau *kertas*.');
      return true;
    }
    sesiSuit.pilih[sender] = pilihan;
    SUIT_TUNGGU.delete(kunciTunggu);
    await dm(ctx, sender, `✅ Pilihan kamu tersimpan: ${PILIHAN[pilihan]} ${pilihan}. Tunggu lawan ya.`);

    if (sesiSuit.pemain.every((p) => sesiSuit.pilih[p])) {
      await selesaikanSuit(ctx, sesiSuit.jid, sesiSuit, null);
    }
    return true;
  }

  // ── Jawaban sambung kata / kuis (teks polos, bukan perintah) ───────────────
  if (isGroup && !isCmd && sesi) {
    if (sesi.game === 'sambung' && sesi.mulai && sesi.pemain[sesi.giliran] === sender) {
      return jawabSambung(ctx, kunci, sesi);
    }
    if (sesi.game === 'kuis' && sesi.pemain.includes(sender)) {
      return jawabKuis(ctx, kunci, sesi);
    }
  }

  if (!isCmd) return false;

  // ── .sambung — buka lobi, gabung, mulai, stop (semua lewat satu perintah) ──
  if (CMD_SAMBUNG.has(command)) {
    if (!isGroup) { await ctx.reply('❌ Sambung kata dimainkan di grup, bukan japri.'); return true; }

    const sub = String(ctx.args[0] || '').toLowerCase();

    if (sesi) {
      if (sesi.game !== 'sambung') { await ctx.reply(`⚠️ Masih ada game *${sesi.game}* jalan di grup ini.`); return true; }

      if (sub === 'stop') {
        if (sesi.host !== sender) { await ctx.reply('❌ Yang bisa menghentikan cuma host.'); return true; }
        bubar(kunci, sesi);
        await ctx.reply('✅ Sambung kata dihentikan.');
        return true;
      }

      if (sub === 'mulai') {
        if (sesi.host !== sender) { await ctx.reply('❌ Yang bisa mulai cuma host.'); return true; }
        if (sesi.mulai) { await ctx.reply('Game-nya sudah jalan kok.'); return true; }
        const angka = Number(String(ctx.args[1] || '').replace(/[^\d]/g, ''));
        mulaiSambung(ctx, kunci, sesi, angka);
        return true;
      }

      if (sesi.mulai) { await ctx.reply('⚠️ Game sudah jalan. Tunggu ronde berikutnya ya.'); return true; }
      if (sesi.pemain.includes(sender)) { await ctx.reply('Kamu sudah terdaftar.'); return true; }

      sesi.pemain.push(sender);
      await kirim(
        ctx,
        `✅ @${nomor(sender)} gabung (${sesi.pemain.length} pemain).\n\n${daftarPemainSambung(sesi)}\n\n` +
        `Host ketik *${ctx.prefix}sambung mulai* buat memulai.`,
        [...sesi.pemain],
      );
      return true;
    }

    const baru = {
      game: 'sambung',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender],
      mulai: false,
      kata: null,
      dipakai: new Set(),
      giliran: 0,
      timer: null,
    };
    SESI.set(kunci, baru);
    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) === baru && !baru.mulai) mulaiSambung(ctx, kunci, baru);
    }, WAKTU.LOBI);

    await kirim(
      ctx,
      `🔤 *SAMBUNG KATA* — lobi dibuka!\n\n` +
      `Host: @${nomor(sender)}\n` +
      `Peserta lain: ketik *${ctx.prefix}sambung* buat gabung (boleh banyak, minimal 2).\n` +
      `Host: *${ctx.prefix}sambung mulai* buat gas (bisa *${ctx.prefix}sambung mulai 50* buat atur target kata), *${ctx.prefix}sambung stop* buat batalin.\n` +
      `Target default: ${MAKS_KATA} kata.\n\n` +
      `Aturan: sambung 2 huruf terakhir jadi awalan kata berikutnya, kata baku / bahasa sehari-hari, nggak boleh ngulang.\n\n` +
      `⏱ Mulai otomatis dalam ${WAKTU.LOBI / 1000} detik.`,
      [sender],
    );
    return true;
  }

  // ── .kuis @lawan ──────────────────────────────────────────────────────────
  if (CMD_KUIS.has(command)) {
    if (!isGroup) { await ctx.reply('❌ Kuis 1v1 dimainkan di grup.'); return true; }
    if (sesi && String(ctx.args[0] || '').toLowerCase() === 'stop') {
      if (sesi.host !== sender) { await ctx.reply('❌ Yang bisa menghentikan cuma host.'); return true; }
      bubar(kunci, sesi);
      await ctx.reply(`✅ Game *${sesi.game}* dihentikan.`);
      return true;
    }
    if (sesi) { await ctx.reply(`⚠️ Masih ada game *${sesi.game}* jalan di grup ini.`); return true; }

    const lawan = ctx.mentioned[0];
    if (!lawan) {
      await ctx.reply(`Cara pakai: *${ctx.prefix}kuis @lawan*\nContoh: ${ctx.prefix}kuis @budi`);
      return true;
    }
    if (lawan === sender) { await ctx.reply('❌ Nggak bisa lawan diri sendiri.'); return true; }

    const baru = {
      game: 'kuis',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender, lawan],
      skor: [0, 0],
      soal: ambilSoal(5),
      nomor: 0,
      jawabSalah: new Set(),
      timer: null,
    };
    SESI.set(kunci, baru);
    await kirim(
      ctx,
      `🎯 *KUIS 1v1*\n@${nomor(sender)} vs @${nomor(lawan)}\n\n` +
      `5 soal, siapa cepat dia dapat poin. Yang menang bawa ${rupiah(HADIAH_KUIS)} money.\n` +
      `Jawab dengan huruf *A/B/C/D* langsung di grup.`,
      [sender, lawan],
    );
    setTimeout(() => {
      if (SESI.get(kunci) === baru) kirimSoal(ctx, kunci, baru);
    }, 1500);
    return true;
  }

  // ── .suit [taruhan] @lawan ────────────────────────────────────────────────
  if (CMD_SUIT.has(command)) {
    if (!isGroup) { await ctx.reply('❌ Suit dimainkan di grup (pilihannya lewat DM bot).'); return true; }
    if (sesi && String(ctx.args[0] || '').toLowerCase() === 'stop') {
      if (sesi.host !== sender) { await ctx.reply('❌ Yang bisa menghentikan cuma host.'); return true; }
      bubar(kunci, sesi);
      await ctx.reply(`✅ Game *${sesi.game}* dihentikan.`);
      return true;
    }
    if (sesi) { await ctx.reply(`⚠️ Masih ada game *${sesi.game}* jalan di grup ini.`); return true; }

    const lawan = ctx.mentioned[0];
    if (!lawan) {
      await ctx.reply(
        `Cara pakai: *${ctx.prefix}suit @lawan* atau *${ctx.prefix}suit 100 @lawan*\n` +
        `Taruhan default ${TARUHAN_DEFAULT} money. Pilihan diambil lewat DM bot biar rahasia.`,
      );
      return true;
    }
    if (lawan === sender) { await ctx.reply('❌ Nggak bisa lawan diri sendiri.'); return true; }

    const angka = ctx.args.map((a) => Number(String(a).replace(/[^\d]/g, ''))).find((n) => Number.isFinite(n) && n > 0);
    const taruhan = angka !== undefined ? angka : TARUHAN_DEFAULT;

    if (taruhan > 0) {
      const [sa, sb] = await Promise.all([saldo(ctx.botData.id, sender), saldo(ctx.botData.id, lawan)]);
      if (sa < taruhan || sb < taruhan) {
        await kirim(
          ctx,
          `❌ Taruhan *${rupiah(taruhan)} money* — saldo kurang.\n` +
          `@${nomor(sender)}: ${rupiah(sa)} • @${nomor(lawan)}: ${rupiah(sb)}\n` +
          `Turunkan taruhannya atau main tanpa taruhan (${ctx.prefix}suit 1 @lawan tetap dihitung).`,
          [sender, lawan],
        );
        return true;
      }
    }

    const baru = {
      game: 'suit',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender, lawan],
      fase: 'terima',
      pilih: {},
      taruhan,
      timer: null,
    };
    SESI.set(kunci, baru);
    // Yang ditantang harus menyetujui dulu. Penantang nggak dapat apa pun
    // sebelum itu — jadi nggak ada jalan buat "narik" uang orang.
    SUIT_TUNGGU.set(`${ctx.botData.id}:${lawan}`, { sesi: baru, peran: 'terima' });

    const nilaiTaruhan = taruhan > 0 ? `${rupiah(taruhan)} money` : 'tanpa taruhan';
    await dm(ctx, sender, `Tantangan terkirim ke @${nomor(lawan)} (${nilaiTaruhan}).\nUang baru bergerak kalau dia setuju dan dua-duanya sudah memilih.`);
    await dm(
      ctx,
      lawan,
      `⚔️ @${nomor(sender)} menantang kamu suit di grup.\nTaruhan: *${nilaiTaruhan}*\n\n` +
      `Balas *terima* buat ikut, atau *tolak* buat menolak.\n` +
      `⏱ ${WAKTU.TERIMA / 1000} detik — kalau nggak dijawab, tantangan batal sendiri.`,
    );

    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) === baru) batalSuit(ctx, baru, 'lawan nggak menjawab');
    }, WAKTU.TERIMA);

    await kirim(
      ctx,
      `⚔️ *SUIT* — @${nomor(sender)} menantang @${nomor(lawan)}\n` +
      `Taruhan: *${nilaiTaruhan}*\n\n` +
      `Nunggu @${nomor(lawan)} setuju lewat DM bot dulu.\n` +
      `Belum ada money yang dipotong sampai dua-duanya memilih.`,
      [sender, lawan],
    );
    return true;
  }

  return false;
};
