'use strict';

/**
 * plugins/whatsapp/17-arena.js
 * Tiga permainan ringan buat rame-rame di grup.
 *
 *   .sambung [.sk]           — sambung kata, min 2 orang, tanpa batas atas
 *   .kuis @lawan             — kuis 1v1, 5 soal
 *   .suit [taruhan] @lawan   — suit; pilih diam-diam di DM
 *   .ttt                     — tic tac toe, .ttt buka lobi, .ttt lagi masuk lawan (1 menit)
 *   .antonim                 — tebak lawan kata, siapa cepat dia dapat (5 soal)
 *
 * Aturan rumah: satu grup cuma boleh punya satu sesi dari file ini.
 * Sesi hidup di RAM (hilang saat restart) — sama seperti game lain di repo ini.
 */

const { db } = require('../../engine/store');

const SESI = global.__arenaSESI || (global.__arenaSESI = new Map()); // jid -> sesi grup (sambung/kuis/suit/ttt)
const SUIT_TUNGGU = new Map(); // `${botId}:${jidPemain}` -> { sesi, giliran }

const WAKTU = {
  LOBI: 30_000,
  GILIRAN: 25_000,
  SOAL: 20_000,
  SUIT: 45_000,
  TTT: 45_000,
  ANTONIM: 20_000,
};

const TARUHAN_DEFAULT = 50;
const HADIAH_SAMBUNG = 300;
const HADIAH_TTT_MENANG = { money: 250, xp: 30 };
const HADIAH_TTT_SERI = { money: 100 };
const HADIAH_KUIS = 250;
const HADIAH_KUIS_SERI = 100;
const HADIAH_ANTONIM = { poin: 40, juara: 200, xp: 25 };

const CMD_SAMBUNG = new Set(['sambung', 'sk', 'sambungkata']);
const CMD_KUIS = new Set(['kuis', 'kuis1v1']);
const CMD_SUIT = new Set(['suit', 'suten', 'sut']);
const CMD_PILIH = new Set(['pilih', 'suitpilih']);
const CMD_TTT = new Set(['ttt', 'tictactoe', 'tictactoc', 'tik-tak-tuk']);
const CMD_ANTONIM = new Set(['antonim', 'antonym', 'lawankata']);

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

function mulaiSambung(ctx, kunci, sesi) {
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  if (sesi.pemain.length < 2) {
    bubar(kunci, sesi);
    kirim(ctx, '❌ Sambung kata dibatalkan — butuh minimal 2 pemain.');
    return;
  }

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
  sesi.giliran = (sesi.giliran + 1) % sesi.pemain.length;
  await ctx.react('✅');

  const berikut = sesi.pemain[sesi.giliran];
  const sambungBaru = sambunganKata(teks);
  if (berikut === siapa) {
    kirim(
      ctx,
      `✅ *${teks}* diterima (${sesi.dipakai.size} kata).\nGiliran masih kamu — awali *${sambungBaru.toUpperCase()}*.`,
      [siapa],
    );
  } else {
    kirim(
      ctx,
      `✅ *${teks}* diterima (${sesi.dipakai.size} kata).\n\n` +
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
  { q: 'Antonim dari kata "abadi"?', o: ['Kekal', 'Sementara', 'Langgeng', 'Awet'], a: 1 },
  { q: 'Ibu kota Provinsi Jawa Barat?', o: ['Bandung', 'Semarang', 'Surabaya', 'Bogor'], a: 0 },
  { q: 'Siapa penemu teori relativitas?', o: ['Isaac Newton', 'Albert Einstein', 'Galileo Galilei', 'Stephen Hawking'], a: 1 },
  { q: 'Planet terbesar di Tata Surya?', o: ['Saturnus', 'Neptunus', 'Jupiter', 'Uranus'], a: 2 },
  { q: 'Alat untuk mengukur suhu?', o: ['Barometer', 'Termometer', 'Higrometer', 'Anemometer'], a: 1 },
  { q: 'Rumus kimia air?', o: ['H2O', 'CO2', 'O2', 'NaCl'], a: 0 },
  { q: 'Jumlah pemain bola basket satu tim di lapangan?', o: ['4', '5', '6', '7'], a: 1 },
  { q: 'Mata uang Korea Selatan?', o: ['Yen', 'Won', 'Yuan', 'Ringgit'], a: 1 },
  { q: 'Gunung tertinggi di Pulau Jawa?', o: ['Semeru', 'Bromo', 'Merapi', 'Slamet'], a: 0 },
  { q: 'Siapa penulis novel "Bumi Manusia"?', o: ['Pramoedya Ananta Toer', 'Chairil Anwar', 'WS Rendra', 'Buya Hamka'], a: 0 },
  { q: 'Organ tubuh terbesar pada manusia?', o: ['Hati', 'Kulit', 'Otak', 'Paru-paru'], a: 1 },
  { q: 'Hasil 15 x 4?', o: ['55', '60', '65', '70'], a: 1 },
  { q: 'Negara asal sushi?', o: ['Korea', 'Jepang', 'Cina', 'Thailand'], a: 1 },
  { q: 'Presiden pertama Amerika Serikat?', o: ['Abraham Lincoln', 'George Washington', 'Thomas Jefferson', 'John Adams'], a: 1 },
  { q: 'Satu tahun kabisat ada berapa hari?', o: ['364 hari', '365 hari', '366 hari', '367 hari'], a: 2 },
  { q: 'Gas paling banyak di atmosfer bumi?', o: ['Oksigen', 'Nitrogen', 'Karbon dioksida', 'Argon'], a: 1 },
  { q: 'Alat musik bambu khas Jawa Barat?', o: ['Angklung', 'Gamelan', 'Sasando', 'Kolintang'], a: 0 },
  { q: 'Ibu kota Turki?', o: ['Istanbul', 'Ankara', 'Izmir', 'Bursa'], a: 1 },
  { q: 'Jumlah sisi pada kubus?', o: ['4', '5', '6', '8'], a: 2 },
  { q: 'Hewan mamalia terbesar di dunia?', o: ['Gajah Afrika', 'Paus biru', 'Jerapah', 'Badak'], a: 1 },
  { q: 'Siapa penemu telepon?', o: ['Thomas Edison', 'Alexander Graham Bell', 'Nikola Tesla', 'Guglielmo Marconi'], a: 1 },
  { q: 'Bulan kemerdekaan Indonesia?', o: ['Juni', 'Juli', 'Agustus', 'September'], a: 2 },
  { q: 'Danau terbesar di Indonesia?', o: ['Danau Toba', 'Danau Sentani', 'Danau Singkarak', 'Danau Batur'], a: 0 },
  { q: 'Antonim dari kata "boros"?', o: ['Kikir', 'Hemat', 'Kaya', 'Miskin'], a: 1 },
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

// ─── 5. TEBAK ANTONIM ───────────────────────────────────────────────────────
// Semua soal lokal (nggak ambil dari API) biar tetap jalan walau internet/API
// lagi bermasalah. `j` boleh array: semua bentuk itu diterima.
const BANK_ANTONIM = [
  { t: 'tinggi', j: 'rendah' },
  { t: 'besar', j: 'kecil' },
  { t: 'panjang', j: 'pendek' },
  { t: 'lebar', j: 'sempit' },
  { t: 'berat', j: 'ringan' },
  { t: 'cepat', j: 'lambat' },
  { t: 'panas', j: 'dingin' },
  { t: 'terang', j: ['gelap', 'redup'] },
  { t: 'ramai', j: 'sepi' },
  { t: 'kuat', j: 'lemah' },
  { t: 'kaya', j: 'miskin' },
  { t: 'muda', j: 'tua' },
  { t: 'baru', j: 'lama' },
  { t: 'mahal', j: 'murah' },
  { t: 'jauh', j: 'dekat' },
  { t: 'dalam', j: 'dangkal' },
  { t: 'tebal', j: 'tipis' },
  { t: 'keras', j: 'lunak' },
  { t: 'penuh', j: 'kosong' },
  { t: 'rajin', j: 'malas' },
  { t: 'berani', j: 'takut' },
  { t: 'senang', j: 'sedih' },
  { t: 'cinta', j: 'benci' },
  { t: 'teman', j: 'musuh' },
  { t: 'menang', j: 'kalah' },
  { t: 'untung', j: 'rugi' },
  { t: 'naik', j: 'turun' },
  { t: 'masuk', j: 'keluar' },
  { t: 'datang', j: 'pergi' },
  { t: 'tidur', j: 'bangun' },
  { t: 'buka', j: 'tutup' },
  { t: 'mulai', j: 'selesai' },
  { t: 'tanya', j: 'jawab' },
  { t: 'jual', j: 'beli' },
  { t: 'memberi', j: 'menerima' },
  { t: 'tarik', j: 'dorong' },
  { t: 'ingat', j: 'lupa' },
  { t: 'benar', j: 'salah' },
  { t: 'sulit', j: 'mudah' },
  { t: 'bersih', j: 'kotor' },
  { t: 'wangi', j: ['busuk', 'bau'] },
  { t: 'basah', j: 'kering' },
  { t: 'awal', j: 'akhir' },
  { t: 'atas', j: 'bawah' },
  { t: 'depan', j: 'belakang' },
  { t: 'kiri', j: 'kanan' },
  { t: 'sebelum', j: 'sesudah' },
  { t: 'siang', j: 'malam' },
  { t: 'terbit', j: 'tenggelam' },
  { t: 'hidup', j: 'mati' },
  { t: 'sakit', j: 'sehat' },
  { t: 'gemuk', j: 'kurus' },
  { t: 'cantik', j: ['jelek', 'buruk'] },
  { t: 'pintar', j: ['bodoh', 'dungu'] },
  { t: 'jujur', j: 'bohong' },
  { t: 'hemat', j: 'boros' },
  { t: 'halus', j: 'kasar' },
  { t: 'sunyi', j: 'bising' },
  { t: 'sibuk', j: 'santai' },
  { t: 'asli', j: ['palsu', 'tiruan'] },
  { t: 'tajam', j: 'tumpul' },
  { t: 'pahit', j: 'manis' },
  { t: 'asin', j: 'tawar' },
  { t: 'cerah', j: 'mendung' },
  { t: 'maju', j: 'mundur' },
  { t: 'tambah', j: 'kurang' },
  { t: 'lapar', j: 'kenyang' },
  { t: 'rapat', j: 'renggang' },
  { t: 'longgar', j: 'ketat' },
  { t: 'gagal', j: 'berhasil' },
  { t: 'damai', j: 'perang' },
  { t: 'aman', j: 'bahaya' },
  { t: 'murung', j: 'ceria' },
  { t: 'akrab', j: 'asing' },
  { t: 'pelit', j: 'dermawan' },
  { t: 'lurus', j: 'bengkok' },
  { t: 'kental', j: 'encer' },
  { t: 'banyak', j: 'sedikit' },
  { t: 'sering', j: 'jarang' },
  { t: 'curam', j: 'landai' },
  { t: 'kaku', j: 'lentur' },
  { t: 'rapi', j: 'berantakan' },
  { t: 'tersenyum', j: 'cemberut' },
  { t: 'subur', j: 'gersang' },
  { t: 'segar', j: 'layu' },
  { t: 'utara', j: 'selatan' },
  { t: 'timur', j: 'barat' },
  { t: 'hulu', j: 'hilir' },
  { t: 'bulat', j: 'lonjong' },
  { t: 'kokoh', j: 'rapuh' },
  { t: 'berdiri', j: 'duduk' },
  { t: 'lanjut', j: 'berhenti' },
];

const bersihKata = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const jawabanAntonim = (s) => (Array.isArray(s.j) ? s.j : [s.j]);

function ambilAntonim(n) {
  const bank = [...BANK_ANTONIM];
  const hasil = [];
  while (hasil.length < n && bank.length) {
    hasil.push(bank.splice(Math.floor(Math.random() * bank.length), 1)[0]);
  }
  return hasil;
}

function teksSoalAntonim(sesi) {
  const s = sesi.soal[sesi.nomor];
  return (
    `🔀 *TEBAK ANTONIM* — soal ${sesi.nomor + 1}/${sesi.soal.length}\n\n` +
    `Lawan kata (antonim) dari *${s.t.toUpperCase()}*?\n\n` +
    `Jawab langsung di grup, siapa cepat dia dapat +${HADIAH_ANTONIM.poin} money.\n` +
    `⏱ ${WAKTU.ANTONIM / 1000} detik.`
  );
}

function kirimSoalAntonim(ctx, kunci, sesi) {
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.timer = setTimeout(() => {
    sesi.timer = null;
    if (!SESI.has(kunci)) return;
    const s = sesi.soal[sesi.nomor];
    kirim(ctx, `⏱ Waktu habis — jawabannya *${jawabanAntonim(s)[0]}*. Lanjut...`);
    lanjutAntonim(ctx, kunci, sesi);
  }, WAKTU.ANTONIM);
  kirim(ctx, teksSoalAntonim(sesi));
}

function lanjutAntonim(ctx, kunci, sesi) {
  sesi.nomor += 1;
  if (sesi.nomor >= sesi.soal.length) { selesaiAntonim(ctx, kunci, sesi); return; }
  setTimeout(() => {
    if (SESI.get(kunci) === sesi) kirimSoalAntonim(ctx, kunci, sesi);
  }, 1500);
}

async function selesaiAntonim(ctx, kunci, sesi) {
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const urut = [...sesi.skor.entries()].sort((a, b) => b[1] - a[1]);
  bubar(kunci, sesi);

  if (!urut.length) {
    kirim(ctx, '🏁 *TEBAK ANTONIM* selesai — belum ada yang benar. Coba lagi ya.');
    return;
  }

  const poin = urut[0][1];
  const juara = urut.filter(([, n]) => n === poin).map(([jid]) => jid);
  for (const jid of juara) {
    await ubahSaldo(ctx.botData.id, jid, HADIAH_ANTONIM.juara);
    try { await applyXpGain(ctx.botData.id, jid, HADIAH_ANTONIM.xp); } catch { /* non-critical */ }
  }

  const daftar = juara.map((jid) => `@${nomor(jid)}`).join(', ');
  kirim(
    ctx,
    `🏆 *TEBAK ANTONIM* selesai!\n` +
    `Juara: ${daftar} — ${poin} benar.\n` +
    `Hadiah: +${rupiah(HADIAH_ANTONIM.juara)} money, +${HADIAH_ANTONIM.xp} XP tiap juara.`,
    juara,
  );
}

async function jawabAntonim(ctx, kunci, sesi) {
  const teks = bersihKata(ctx.body);
  if (!teks) return false;
  const s = sesi.soal[sesi.nomor];
  if (!jawabanAntonim(s).some((j) => bersihKata(j) === teks)) return false;

  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  sesi.skor.set(ctx.sender, (sesi.skor.get(ctx.sender) || 0) + 1);
  await ubahSaldo(ctx.botData.id, ctx.sender, HADIAH_ANTONIM.poin);
  try { await ctx.react('✅'); } catch { /* non-critical */ }
  kirim(
    ctx,
    `✅ @${nomor(ctx.sender)} benar! *${jawabanAntonim(s)[0]}* (+${rupiah(HADIAH_ANTONIM.poin)} money).`,
    [ctx.sender],
  );
  lanjutAntonim(ctx, kunci, sesi);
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
  const tujuan = sesi.jid || ctx.jid;   // hasil selalu di grup asal tantangan
  const [a, b] = sesi.pemain;
  const pa = sesi.pilih[a] || null;
  const pb = sesi.pilih[b] || null;
  const tutup = () => bubar(kunci, sesi);

  if (!pa && !pb) {
    tutup();
    kirimJid(ctx, tujuan, `⌛ ${alasan}\nSuit dibatalkan, nggak ada yang memilih.`);
    return;
  }

  let juara = null;
  let kalah = null;
  if ((pa && !pb) || (pb && !pa)) {
    const yangPilih = pa ? a : b;
    const yangDiem = pa ? b : a;
    tutup();
    kirimJid(
      ctx,
      tujuan,
      `⚔️ *SUIT* — ${alasan || 'batas waktu'}\n\n` +
      `@${nomor(yangPilih)} udah pilih, tapi @${nomor(yangDiem)} nggak jawab.\n` +
      `💤 Dibatalkan — saldo dua-duanya *aman*, nggak ada money yang dipotong.`,
      [yangPilih, yangDiem],
    );
    return;
  }
  if (pa && pb) {
    const hasil = hasilSuit(pa, pb);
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
    juara = hasil > 0 ? a : b;
    kalah = hasil > 0 ? b : a;
  }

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

  const barisPilihan =
    `@${nomor(a)}: ${pa ? `${PILIHAN[pa]} ${pa}` : '— nggak memilih'}\n` +
    `@${nomor(b)}: ${pb ? `${PILIHAN[pb]} ${pb}` : '— nggak memilih'}`;

  tutup();
  kirimJid(
    ctx,
    tujuan,
    `⚔️ *SUIT*${alasan ? ` (${alasan})` : ''}\n\n${barisPilihan}\n\n` +
    `🏆 Pemenang: @${nomor(juara)}${catatan}`,
    [a, b, juara],
  );
}

// ─── 4. TIC TAC TOE ─────────────────────────────────────────────────────────
// Papan 3x3, langkah pakai nomor 1-9. Nggak ada taruhan uang, jadi yang
// ditantang cukup setuju lewat grup; kalau nggak jawab, tantangan batal sendiri.
const GARIS_MENANG = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

const TAMPIL = { X: '❌', O: '⭕' };
const { applyXpGain } = require('./03-fun-rpg');

async function kasihHadiah(ctx, jid, hadiah) {
  let okMoney = false;
  let okXp = false;
  if (hadiah.money) {
    try { await db.rpg.tambah(ctx.botData.id, jid, { money: hadiah.money }); okMoney = true; }
    catch (e) { console.log('[ttt] money gagal', e.message); }
  }
  if (hadiah.xp) {
    try { const r = await applyXpGain(ctx.botData.id, jid, hadiah.xp); okXp = !!r; }
    catch (e) { console.log('[ttt] xp gagal', e.message); }
  }
  return { okMoney, okXp };
}

function teksHadiah(h, hadiah) {
  const bagian = [];
  if (h.okMoney) bagian.push(`💰 +${hadiah.money} money`);
  if (h.okXp) bagian.push(`✨ +${hadiah.xp} XP`);
  if (!bagian.length) return `⚠️ Hadiah nggak terkirim (akun belum terdaftar).`;
  return bagian.join(' • ');
}

function papanTtt(papan) {
  const isi = (i) => (papan[i] ? TAMPIL[papan[i]] : String(i + 1));
  return (
    `\n ${isi(0)} │ ${isi(1)} │ ${isi(2)} \n` +
    '───┼───┼───\n' +
    ` ${isi(3)} │ ${isi(4)} │ ${isi(5)} \n` +
    '───┼───┼───\n' +
    ` ${isi(6)} │ ${isi(7)} │ ${isi(8)} `
  );
}

/** @returns {'X'|'O'|null} pemenangnya, atau null kalau belum ada. */
function juaraTtt(papan) {
  for (const [a, b, c] of GARIS_MENANG) {
    if (papan[a] && papan[a] === papan[b] && papan[a] === papan[c]) return papan[a];
  }
  return null;
}

const penuhTtt = (papan) => papan.every((v) => v);

function teksTtt(sesi, catatan) {
  const [a, b] = sesi.pemain;
  const simbol = ['X', 'O'];
  const giliran = sesi.giliran;
  return (
    `🎮 *TIC TAC TOE*\n` +
    `❌ ${sesi.nama?.[nomor(a)] || nomor(a)}   ⭕ ${sesi.nama?.[nomor(b)] || nomor(b)}\n` +
    papanTtt(sesi.papan) + '\n\n' +
    (catatan ? `${catatan}\n` : '') +
    `Giliran: ${TAMPIL[simbol[giliran]]} @${nomor(sesi.pemain[giliran])} — ketik nomor *1-9*.`
  );
}

function pasangTimerTtt(ctx, kunci, sesi) {
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.timer = setTimeout(async () => {
    sesi.timer = null;
    if (SESI.get(kunci) !== sesi) return;
    const siapa = sesi.pemain[sesi.giliran];
    sesi.lewat = sesi.lewat || {};
    sesi.lewat[siapa] = (sesi.lewat[siapa] || 0) + 1;

    if (sesi.lewat[siapa] >= 2) {
      const lawan = sesi.pemain[1 - sesi.giliran];
      bubar(kunci, sesi);
      const dapat = await kasihHadiah(ctx, lawan, HADIAH_TTT_MENANG);
      kirimJid(
        ctx,
        sesi.jid,
        `⌛ @${nomor(siapa)} dua kali kehabisan waktu — dianggap kalah.\n` +
        `🏆 Pemenang: @${nomor(lawan)}\n` +
        teksHadiah(dapat, HADIAH_TTT_MENANG),
        [lawan],
      );
      return;
    }

    sesi.giliran = 1 - sesi.giliran;
    kirimJid(
      ctx,
      sesi.jid,
      teksTtt(sesi, `⌛ @${nomor(siapa)} kehabisan waktu, giliran dilewati.`),
      [...sesi.pemain],
    );
    pasangTimerTtt(ctx, kunci, sesi);
  }, WAKTU.TTT);
}

async function langkahTtt(ctx, kunci, sesi, nomorSel) {
  const siapa = sesi.pemain[sesi.giliran];
  const simbol = sesi.giliran === 0 ? 'X' : 'O';
  const idx = Number(nomorSel) - 1;

  if (!Number.isInteger(idx) || idx < 0 || idx > 8) {
    await ctx.reply('Nomornya 1 sampai 9 ya.');
    return true;
  }
  if (sesi.papan[idx]) {
    await ctx.react('❌');
    await ctx.reply(`Kotak ${idx + 1} sudah diisi. Pilih yang kosong.`);
    return true;
  }

  sesi.papan[idx] = simbol;
  const juara = juaraTtt(sesi.papan);
  const seri = !juara && penuhTtt(sesi.papan);

  if (juara) {
    if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
    const menang = siapa;
    const kalah = sesi.pemain[1 - sesi.giliran];
    const papanAkhir = papanTtt(sesi.papan);
    bubar(kunci, sesi);
    const dapat = await kasihHadiah(ctx, menang, HADIAH_TTT_MENANG);
    kirimJid(
      ctx,
      sesi.jid,
      `🎮 *TIC TAC TOE*\n${papanAkhir}\n\n` +
      `🏆 ${TAMPIL[simbol]} @${nomor(menang)} menang!\n` +
      teksHadiah(dapat, HADIAH_TTT_MENANG),
      [menang],
    );
    return true;
  }

  if (seri) {
    if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
    const papanAkhir = papanTtt(sesi.papan);
    bubar(kunci, sesi);
    const [pa, pb] = sesi.pemain;
    await Promise.all([kasihHadiah(ctx, pa, HADIAH_TTT_SERI), kasihHadiah(ctx, pb, HADIAH_TTT_SERI)]);
    kirimJid(
      ctx,
      sesi.jid,
      `🎮 *TIC TAC TOE*\n${papanAkhir}\n\n🤝 Seri! Papan penuh.\n` +
      `💰 Masing-masing dapat +${HADIAH_TTT_SERI.money} money.`,
      [],
    );
    return true;
  }

  sesi.giliran = 1 - sesi.giliran;
  await ctx.react('✅');
  kirimJid(ctx, sesi.jid, teksTtt(sesi), [sesi.pemain[sesi.giliran]]);
  pasangTimerTtt(ctx, kunci, sesi);
  return true;
}

async function mulaiTtt(ctx, kunci, sesi) {
  sesi.fase = 'main';
  sesi.papan = Array(9).fill(null);
  sesi.giliran = 0;
  sesi.lewat = {};
  if (sesi.timer) clearTimeout(sesi.timer);
  await kirimJid(
    ctx,
    sesi.jid,
    teksTtt(sesi),
    [sesi.pemain[sesi.giliran]],
  );
  pasangTimerTtt(ctx, kunci, sesi);
}

// ─── Handler utama ───────────────────────────────────────────────────────────
module.exports = async function arenaHandler(ctx) {
  const { isGroup, isCmd, command, sender } = ctx;
  const kunci = kunciGrup(ctx);
  const sesi = SESI.get(kunci);
  // Satu grup bisa dilayani beberapa bot. Yang menjalankan sesi cuma bot
  // pemiliknya; bot lain diam supaya nggak ada dua game/dua balasan.
  if (sesi && sesi.botId !== ctx.botData.id) {
    // Lobi ttt boleh diambil alih bot lain di grup yang sama; game lain tetap milik bot pembuat.
    const bolehAdopsi = isCmd && CMD_TTT.has(command) && sesi.game === 'ttt';
    if (!bolehAdopsi) return false;
    console.log('[ttt] adopsi lobi dari bot', sesi.botId, '->', ctx.botData.id);
  }

  // ── Balasan suit di DM (pilihan harus rahasia) ─────────────────────────────
  // Dua bentuk: teks polos ("batu") atau perintah ".pilih batu" — yang kedua
  // dipakai kalau teks polos kebetulan ditelan plugin lain.
  if (!isGroup) {
    const tunggu = SUIT_TUNGGU.get(`${ctx.botData.id}:${sender}`);
    if (!tunggu) return false;
    if (isCmd && !CMD_PILIH.has(command)) return false;
    const pilihan = bacaPilihan(isCmd ? ctx.args[0] : ctx.body);
    if (!pilihan) {
      await dm(ctx, sender, 'Pilih salah satu: *batu*, *gunting*, atau *kertas*.');
      return true;
    }
    const { sesi: sesiSuit } = tunggu;
    sesiSuit.pilih[sender] = pilihan;
    SUIT_TUNGGU.delete(`${ctx.botData.id}:${sender}`);
    await dm(ctx, sender, `✅ Pilihan kamu tersimpan: ${PILIHAN[pilihan]} ${pilihan}. Tunggu lawan ya.`);

    if (sesiSuit.pemain.every((p) => sesiSuit.pilih[p])) {
      await selesaikanSuit(ctx, sesiSuit.jid, sesiSuit, null);
    }
    return true;
  }

  // ── Jawaban sambung kata / kuis (teks polos, bukan perintah) ───────────────
  if (isGroup && !isCmd && sesi) {
    if (sesi.game === 'ttt' && sesi.fase === 'main' && sesi.pemain[sesi.giliran] === sender) {
      const isi = String(ctx.body || '').trim();
      if (/^[1-9]$/.test(isi)) return langkahTtt(ctx, kunci, sesi, isi);
    }
    if (sesi.game === 'sambung' && sesi.mulai && sesi.pemain[sesi.giliran] === sender) {
      return jawabSambung(ctx, kunci, sesi);
    }
    if (sesi.game === 'kuis' && sesi.pemain.includes(sender)) {
      return jawabKuis(ctx, kunci, sesi);
    }
    if (sesi.game === 'antonim') {
      return jawabAntonim(ctx, kunci, sesi);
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
        mulaiSambung(ctx, kunci, sesi);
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
      `Host: *${ctx.prefix}sambung mulai* buat gas, *${ctx.prefix}sambung stop* buat batalin.\n\n` +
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

  // ── .antonim — tebak lawan kata, siapa pun di grup boleh jawab ───────────
  if (CMD_ANTONIM.has(command)) {
    if (!isGroup) { await ctx.reply('❌ Tebak antonim dimainkan di grup, bukan japri.'); return true; }
    const sub = String(ctx.args[0] || '').toLowerCase();

    if (sesi) {
      if (sesi.game === 'antonim' && sub === 'stop') {
        if (sesi.host !== sender) { await ctx.reply('❌ Yang bisa menghentikan cuma host.'); return true; }
        bubar(kunci, sesi);
        await ctx.reply('✅ Tebak antonim dihentikan.');
        return true;
      }
      if (sesi.game === 'antonim') {
        await ctx.reply('⚠️ Tebak antonim sedang jalan — jawab langsung di grup (atau host ketik *' + ctx.prefix + 'antonim stop*).');
        return true;
      }
      await ctx.reply(`⚠️ Masih ada game *${sesi.game}* jalan di grup ini.`);
      return true;
    }

    const baru = {
      game: 'antonim',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      soal: ambilAntonim(5),
      nomor: 0,
      skor: new Map(),
      timer: null,
    };
    SESI.set(kunci, baru);
    await kirim(
      ctx,
      `🔀 *TEBAK ANTONIM* — 5 soal lawan kata.\n` +
      `Siapa pun boleh jawab, yang paling cepat dia dapat.\n` +
      `Host bisa hentikan dengan *${ctx.prefix}antonim stop*.`,
    );
    setTimeout(() => {
      if (SESI.get(kunci) === baru) kirimSoalAntonim(ctx, kunci, baru);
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
      pilih: {},
      taruhan,
      timer: null,
    };
    SESI.set(kunci, baru);
    SUIT_TUNGGU.set(`${ctx.botData.id}:${sender}`, { sesi: baru });
    SUIT_TUNGGU.set(`${ctx.botData.id}:${lawan}`, { sesi: baru });

    const instruksi =
      `⚔️ *SUIT — pilih diam-diam*\n\n` +
      `Pilih salah satu, balas di chat ini (boleh juga .pilih batu):\n` +
      `• batu 🪨\n• gunting ✂️\n• kertas 📄\n\n` +
      `⏱ ${WAKTU.SUIT / 1000} detik. Pilihan kamu nggak akan dikirim ke grup.`;

    await dm(ctx, sender, instruksi);
    await dm(ctx, lawan, `Kamu ditantang suit oleh @${nomor(sender)}.\n\n${instruksi}`);

    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) === baru) selesaikanSuit(ctx, kunci, baru, 'waktu habis');
    }, WAKTU.SUIT);

    await kirim(
      ctx,
      `⚔️ *SUIT* — @${nomor(sender)} menantang @${nomor(lawan)}\n` +
      `Taruhan: *${taruhan > 0 ? `${rupiah(taruhan)} money` : 'tanpa taruhan'}*\n\n` +
      `Cek DM bot ya, pilih *batu / gunting / kertas* di sana (rahasia).\n` +
      `⏱ ${WAKTU.SUIT / 1000} detik.`,
      [sender, lawan],
    );
    return true;
  }


  // ── .ttt — lobi terbuka, yang mau ikut ketik .ttt lagi ────────────────────
  if (CMD_TTT.has(command)) {
    if (!isGroup) { await ctx.reply('❌ Tic tac toe dimainkan di grup.'); return true; }
    const sub = String(ctx.args[0] || '').toLowerCase();

    if (sesi && sesi.game === 'ttt') {
      if (sub === 'stop' || sub === 'batal' || sub === 'end') {
        if (sesi.host !== sender) { await ctx.reply('❌ Yang bisa membatalkan cuma host.'); return true; }
        if (sesi.timer) clearTimeout(sesi.timer);
        bubar(kunci, sesi);
        await ctx.reply('✅ Tic tac toe dibatalkan.');
        return true;
      }
      if (sesi.fase === 'lobi') {
        if (sesi.pemain.some(x=> nomor(x)===nomor(sender))) { await ctx.reply('⏳ Kamu sudah di lobi, tunggu lawan masuk ya.'); return true; }
        // pemain kedua masuk -> langsung mulai
        if (sesi.timer) clearTimeout(sesi.timer);
        sesi.pemain.push(sender);
        sesi.nama = sesi.nama || {};
        sesi.nama[nomor(sender)] = ctx.pushName || nomor(sender);
        sesi.botId = ctx.botData.id;
        sesi.fase = 'main';
        sesi.papan = Array(9).fill(null);
        sesi.giliran = 0;
        sesi.lewat = {};
        await kirim(ctx, teksTtt(sesi), [sesi.pemain[sesi.giliran]]);
        pasangTimerTtt(ctx, kunci, sesi);
        return true;
      }
      // fase main: langkah pakai nomor
      if (/^[1-9]$/.test(sub)) {
        if (nomor(sesi.pemain[sesi.giliran]) !== nomor(sender)) {
          await ctx.reply('⏳ Bukan giliran kamu.');
          return true;
        }
        return langkahTtt(ctx, kunci, sesi, sub);
      }
      await ctx.reply(`Game sedang jalan. Ketik nomor 1-9 buat langkah, atau *${ctx.prefix}ttt stop*.`);
      return true;
    }

    if (sesi) {
      // game lain masih jalan -> TOLAK, jangan ditimpa (game aktif = terkunci)
      const perintah = sesi.game === 'ttt' ? 'ttt' : sesi.game;
      await ctx.reply(`⚠️ Game *${sesi.game}* masih jalan di grup ini. Selesaikan dulu, atau host ketik *${ctx.prefix}${perintah} stop*.`);
      return true;
    }

    // belum ada sesi -> buka lobi 1 menit
    const baru = {
      game: 'ttt',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender],
      nama: { [nomor(sender)]: ctx.pushName || nomor(sender) },
      fase: 'lobi',
      papan: Array(9).fill(null),
      giliran: 0,
      lewat: {},
      timer: null,
    };
    SESI.set(kunci, baru);

    await kirim(
      ctx,
      `🎮 *TIC TAC TOE* — lobi dibuka oleh *${ctx.pushName || nomor(sender)}*\n` +
      `Yang mau ikut ketik *${ctx.prefix}ttt* — pemain kedua langsung masuk dan game mulai.\n` +
      `⏱ 60 detik.`,
    );
    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) !== baru) return;
      bubar(kunci, baru);
      kirimJid(ctx, baru.jid, `⌛ Lobi tic tac toe sepi 2 menit — dibatalkan.`, [sender]);
    }, 120_000);
    return true;
  }

  return false;
};
