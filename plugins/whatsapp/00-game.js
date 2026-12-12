'use strict';

/**
 * plugins/00-game.js
 * Semua mini game dalam satu file.
 *
 * Commands:
 *  .asahotak    → tebak jawaban (exact + fuzzy similarity)
 *  .clue       → hint konsonan disembunyikan
 *  .caklontong  → tebak absurd ala Cak Lontong, semua teks react 🤔
 *  .family100   → tebak banyak jawaban bersama-sama
 *  .fisika      → pilgan fisika A/B/C/D, skor per level
 *  .kuisislami  → pilgan islami A/B/C/D
 *  .nyerah      → reveal + reward (berlaku untuk game apapun yang aktif)
 *  .tebak-*     → tebakbendera, tebakanime, tebakchara, tebakgambar (gambar dari API)
 *
 * Rule: 1 grup = 1 game aktif (via sharedStore)
 */

const { rapikanError } = require('../../engine/pesanError');
const { db }      = require('../../engine/store');
const sharedStore = require('../../engine/gameStore');
const { bagiHadiah } = require('../../engine/hadiah');

// API YaPari v2 membungkus payload di `.data` (versi lama: `.results`). Terima keduanya.
const hasilApi = (r) => (r && (r.result || r.data || r.results)) || {};

const TIMEOUT_MS      = 60000;  // 60 detik (asahotak, caklontong)
const TIMEOUT_F100_MS = 120000; // 120 detik (family100)
const TIMEOUT_FISIKA  = 30000;  // 30 detik (fisika, kuisislami)

// Skor fisika per level
const FISIKA_SCORE = { easy: 150, medium: 300, hard: 500 };
// ─── Bank lokal tebak artis (dipakai kalau API /api/game/tebakartis gagal) ───
// Isi: nama artis/band, genre, asal, tahun debut/terbentuk, lagu populer.
const BANK_ARTIS = [
  { nama: 'Sheila on 7', genre: 'Pop rock', asal: 'Yogyakarta, Indonesia', tahun: 1996, lagu: ['Dan', 'Kukatakan Dengan Indah', 'Melompat Lebih Tinggi'] },
  { nama: 'Dewa 19', genre: 'Rock', asal: 'Surabaya, Indonesia', tahun: 1986, lagu: ['Kangen', 'Roman Picisan', 'Pupus'] },
  { nama: 'Padi', genre: 'Pop rock', asal: 'Surabaya, Indonesia', tahun: 1997, lagu: ['Semua Tak Sama', 'Begitu Indah', 'Kasih Tak Sampai'] },
  { nama: 'Noah', genre: 'Pop rock', asal: 'Bandung, Indonesia', tahun: 2000, lagu: ['Separuh Aku', 'Bintang di Surga', 'Andai Ku Bisa'] },
  { nama: 'Iwan Fals', genre: 'Folk rock', asal: 'Jakarta, Indonesia', tahun: 1979, lagu: ['Bento', 'Bongkar', 'Ibu'] },
  { nama: 'Slank', genre: 'Rock', asal: 'Jakarta, Indonesia', tahun: 1983, lagu: ['Terlalu Manis', 'Virus', 'Ku Tak Bisa'] },
  { nama: 'God Bless', genre: 'Hard rock', asal: 'Surabaya, Indonesia', tahun: 1973, lagu: ['Rumah Kita', 'Semut Hitam', 'Panggung Sandiwara'] },
  { nama: 'Koes Plus', genre: 'Pop lawas', asal: 'Surabaya, Indonesia', tahun: 1969, lagu: ['Kolam Susu', 'Bujangan', 'Tul Jaenak'] },
  { nama: 'Gigi', genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 1994, lagu: ['Janji', 'Nakal', '11 Januari'] },
  { nama: 'Ungu', genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 1996, lagu: ['Demi Waktu', 'Cinta Dalam Hati', 'Bayang Semu'] },
  { nama: "D'Masiv", genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 2003, lagu: ['Cinta Ini Membunuhku', 'Jangan Menyerah', 'Rindu Setengah Mati'] },
  { nama: 'Armada', genre: 'Pop', asal: 'Jakarta, Indonesia', tahun: 2007, lagu: ['Pergi Pagi Pulang Pagi', 'Asal Kau Bahagia', 'Mau Dibawa Kemana'] },
  { nama: 'ST12', genre: 'Pop melayu', asal: 'Bandung, Indonesia', tahun: 2004, lagu: ['Cinta Tak Harus Memiliki', 'Jangan Pernah Berubah', 'Puspa'] },
  { nama: 'Wali', genre: 'Pop melayu', asal: 'Cirebon, Indonesia', tahun: 1999, lagu: ['Cari Jodoh', 'Si Udin Bertanya', 'Dik'] },
  { nama: 'Kangen Band', genre: 'Pop melayu', asal: 'Lampung, Indonesia', tahun: 2005, lagu: ['Tentang Aku Kau dan Dia', 'Cinta Terlarang', 'Yolanda'] },
  { nama: 'Raisa', genre: 'Pop soul', asal: 'Jakarta, Indonesia', tahun: 2011, lagu: ['Could It Be', 'Serba Salah', 'Kali Kedua'] },
  { nama: 'Tulus', genre: 'Pop jazz', asal: 'Bukittinggi, Indonesia', tahun: 2011, lagu: ['Hati-Hati di Jalan', 'Monokrom', 'Pamit'] },
  { nama: 'Judika', genre: 'Pop rock', asal: 'Dairi, Sumatera Utara', tahun: 2007, lagu: ['Bukan Rayuan Gombal', 'Jadi Aku Sebentar Saja', 'Putus Atau Terus'] },
  { nama: 'Rossa', genre: 'Pop', asal: 'Sumedang, Indonesia', tahun: 1996, lagu: ['Tegar', 'Hati Yang Kau Sakiti', 'Jangan Tutup Dirimu'] },
  { nama: 'Andmesh', genre: 'Pop balada', asal: 'Kupang, NTT', tahun: 2019, lagu: ['Cinta Luar Biasa', 'Hanya Rindu', 'Kumau Dia'] },
  { nama: 'Mahalini', genre: 'Pop', asal: 'Denpasar, Bali', tahun: 2020, lagu: ['Sial', 'Melawan Restu', 'Bawa Dia Kembali'] },
  { nama: 'Tiara Andini', genre: 'Pop', asal: 'Jember, Indonesia', tahun: 2020, lagu: ['Pesan Terakhir', 'Maafkan Aku', 'Gemintang Hatiku'] },
  { nama: 'Nadin Amizah', genre: 'Folk pop', asal: 'Bandung, Indonesia', tahun: 2019, lagu: ['Bertaut', 'Sorai', 'Rayuan Perempuan Gila'] },
  { nama: 'Pamungkas', genre: 'Pop soul', asal: 'Jakarta, Indonesia', tahun: 2018, lagu: ['To the Bone', 'One Only', 'I Gotta Get Drunk'] },
  { nama: 'Hindia', genre: 'Indie pop', asal: 'Jakarta, Indonesia', tahun: 2019, lagu: ['Evaluasi', 'Secukupnya', 'Rumah ke Rumah'] },
  { nama: 'Fiersa Besari', genre: 'Folk', asal: 'Bandung, Indonesia', tahun: 2016, lagu: ['Waktu Yang Salah', 'Runtuh', 'April'] },
  { nama: 'Payung Teduh', genre: 'Folk jazz', asal: 'Jakarta, Indonesia', tahun: 2010, lagu: ['Akad', 'Untuk Perempuan Yang Sedang Dalam Pelukan', 'Berdua Saja'] },
  { nama: 'Efek Rumah Kaca', genre: 'Indie rock', asal: 'Jakarta, Indonesia', tahun: 2001, lagu: ['Melankolia', 'Cinta Melulu', 'Balerina'] },
  { nama: 'Fourtwnty', genre: 'Folk pop', asal: 'Jakarta, Indonesia', tahun: 2010, lagu: ['Zona Nyaman', 'Fana', 'Kusut'] },
  { nama: 'Radja', genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 1999, lagu: ['Yakin Aku Cinta Kamu', 'Jujur', 'Tulus'] },
  { nama: 'Coldplay', genre: 'Alternative rock', asal: 'London, Inggris', tahun: 1996, lagu: ['Yellow', 'Fix You', 'Viva La Vida'] },
  { nama: 'Ed Sheeran', genre: 'Pop akustik', asal: 'Halifax, Inggris', tahun: 2005, lagu: ['Shape of You', 'Perfect', 'Photograph'] },
  { nama: 'Taylor Swift', genre: 'Pop country', asal: 'Nashville, Amerika Serikat', tahun: 2006, lagu: ['Love Story', 'Blank Space', 'Anti-Hero'] },
  { nama: 'Bruno Mars', genre: 'Pop funk', asal: 'Honolulu, Amerika Serikat', tahun: 2004, lagu: ['Just the Way You Are', 'Grenade', 'Locked Out of Heaven'] },
  { nama: 'Billie Eilish', genre: 'Pop alternatif', asal: 'Los Angeles, Amerika Serikat', tahun: 2015, lagu: ['bad guy', 'lovely', 'Happier Than Ever'] },
  { nama: 'Queen', genre: 'Rock klasik', asal: 'London, Inggris', tahun: 1970, lagu: ['Bohemian Rhapsody', 'We Will Rock You', 'Don\u2019t Stop Me Now'] },
  { nama: 'The Beatles', genre: 'Rock klasik', asal: 'Liverpool, Inggris', tahun: 1960, lagu: ['Hey Jude', 'Let It Be', 'Come Together'] },
  { nama: 'Maroon 5', genre: 'Pop rock', asal: 'Los Angeles, Amerika Serikat', tahun: 1994, lagu: ['Sugar', 'Payphone', 'Memories'] },
  { nama: 'Linkin Park', genre: 'Nu metal', asal: 'California, Amerika Serikat', tahun: 1996, lagu: ['In the End', 'Numb', 'Faint'] },
  { nama: 'Nirvana', genre: 'Grunge', asal: 'Aberdeen, Amerika Serikat', tahun: 1987, lagu: ['Smells Like Teen Spirit', 'Come as You Are', 'Lithium'] },
  { nama: 'Metallica', genre: 'Heavy metal', asal: 'Los Angeles, Amerika Serikat', tahun: 1981, lagu: ['Nothing Else Matters', 'Enter Sandman', 'Master of Puppets'] },
  { nama: 'Radiohead', genre: 'Alternative rock', asal: 'Oxford, Inggris', tahun: 1985, lagu: ['Creep', 'Karma Police', 'No Surprises'] },
  { nama: 'BTS', genre: 'K-pop', asal: 'Seoul, Korea Selatan', tahun: 2013, lagu: ['Dynamite', 'Butter', 'Spring Day'] },
  { nama: 'BLACKPINK', genre: 'K-pop', asal: 'Seoul, Korea Selatan', tahun: 2016, lagu: ['How You Like That', 'DDU-DU DDU-DU', 'Shut Down'] },
  { nama: 'Adele', genre: 'Pop soul', asal: 'London, Inggris', tahun: 2006, lagu: ['Someone Like You', 'Rolling in the Deep', 'Hello'] },
  { nama: 'Dua Lipa', genre: 'Pop dance', asal: 'London, Inggris', tahun: 2015, lagu: ['Levitating', 'New Rules', 'Don\u2019t Start Now'] },
  { nama: 'The Weeknd', genre: 'R&B pop', asal: 'Toronto, Kanada', tahun: 2010, lagu: ['Blinding Lights', 'Save Your Tears', 'Starboy'] },
  { nama: 'One Direction', genre: 'Pop', asal: 'London, Inggris', tahun: 2010, lagu: ['What Makes You Beautiful', 'Night Changes', 'Story of My Life'] },
  { nama: 'Michael Jackson', genre: 'Pop', asal: 'Gary, Amerika Serikat', tahun: 1964, lagu: ['Billie Jean', 'Beat It', 'Thriller'] },
];

// Nama polos: huruf kecil, tanpa tanda baca, tanpa spasi ganda
function namaPolos(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Satu clue artis siap kirim (dipakai juga oleh .clue)
function kartuArtis(data, p) {
  const lagu = (data.lagu || []).slice(0, 3).map(l => `_"${l}"_`).join(', ');
  const baris = [
    data.kategori ? `🏷️ Kategori: *${data.kategori}*` : '',
    data.genre ? `🎼 Genre: *${data.genre}*` : '',
    data.asal ? `🌏 Asal: ${data.asal}` : '',
    data.tahun ? `📅 Debut: *${data.tahun}*` : '',
    lagu ? `💽 Lagu: ${lagu}` : '',
  ].filter(Boolean);
  if (!baris.length) baris.push(data.gambar ? '🖼️ Ini foto siapa? Tebak namanya!' : '🎲 Tebak nama artisnya!');
  return (
    `🎤 *TEBAK ARTIS*\n\n` +
    (baris.length ? baris.join('\n') + '\n\n' : '') +
    `┌─────────────────\n` +
    `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
    `│ 💬 Ketik nama artis/band!\n` +
    `│ 💡 Clue: ketik *${p}clue*\n` +
    `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
    `└─────────────────`
  );
}


// ─── Helper: angka acak dalam range ──────────────────────────────────────────
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }

// ─── Simple string similarity (Dice coefficient) ─────────────────────────────
function similarity(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const getBigrams = str => {
    const bigrams = new Set();
    for (let i = 0; i < str.length - 1; i++) bigrams.add(str.slice(i, i + 2));
    return bigrams;
  };
  const biA = getBigrams(a);
  const biB = getBigrams(b);
  let intersection = 0;
  for (const bi of biA) if (biB.has(bi)) intersection++;
  return (2 * intersection) / (biA.size + biB.size);
}

// ─── Random reward — salah satu dari 5 tipe ──────────────────────────────────
const REWARD_TYPES = [
  { field: 'money',      emoji: '💰', label: 'Money'     },
  { field: 'xp',         emoji: '⭐', label: 'XP'        },
  { field: 'healt',      emoji: '❤️',  label: 'HP'        },
  { field: 'lim',        emoji: '⚡', label: 'lim'       },
  { field: 'bank_money', emoji: '🏦', label: 'Money bank' },
];

async function giveReward(botId, sender, minVal, maxVal) {
  const type   = REWARD_TYPES[Math.floor(Math.random() * REWARD_TYPES.length)];
  const amount = randInt(minVal, maxVal);
  try {
    await db.rpg.tambah(botId, sender, { [type.field]: amount }, { terdaftarSaja: true });
  } catch { /* non-critical */ }
  return { ...type, amount };
}

// ─── Reward ke banyak partisipan (caklontong) ─────────────────────────────────
async function rewardParticipants(botId, participants) {
  const results = [];
  for (const sender of participants) {
    const r = await giveReward(botId, sender, 50, 150);
    results.push({ sender, ...r });
  }
  return results;
}

// ─── Build papan skor family100 ───────────────────────────────────────────────
function buildBoard(jawabanList, found) {
  return jawabanList.map((jaw, i) => {
    const f = found.get(i);
    return f ? `${i + 1}. ✅ *${jaw}*` : `${i + 1}. ____`;
  }).join('\n');
}

// ─── Store wrappers ───────────────────────────────────────────────────────────
const asahotakStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'asahotak',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'asahotak' }),
  delete: (jid) => sharedStore.delete(jid),
};

const clStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'caklontong',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'caklontong' }),
  delete: (jid) => sharedStore.delete(jid),
};

const f100Store = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'family100',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'family100' }),
  delete: (jid) => sharedStore.delete(jid),
};

const fisikaStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'fisika',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'fisika' }),
  delete: (jid) => sharedStore.delete(jid),
};

const islamiStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'kuisislami',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'kuisislami' }),
  delete: (jid) => sharedStore.delete(jid),
};

const mathStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'math',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'math' }),
  delete: (jid) => sharedStore.delete(jid),
};

const siapakahakuStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'siapakahaku',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'siapakahaku' }),
  delete: (jid) => sharedStore.delete(jid),
};

const singkatanStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'singkatan',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'singkatan' }),
  delete: (jid) => sharedStore.delete(jid),
};

const susunKataStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'susunkata',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'susunkata' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakAnimeStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakanime',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakanime' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakBenderaStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakbendera',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakbendera' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakCharaStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakchara',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakchara' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakGambarStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakgambar',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakgambar' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakArtisStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakartis',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakartis' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakFilmStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakfilm',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakfilm' }),
  delete: (jid) => sharedStore.delete(jid),
};


// ─── Bank lokal tebak film (dipakai kalau API /api/game/tebakfilm gagal) ─────
const BANK_FILM = [
  { judul: 'Laskar Pelangi', tahun: 2008, genre: 'Drama', sutradara: 'Riri Riza', pemain: ['Cut Mini', 'Ikranagara'] },
  { judul: 'Ada Apa dengan Cinta?', tahun: 2002, genre: 'Romantis', sutradara: 'Rudi Soedjarwo', pemain: ['Dian Sastrowardoyo', 'Nicholas Saputra'] },
  { judul: 'Pengabdi Setan', tahun: 2017, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Bront Palarae'] },
  { judul: 'Pengabdi Setan 2: Communion', tahun: 2022, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Endy Arfian'] },
  { judul: 'Impetigore', tahun: 2019, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Marissa Anita'] },
  { judul: 'Marlina si Pembunuh dalam Empat Babak', tahun: 2017, genre: 'Drama', sutradara: 'Mouly Surya', pemain: ['Marsha Timothy', 'Egi Fedly'] },
  { judul: 'The Raid', tahun: 2011, genre: 'Aksi', sutradara: 'Gareth Evans', pemain: ['Iko Uwais', 'Joe Taslim'] },
  { judul: 'The Raid 2', tahun: 2014, genre: 'Aksi', sutradara: 'Gareth Evans', pemain: ['Iko Uwais', 'Arifin Putra'] },
  { judul: 'Dilan 1990', tahun: 2018, genre: 'Romantis', sutradara: 'Fajar Bustomi', pemain: ['Iqbaal Ramadhan', 'Vanesha Prescilla'] },
  { judul: 'Habibie & Ainun', tahun: 2012, genre: 'Biografi', sutradara: 'Faozan Rizal', pemain: ['Reza Rahadian', 'Bunga Citra Lestari'] },
  { judul: 'Warkop DKI Reborn', tahun: 2016, genre: 'Komedi', sutradara: 'Anggy Umbara', pemain: ['Vino G. Bastian', 'Tora Sudiro'] },
  { judul: 'KKN di Desa Penari', tahun: 2022, genre: 'Horor', sutradara: 'Awi Suryadi', pemain: ['Adinda Thomas', 'Marthino Lio'] },
  { judul: 'Sewu Dino', tahun: 2023, genre: 'Horor', sutradara: 'Kimo Stamboel', pemain: ['Mikha Tambayong', 'Rio Dewanto'] },
  { judul: 'Ngeri-Ngeri Sedap', tahun: 2022, genre: 'Komedi drama', sutradara: 'Bene Dion Rajagukguk', pemain: ['Arswendy Bening Swara', 'Tika Panggabean'] },
  { judul: 'Gundala', tahun: 2019, genre: 'Superhero', sutradara: 'Joko Anwar', pemain: ['Abimana Aryasatya', 'Tara Basro'] },
  { judul: 'Mencuri Raden Saleh', tahun: 2022, genre: 'Aksi', sutradara: 'Angga Dwimas Sasongko', pemain: ['Iqbaal Ramadhan', 'Angga Yunanda'] },
  { judul: 'Pengabdi Setan 2', tahun: 2022, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Nasarius Sudaryono'] },
  { judul: 'Ada Apa Dengan Cinta 2', tahun: 2016, genre: 'Romantis', sutradara: 'Riri Riza', pemain: ['Dian Sastrowardoyo', 'Nicholas Saputra'] },
  { judul: 'Titanic', tahun: 1997, genre: 'Romansa', sutradara: 'James Cameron', pemain: ['Leonardo DiCaprio', 'Kate Winslet'] },
  { judul: 'Avatar', tahun: 2009, genre: 'Fiksi ilmiah', sutradara: 'James Cameron', pemain: ['Sam Worthington', 'Zoe Saldana'] },
  { judul: 'Inception', tahun: 2010, genre: 'Fiksi ilmiah', sutradara: 'Christopher Nolan', pemain: ['Leonardo DiCaprio', 'Joseph Gordon-Levitt'] },
  { judul: 'Interstellar', tahun: 2014, genre: 'Fiksi ilmiah', sutradara: 'Christopher Nolan', pemain: ['Matthew McConaughey', 'Anne Hathaway'] },
  { judul: 'The Dark Knight', tahun: 2008, genre: 'Superhero', sutradara: 'Christopher Nolan', pemain: ['Christian Bale', 'Heath Ledger'] },
  { judul: 'Oppenheimer', tahun: 2023, genre: 'Biografi', sutradara: 'Christopher Nolan', pemain: ['Cillian Murphy', 'Robert Downey Jr.'] },
  { judul: 'Parasite', tahun: 2019, genre: 'Thriller', sutradara: 'Bong Joon-ho', pemain: ['Song Kang-ho', 'Choi Woo-shik'] },
  { judul: 'Everything Everywhere All at Once', tahun: 2022, genre: 'Aksi komedi', sutradara: 'Daniel Kwan & Daniel Scheinert', pemain: ['Michelle Yeoh', 'Ke Huy Quan'] },
  { judul: 'Avengers: Endgame', tahun: 2019, genre: 'Superhero', sutradara: 'Anthony & Joe Russo', pemain: ['Robert Downey Jr.', 'Chris Evans'] },
  { judul: 'Spider-Man: No Way Home', tahun: 2021, genre: 'Superhero', sutradara: 'Jon Watts', pemain: ['Tom Holland', 'Zendaya'] },
  { judul: 'Joker', tahun: 2019, genre: 'Drama', sutradara: 'Todd Phillips', pemain: ['Joaquin Phoenix', 'Robert De Niro'] },
  { judul: 'The Godfather', tahun: 1972, genre: 'Kriminal', sutradara: 'Francis Ford Coppola', pemain: ['Marlon Brando', 'Al Pacino'] },
  { judul: 'Pulp Fiction', tahun: 1994, genre: 'Kriminal', sutradara: 'Quentin Tarantino', pemain: ['John Travolta', 'Samuel L. Jackson'] },
  { judul: 'Forrest Gump', tahun: 1994, genre: 'Drama', sutradara: 'Robert Zemeckis', pemain: ['Tom Hanks', 'Robin Wright'] },
  { judul: 'The Shawshank Redemption', tahun: 1994, genre: 'Drama', sutradara: 'Frank Darabont', pemain: ['Tim Robbins', 'Morgan Freeman'] },
  { judul: 'Fight Club', tahun: 1999, genre: 'Thriller', sutradara: 'David Fincher', pemain: ['Brad Pitt', 'Edward Norton'] },
  { judul: 'Whiplash', tahun: 2014, genre: 'Drama musik', sutradara: 'Damien Chazelle', pemain: ['Miles Teller', 'J.K. Simmons'] },
  { judul: 'La La Land', tahun: 2016, genre: 'Musikal', sutradara: 'Damien Chazelle', pemain: ['Ryan Gosling', 'Emma Stone'] },
  { judul: 'Spirited Away', tahun: 2001, genre: 'Animasi', sutradara: 'Hayao Miyazaki', pemain: ['Rumi Hiiragi', 'Miyu Irino'] },
  { judul: 'Your Name', tahun: 2016, genre: 'Animasi', sutradara: 'Makoto Shinkai', pemain: ['Ryunosuke Kamiki', 'Mone Kamishiraishi'] },
  { judul: "Howl's Moving Castle", tahun: 2004, genre: 'Animasi', sutradara: 'Hayao Miyazaki', pemain: ['Chieko Baisho', 'Takuya Kimura'] },
  { judul: 'Toy Story', tahun: 1995, genre: 'Animasi', sutradara: 'John Lasseter', pemain: ['Tom Hanks', 'Tim Allen'] },
  { judul: 'Frozen', tahun: 2013, genre: 'Animasi', sutradara: 'Chris Buck & Jennifer Lee', pemain: ['Idina Menzel', 'Kristen Bell'] },
  { judul: 'Coco', tahun: 2017, genre: 'Animasi', sutradara: 'Lee Unkrich', pemain: ['Anthony Gonzalez', 'Gael Garcia Bernal'] },
  { judul: 'Dune', tahun: 2021, genre: 'Fiksi ilmiah', sutradara: 'Denis Villeneuve', pemain: ['Timothee Chalamet', 'Rebecca Ferguson'] },
  { judul: 'John Wick', tahun: 2014, genre: 'Aksi', sutradara: 'Chad Stahelski', pemain: ['Keanu Reeves', 'Michael Nyqvist'] },
  { judul: 'Mad Max: Fury Road', tahun: 2015, genre: 'Aksi', sutradara: 'George Miller', pemain: ['Tom Hardy', 'Charlize Theron'] },
  { judul: 'Get Out', tahun: 2017, genre: 'Horor thriller', sutradara: 'Jordan Peele', pemain: ['Daniel Kaluuya', 'Allison Williams'] },
  { judul: 'The Conjuring', tahun: 2013, genre: 'Horor', sutradara: 'James Wan', pemain: ['Vera Farmiga', 'Patrick Wilson'] },
  { judul: 'Train to Busan', tahun: 2016, genre: 'Horor aksi', sutradara: 'Yeon Sang-ho', pemain: ['Gong Yoo', 'Ma Dong-seok'] },
  { judul: "Harry Potter and the Sorcerer's Stone", tahun: 2001, genre: 'Fantasi', sutradara: 'Chris Columbus', pemain: ['Daniel Radcliffe', 'Emma Watson'] },
  { judul: 'The Lord of the Rings: The Fellowship of the Ring', tahun: 2001, genre: 'Fantasi', sutradara: 'Peter Jackson', pemain: ['Elijah Wood', 'Ian McKellen'] },
  { judul: 'Star Wars: A New Hope', tahun: 1977, genre: 'Fiksi ilmiah', sutradara: 'George Lucas', pemain: ['Mark Hamill', 'Harrison Ford'] },
  { judul: 'Jurassic Park', tahun: 1993, genre: 'Petualangan', sutradara: 'Steven Spielberg', pemain: ['Sam Neill', 'Laura Dern'] },
  { judul: 'The Matrix', tahun: 1999, genre: 'Fiksi ilmiah', sutradara: 'The Wachowskis', pemain: ['Keanu Reeves', 'Laurence Fishburne'] },
];

// Judul polos untuk pencocokan: buang tanda baca + artikel depan
function judulPolos(s) {
  return String(s || '')
    .toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(the|a|an) /, '')
    .trim();
}

// Satu kartu clue film siap kirim (dipakai juga oleh .clue)
function kartuFilm(data, p) {
  const pemain = (data.pemain || []).slice(0, 2).join(' • ');
  const baris = [
    data.genre ? `🎭 Genre: *${data.genre}*` : '',
    data.tahun ? `📅 Tahun: *${data.tahun}*` : '',
    data.sutradara ? `🎥 Sutradara: ${data.sutradara}` : '',
    pemain ? `⭐ Pemain: ${pemain}` : '',
  ].filter(Boolean);
  if (!baris.length) baris.push('🎥 Tonton klipnya, lalu tebak judul filmnya.');
  return (
    `🎬 *TEBAK FILM*\n\n` +
    baris.join('\n') + '\n\n' +
    `┌─────────────────\n` +
    `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
    `│ 💬 Ketik judul filmnya!\n` +
    `│ 💡 Clue: ketik *${p}clue*\n` +
    `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
    `└─────────────────`
  );
}

// ─── Helper: build soal pilgan (dipakai fisika & kuisislami) ─────────────────
function parsePilgan(pilihan, jawaban) {
  const huruf      = ['A', 'B', 'C', 'D'];
  const jawabanIdx = pilihan.findIndex(p => p.toLowerCase() === jawaban.toLowerCase());
  const jawabanHuruf = huruf[jawabanIdx >= 0 ? jawabanIdx : 0];
  const pilihanTeks  = pilihan.map((p, i) => `${huruf[i]}. ${p}`).join('\n');
  return { jawabanHuruf, pilihanTeks };
}

// ─── Main handler ─────────────────────────────────────────────────────────────
module.exports = async function gameHandler(ctx) {
  const { command, reply, react, client, jid, sender, msg, botData, isCmd } = ctx;
  const p = botData.prefix;

  const rawMsg   = msg?.message || {};
  const teksUser = (
    rawMsg?.extendedTextMessage?.text ||
    rawMsg?.conversation ||
    rawMsg?.imageMessage?.caption ||
    ''
  ).trim();

  const activeGame = sharedStore.activeGame(jid);
  // Log [GAME] hanya saat ada game aktif (bukan tiap pesan)
  if (activeGame) {
    console.log(`[GAME] jid=${jid} isCmd=${isCmd} activeGame=${activeGame} teks="${teksUser}"`);
  }

  // ── ASAHOTAK: cek jawaban di setiap pesan ────────────────────────────────────
  if (activeGame === 'asahotak') {
    const session   = asahotakStore.get(jid);
    const teksLower = teksUser.toLowerCase();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const sim       = teksLower ? similarity(teksLower, jawaban) : -1;

    console.log(`[ASAHOTAK] teksUser="${teksLower}" jawaban="${jawaban}" sim=${sim >= 0 ? sim.toFixed(2) : 'n/a'}`);

    if (teksLower) {
      if (teksLower === jawaban || sim >= 0.85) {
        clearTimeout(session.timer);
        asahotakStore.delete(jid);
        const minR = session.hintUsed ? 150 : 300;
        const maxR = session.hintUsed ? 300 : 500;
        const r    = await giveReward(botData.id, sender, minR, maxR);
        const nama = ctx.pushName || sender.split('@')[0];
        await reply(
          `✅ *Benar!*\n\n` +
          `👤 ${nama} menjawab dengan benar!\n` +
          `💡 Jawaban: *${session.jawaban}*\n` +
          `${r.emoji} +${r.amount} ${r.label}${session.hintUsed ? ' _(pakai hint)_' : ''}`
        );
        return true;
      } else if (sim >= 0.65) {
        await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
        return true;
      } else if (!isCmd) {
        await react('❌');
        return true;
      }
    }
  }

  // ── CAKLONTONG: cek jawaban + catat partisipan ───────────────────────────
  if (activeGame === 'caklontong' && teksUser && !isCmd) {
    const session   = clStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.answer.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[CAKLONTONG] tebakan dari ${sender}: "${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);

    session.participants.add(sender);

    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      clStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 400);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menjawab dengan benar!\n` +
        `💡 Jawaban: *${session.answer}*\n` +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        `📖 _${session.detail}_`
      );
    } else if (sim >= 0.65) {
      await react('🤔');
    } else {
      await react('❌');
    }
    return true;
  }

  // ── FAMILY100: cek jawaban ke semua yang belum ditemukan ─────────────────────
  if (activeGame === 'family100' && teksUser && !isCmd) {
    const session   = f100Store.get(jid);
    const teksLower = teksUser.toLowerCase();
    let matched = false;
    let hampir  = false;

    for (let i = 0; i < session.sisa.length; i++) {
      const jawLower = session.sisa[i].toLowerCase();
      const sim      = similarity(teksLower, jawLower);
      console.log(`[F100] teks="${teksLower}" vs "${jawLower}" sim=${sim.toFixed(2)}`);

      if (teksLower === jawLower || sim >= 0.85) {
        const jawabanAsli = session.sisa[i];
        const origIdx     = session.jawaban.findIndex(j => j.toLowerCase() === jawLower);
        session.sisa.splice(i, 1);
        session.found.set(origIdx, { jawaban: jawabanAsli, finder: sender });

        const h     = (await bagiHadiah(db, botData.id, [sender]))[0];
        const nama  = ctx.pushName || sender.split('@')[0];
        const hadiah = h
          ? `💰 +${h.money} money · ⭐ +${h.xp} XP` +
            (h.naik ? ` _(naik ke level ${h.level})_` : '') +
            (h.energi ? ` · ⚡ +${h.energi}` : '')
          : '⚠️ _belum dapat hadiah — daftar dulu: .daftar_';

        const board = buildBoard(session.jawaban, session.found);
        const sisa  = session.sisa.length;

        await react('✅');
        await client.message.send(jid,
          `✅ *${nama}* menemukan jawaban!\n` +
          `💡 *${jawabanAsli}* • ${hadiah}\n\n` +
          `📊 *Progress:* ${session.found.size}/${session.jawaban.length}\n\n` +
          `${board}\n\n` +
          (sisa > 0 ? `_Masih ${sisa} jawaban tersisa!_` : '')
        );

        matched = true;

        if (session.sisa.length === 0) {
          clearTimeout(session.timer);
          f100Store.delete(jid);
          await client.message.send(jid,
            `🎉 *SEMUA JAWABAN DITEMUKAN!*\n\n` +
            `❓ Soal: _${session.soal}_\n\n` +
            `${board}\n\n` +
            `Game selesai! GG semua! 🏆`
          );
        }
        break;
      } else if (sim >= 0.65) {
        hampir = true;
      }
    }

    if (!matched) {
      await react(hampir ? '🤔' : '❌');
    }
    return true;
  }

  // ── FISIKA: deteksi A/B/C/D ───────────────────────────────────────────────
  if (activeGame === 'fisika' && teksUser && !isCmd) {
    const teksUp  = teksUser.toUpperCase();
    const session = fisikaStore.get(jid);
    if (session && ['A', 'B', 'C', 'D'].includes(teksUp)) {
      console.log(`[FISIKA] jawaban=${teksUp} benar=${session.jawabanHuruf}`);
      if (teksUp === session.jawabanHuruf) {
        clearTimeout(session.timer);
        fisikaStore.delete(jid);
        const baseMin = FISIKA_SCORE[session.level] || 300;
        const baseMax = baseMin + Math.floor(baseMin * 0.3);
        const r       = await giveReward(botData.id, sender, baseMin, baseMax);
        const nama    = ctx.pushName || sender.split('@')[0];
        await reply(
          `✅ *Benar!*\n\n` +
          `👤 ${nama} menjawab dengan benar!\n` +
          `💡 Jawaban: *${session.jawabanHuruf}. ${session.jawaban}*\n` +
          `${r.emoji} +${r.amount} ${r.label}\n\n` +
          `📖 _${session.deskripsi}_`
        );
      } else {
        await react('❌');
      }
      return true;
    }
  }

  // ── KUISISLAMI: deteksi A/B/C/D ──────────────────────────────────────────
  if (activeGame === 'kuisislami' && teksUser && !isCmd) {
    const teksUp  = teksUser.toUpperCase();
    const session = islamiStore.get(jid);
    if (session && ['A', 'B', 'C', 'D'].includes(teksUp)) {
      console.log(`[KUISISLAMI] jawaban=${teksUp} benar=${session.jawabanHuruf}`);
      if (teksUp === session.jawabanHuruf) {
        clearTimeout(session.timer);
        islamiStore.delete(jid);
        const r    = await giveReward(botData.id, sender, 200, 400);
        const nama = ctx.pushName || sender.split('@')[0];
        await reply(
          `✅ *Benar!*\n\n` +
          `👤 ${nama} menjawab dengan benar!\n` +
          `💡 Jawaban: *${session.jawabanHuruf}. ${session.jawaban}*\n` +
          `${r.emoji} +${r.amount} ${r.label}\n\n` +
          `📖 _${session.deskripsi}_`
        );
      } else {
        await react('❌');
      }
      return true;
    }
  }
  // ── MATH: deteksi A/B/C/D ────────────────────────────────────────────────
  if (activeGame === 'math' && teksUser && !isCmd) {
    const teksUp  = teksUser.toUpperCase();
    const session = mathStore.get(jid);
    if (session && ['A', 'B', 'C', 'D'].includes(teksUp)) {
      console.log(`[MATH] jawaban=${teksUp} benar=${session.jawabanHuruf}`);
      if (teksUp === session.jawabanHuruf) {
        clearTimeout(session.timer);
        mathStore.delete(jid);
        const baseMin = FISIKA_SCORE[session.level] || 300;
        const baseMax = baseMin + Math.floor(baseMin * 0.3);
        const r       = await giveReward(botData.id, sender, baseMin, baseMax);
        const nama    = ctx.pushName || sender.split('@')[0];
        await reply(
          `✅ *Benar!*\n\n` +
          `👤 ${nama} menjawab dengan benar!\n` +
          `💡 Jawaban: *${session.jawabanHuruf}. ${session.jawaban}*\n` +
          `${r.emoji} +${r.amount} ${r.label}\n\n` +
          `📖 _${session.deskripsi}_`
        );
      } else {
        await react('❌');
      }
      return true;
    }
  }

  // ── SIAPAKAHAKU: deteksi jawaban teks bebas ───────────────────────────────
  if (activeGame === 'siapakahaku' && teksUser && !isCmd) {
    const session   = siapakahakuStore.get(jid);
    const teksLower = teksUser.toLowerCase();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[SIAPAKAHAKU] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      siapakahakuStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 400);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menjawab dengan benar!\n` +
        `💡 Jawaban: *${session.jawaban}*\n` +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── SINGKATAN: deteksi jawaban kepanjangan ────────────────────────────────
  if (activeGame === 'singkatan' && teksUser && !isCmd) {
    const session   = singkatanStore.get(jid);
    const teksLower = teksUser.toLowerCase();
    const jawaban   = session.kepanjangan.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[SINGKATAN] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      singkatanStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 350);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menjawab dengan benar!\n` +
        `💡 *${session.singkatan}* = *${session.kepanjangan}*\n` +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        `📖 _${session.deskripsi}_`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── SUSUNKATA: deteksi jawaban teks bebas ─────────────────────────────────
  if (activeGame === 'susunkata' && teksUser && !isCmd) {
    const session   = susunKataStore.get(jid);
    const teksUpper = teksUser.toUpperCase().trim();
    const jawaban   = session.jawaban.toUpperCase().trim();
    const sim       = similarity(teksUpper, jawaban);
    console.log(`[SUSUNKATA] teks="${teksUpper}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksUpper === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      susunKataStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 300);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menjawab dengan benar!\n` +
        `🔤 *${session.soal}* → *${session.jawaban}*\n` +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKANIME: deteksi jawaban teks bebas ────────────────────────────────
  if (activeGame === 'tebakanime' && teksUser && !isCmd) {
    const session   = tebakAnimeStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const jawabanBersih = jawaban.replace(/\s*\(.*?\)\s*/g, '').trim();
    const sim1 = similarity(teksLower, jawaban);
    const sim2 = similarity(teksLower, jawabanBersih);
    const sim  = Math.max(sim1, sim2);
    console.log(`[TEBAKANIME] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || teksLower === jawabanBersih || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakAnimeStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 500);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menebak dengan benar!\n` +
        `🎌 Anime: *${session.jawaban}*\n` +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        `⭐ Score: *${session.score}* | 🎬 ${session.tipe} | 📅 ${session.tahunRilis}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKARTIS: deteksi jawaban teks bebas ───────────────────────────────
  if (activeGame === 'tebakartis' && teksUser && !isCmd) {
    const session   = tebakArtisStore.get(jid);
    const teksLower = namaPolos(teksUser);
    const jawaban   = namaPolos(session.nama);
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKARTIS] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakArtisStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 500);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menebak dengan benar!\n` +
        `🎤 Artisnya: *${session.nama}*\n` +
        `${r.emoji} +${r.amount} ${r.label}` +
        (session.lagu?.length ? `\n\n💽 _${session.lagu.slice(0, 2).join(' • ')}_` : '')
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKFILM: deteksi jawaban teks bebas ────────────────────────────────
  if (activeGame === 'tebakfilm' && teksUser && !isCmd) {
    const session   = tebakFilmStore.get(jid);
    const teksLower = judulPolos(teksUser);
    const jawaban   = judulPolos(session.judul);
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKFILM] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakFilmStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 500);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menebak dengan benar!\n` +
        `🎬 Filmnya: *${session.judul}*\n` +
        `${r.emoji} +${r.amount} ${r.label}` +
        (session.tahun || session.genre || session.sutradara
          ? `\n\n📅 ${[session.tahun, session.genre, session.sutradara].filter(Boolean).join(' | ')}`
          : '')
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKBENDERA: deteksi jawaban teks bebas ──────────────────────────────
  if (activeGame === 'tebakbendera' && teksUser && !isCmd) {
    const session   = tebakBenderaStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.nama.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKBENDERA] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakBenderaStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 350);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menebak dengan benar!\n` +
        `${session.bendera} Negara: *${session.nama}*\n` +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── TEBAKCHARA: deteksi jawaban teks bebas ────────────────────────────────
  if (activeGame === 'tebakchara' && teksUser && !isCmd) {
    const session   = tebakCharaStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    // jawaban format "Lastname, Firstname" — coba juga "Firstname Lastname"
    const jawabanAsli  = session.name.toLowerCase().trim();
    const jawabanBalik = jawabanAsli.includes(',')
      ? jawabanAsli.split(',').map(s => s.trim()).reverse().join(' ')
      : jawabanAsli;
    const sim1 = similarity(teksLower, jawabanAsli);
    const sim2 = similarity(teksLower, jawabanBalik);
    const sim  = Math.max(sim1, sim2);
    console.log(`[TEBAKCHARA] teks="${teksLower}" jawaban="${jawabanAsli}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawabanAsli || teksLower === jawabanBalik || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakCharaStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 450);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menebak dengan benar!\n` +
        `🎭 Karakter: *${session.name}*\n` +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        `🎌 Anime: ${session.anime[0] || '-'}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── TEBAKGAMBAR: deteksi jawaban teks bebas (fuzzy, sama kaya sodara-sodaranya) ──
  if (activeGame === 'tebakgambar' && teksUser && !isCmd) {
    const session   = tebakGambarStore.get(jid);
    if (!session) return false;   // soal udah kedaluwarsa — biarin lewat biasa
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKGAMBAR] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakGambarStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 350);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        `✅ *Benar!*\n\n` +
        `👤 ${nama} menebak dengan benar!\n` +
        `🖼️ Jawaban: *${session.jawaban}* _(soal #${session.index})_\n` +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: `🤔 *Hampir tepat!* Coba lagi...`, quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }


  switch (command) {

    // ── asahotak — mulai game ──────────────────────────────────────────────────
    case 'asahotak': {
      if (activeGame === 'asahotak') {
        const s = asahotakStore.get(jid);
        await reply(`⚠️ Masih ada soal asah otak aktif!\n\n_"${s.soal}"_\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🧠');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/asahotak`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        if (!soal || !jawaban) throw new Error('Format data soal tidak valid dari API');

        const caption =
          `🧠 *ASAH OTAK*\n\n` +
          `❓ ${soal}\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        const sentMsg = await reply(caption);
        const msgId   = sentMsg?.key?.id || sentMsg?.id || `asahotak_${Date.now()}`;

        const timer = setTimeout(async () => {
          if (asahotakStore.has(jid)) {
            asahotakStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\nJawabannya adalah: *${jawaban}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        asahotakStore.set(jid, { soal, jawaban, msgId, timer, hintUsed: false, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── clue — bantuan universal untuk semua game aktif ─────────────────────
    case 'clue': {
      if (!activeGame) {
        await reply(`❗ Tidak ada game aktif saat ini.`);
        return true;
      }

      // asahotak — sembunyikan konsonan (sama seperti .clue)
      if (activeGame === 'asahotak') {
        const s = asahotakStore.get(jid);
        s.hintUsed = true;
        const clue = s.jawaban.replace(/[bcdfghjklmnpqrstvwxyz]/gi, '_');
        await reply(`💡 *Clue Asah Otak:*\n\n\`${clue}\``);
        return true;
      }

      // caklontong — sembunyikan vokal dari jawaban
      if (activeGame === 'caklontong') {
        const s    = clStore.get(jid);
        const clue = s.answer.replace(/[aiueo]/gi, '_');
        await reply(`💡 *Clue Cak Lontong:*\n\n\`${clue}\``);
        return true;
      }

      // family100 — huruf pertama setiap jawaban yang belum ditemukan
      if (activeGame === 'family100') {
        const s    = f100Store.get(jid);
        const clue = s.sisa.map((j, i) => `• ${j[0].toUpperCase()}${'_'.repeat(j.length - 1)}`).join('\n');
        await reply(`💡 *Clue Family 100:*\n\nHuruf pertama jawaban yang tersisa:\n${clue}`);
        return true;
      }

      // fisika/kuisislami/math — eliminasi 1 pilihan salah (50/50)
      if (activeGame === 'fisika' || activeGame === 'kuisislami' || activeGame === 'math') {
        const store   = activeGame === 'fisika' ? fisikaStore : activeGame === 'kuisislami' ? islamiStore : mathStore;
        const s       = store.get(jid);
        const huruf   = ['A', 'B', 'C', 'D'];
        // Kumpulkan pilihan salah
        const salah   = huruf.filter(h => h !== s.jawabanHuruf);
        // Eliminasi satu secara random
        const elim    = salah[Math.floor(Math.random() * salah.length)];
        const sisa    = huruf.filter(h => h !== elim);
        const teks    = sisa.map((h, i) => `${h}. ${s.pilihan[huruf.indexOf(h)]}`).join('\n');
        await reply(`💡 *Clue (eliminasi pilihan ${elim}):*\n\n${teks}`);
        return true;
      }

      // siapakahaku — reveal huruf pertama dan terakhir
      if (activeGame === 'siapakahaku') {
        const s    = siapakahakuStore.get(jid);
        const kata = s.jawaban.split(' ').map(w =>
          w.length <= 2 ? w : `${w[0]}${'_'.repeat(w.length - 2)}${w[w.length - 1]}`
        ).join(' ');
        await reply(`💡 *Clue Siapa Aku:*\n\n\`${kata}\``);
        return true;
      }

      // singkatan — reveal huruf pertama setiap kata kepanjangan
      if (activeGame === 'singkatan') {
        const s    = singkatanStore.get(jid);
        const clue = s.kepanjangan.split(' ').map(w => `${w[0]}${'_'.repeat(w.length - 1)}`).join(' ');
        await reply(`💡 *Clue Singkatan:*\n\n\`${clue}\``);
        return true;
      }

      // susunkata — reveal posisi 2 huruf yang benar
      if (activeGame === 'susunkata') {
        const s      = susunKataStore.get(jid);
        const jaw    = s.jawaban.toUpperCase();
        // Pilih 2 posisi random untuk di-reveal
        const posisi = [];
        while (posisi.length < Math.min(2, jaw.length)) {
          const p = Math.floor(Math.random() * jaw.length);
          if (!posisi.includes(p)) posisi.push(p);
        }
        const clue = jaw.split('').map((h, i) => posisi.includes(i) ? h : '_').join('');
        await reply(`💡 *Clue Susun Kata:*\n\n\`${clue}\`\n_(huruf di posisi yang benar di-reveal)_`);
        return true;
      }

      // tebakanime — reveal studio + tahun rilis
      if (activeGame === 'tebakanime') {
        const s = tebakAnimeStore.get(jid);
        await reply(`💡 *Clue Tebak Anime:*\n\n🏢 Studio: *${s.studio}*\n📅 Tahun: *${s.tahunRilis}*\n🎬 Tipe: *${s.tipe}*`);
        return true;
      }

      // tebakartis — reveal huruf awal nama + 1 lagu
      if (activeGame === 'tebakartis') {
        const s = tebakArtisStore.get(jid);
        const pola = String(s.nama).split(' ').map(w => `${w[0]}${'_'.repeat(Math.max(w.length - 1, 0))}`).join(' ');
        await reply(
          `💡 *Clue Tebak Artis:*\n\n` +
          `🔤 \`${s.petunjuk || pola}\` (${String(s.nama).replace(/[\s]/g, '').length} huruf)\n` +
          (s.tahun ? `📅 Debut: *${s.tahun}*\n` : '') +
          (s.lagu?.length ? `💽 Lagu: _${s.lagu[0]}_` : '')
        );
        return true;
      }

      // tebakfilm — reveal huruf awal judul + tahun
      if (activeGame === 'tebakfilm') {
        const s = tebakFilmStore.get(jid);
        const pola = String(s.judul).split(' ').map(w =>
          /^[a-z0-9]/i.test(w) ? `${w[0]}${'_'.repeat(Math.max(w.length - 1, 0))}` : w
        ).join(' ');
        await reply(
          `💡 *Clue Tebak Film:*\n\n` +
          `🔤 \`${pola}\`\n` +
          (s.tahun ? `📅 Tahun: *${s.tahun}*` : '') +
          (s.genre ? ` | 🎭 ${s.genre}` : '') +
          (s.sutradara ? `\n🎥 Sutradara: ${s.sutradara}` : '') +
          (!s.tahun && !s.genre && !s.sutradara ? `💬 Kirim judul filmnya kalau sudah tahu.` : '')
        );
        return true;
      }

      // tebakbendera — reveal huruf pertama nama negara
      if (activeGame === 'tebakbendera') {
        const s    = tebakBenderaStore.get(jid);
        const clue = s.nama.split(' ').map(w => `${w[0]}${'_'.repeat(w.length - 1)}`).join(' ');
        await reply(`💡 *Clue Tebak Bendera:*\n\n${s.bendera} \`${clue}\``);
        return true;
      }

      // tebakchara — reveal jumlah karakter dalam nama
      if (activeGame === 'tebakchara') {
        const s    = tebakCharaStore.get(jid);
        const clue = s.name.split(',').map(w => w.trim()).map(w =>
          `${w[0]}${'_'.repeat(w.length - 1)}`
        ).join(', ');
        await reply(`💡 *Clue Tebak Karakter:*\n\n\`${clue}\`\n🎌 Anime: *${s.anime[0] || '-'}*`);
        return true;
      }

      // tebakgambar — reveal jumlah kata (spasi dipertahankan biar kebaca)
      if (activeGame === 'tebakgambar') {
        const s = tebakGambarStore.get(jid);
        if (!s) { await reply(`❗ Soal tebak gambar udah nggak aktif.`); return true; }
        const pet = s.jawaban.split(' ').map(w => `${w[0]}${'_'.repeat(w.length - 1)}`).join(' ');
        await reply(`💡 *Clue Tebak Gambar:*\n\n\`${pet}\`\n_${s.jawaban.replace(/[^\s]/g, '_')}_ (${s.jawaban.length} huruf)`);
        return true;
      }

      await reply(`❗ Tidak ada clue tersedia untuk game *${activeGame}*.`);
      return true;
    }

    // ── caklontong — mulai game ───────────────────────────────────────────────
    case 'caklontong': {
      if (activeGame === 'caklontong') {
        const s = clStore.get(jid);
        await reply(`⚠️ Masih ada soal cak lontong aktif!\n\n_"${s.question}"_\n\nKetik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('😂');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/caklontong`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const question = hasilApi(data).question;
        const answer   = hasilApi(data).answer;
        const detail   = hasilApi(data).detail || '';
        if (!question || !answer) throw new Error('Format data soal tidak valid dari API');

        const caption =
          `😂 *CAK LONTONG*\n\n` +
          `❓ ${question}\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 🏳️ Reveal: ketik *${p}nyerah*\n` +
          `└─────────────────\n\n` +
          `_Tebak dulu, siapapun yang ikut tebak dapat reward!_`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (clStore.has(jid)) {
            const s = clStore.get(jid);
            clStore.delete(jid);
            await rewardParticipants(botData.id, s.participants);
            const jumlah = s.participants.size;
            try {
              await client.message.send(jid,
                `⏰ *Waktu habis!*\n\n` +
                `❓ Soal: _${s.question}_\n` +
                `💡 Jawaban: *${s.answer}*\n\n` +
                `📖 _${s.detail}_\n\n` +
                (jumlah > 0
                  ? `🎉 *${jumlah} orang* ikut tebak dan dapat reward partisipasi!`
                  : `😅 Tidak ada yang tebak...`)
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        clStore.set(jid, { question, answer, detail, timer, participants: new Set(), starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── family100 — mulai game ────────────────────────────────────────────────
    case 'family100': {
      if (activeGame === 'family100') {
        const s     = f100Store.get(jid);
        const board = buildBoard(s.jawaban, s.found);
        await reply(`⚠️ Masih ada game Family 100 aktif!\n\n❓ _${s.soal}_\n\n${board}\n\nKetik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('👨‍👩‍👧‍👦');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/family100`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        if (!soal || !Array.isArray(jawaban) || jawaban.length === 0)
          throw new Error('Format data soal tidak valid dari API');

        const jawabanUniq = [...new Set(jawaban)];
        const boardAwal   = jawabanUniq.map((_, i) => `${i + 1}. ____`).join('\n');

        const caption =
          `👨‍👩‍👧‍👦 *FAMILY 100*\n\n` +
          `❓ ${soal}\n\n` +
          `${boardAwal}\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_F100_MS / 1000} detik*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────\n\n` +
          `_Ketik jawaban untuk mengisi papan!_`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (f100Store.has(jid)) {
            const s     = f100Store.get(jid);
            const board = buildBoard(s.jawaban, s.found);
            f100Store.delete(jid);
            try {
              await client.message.send(jid,
                `⏰ *Waktu habis!*\n\n` +
                `❓ Soal: _${s.soal}_\n\n` +
                `${board}\n\n` +
                (s.sisa.length > 0
                  ? `💡 Jawaban yang belum ditemukan:\n${s.sisa.map(j => `• ${j}`).join('\n')}`
                  : `🎉 Semua jawaban sudah ditemukan!`)
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_F100_MS);

        f100Store.set(jid, {
          soal,
          jawaban:  jawabanUniq,
          sisa:     [...jawabanUniq],
          found:    new Map(),
          timer,
          starter:  sender,
        });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── fisika — mulai game pilgan ────────────────────────────────────────────
    case 'fisika': {
      if (activeGame === 'fisika') {
        const s = fisikaStore.get(jid);
        await reply(`⚠️ Masih ada soal fisika aktif!\n\n_"${s.soal}"_\n\nJawab dulu (A/B/C/D) atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('⚛️');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/fisika`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal      = hasilApi(data).soal;
        const pilihan   = hasilApi(data).pilihan;
        const jawaban   = hasilApi(data).jawaban;
        const deskripsi = hasilApi(data).deskripsi || '';
        const level     = hasilApi(data).level || 'medium';
        if (!soal || !Array.isArray(pilihan) || !jawaban) throw new Error('Format data soal tidak valid dari API');

        const { jawabanHuruf, pilihanTeks } = parsePilgan(pilihan, jawaban);
        const levelEmoji = level === 'hard' ? '🔴' : level === 'medium' ? '🟡' : '🟢';

        const caption =
          `⚛️ *FISIKA*\n\n` +
          `${levelEmoji} Level: *${level.toUpperCase()}*\n\n` +
          `❓ ${soal}\n\n` +
          `${pilihanTeks}\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_FISIKA / 1000} detik*\n` +
          `│ 💬 Jawab: ketik *A / B / C / D*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (fisikaStore.has(jid)) {
            fisikaStore.delete(jid);
            try {
              await client.message.send(jid,
                `⏰ *Waktu habis!*\n\n` +
                `💡 Jawaban: *${jawabanHuruf}. ${jawaban}*\n\n` +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_FISIKA);

        fisikaStore.set(jid, { soal, pilihan, jawaban, jawabanHuruf, deskripsi, level, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── math — mulai game pilgan ──────────────────────────────────────────────
    case 'math': {
      if (activeGame === 'math') {
        const s = mathStore.get(jid);
        await reply(`⚠️ Masih ada soal math aktif!\n\n_"${s.soal}"_\n\nJawab dulu (A/B/C/D) atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🔢');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/math`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal      = hasilApi(data).soal;
        const pilihan   = hasilApi(data).jawabanGanda;
        const jawaban   = hasilApi(data).jawaban;
        const deskripsi = hasilApi(data).deskripsi || '';
        const level     = hasilApi(data).level || 'medium';
        if (!soal || !Array.isArray(pilihan) || !jawaban) throw new Error('Format data soal tidak valid dari API');

        const { jawabanHuruf, pilihanTeks } = parsePilgan(pilihan, jawaban);
        const levelEmoji = level === 'hard' ? '🔴' : level === 'medium' ? '🟡' : '🟢';

        const caption =
          `🔢 *MATEMATIKA*\n\n` +
          `${levelEmoji} Level: *${level.toUpperCase()}*\n\n` +
          `❓ ${soal}\n\n` +
          `${pilihanTeks}\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_FISIKA / 1000} detik*\n` +
          `│ 💬 Jawab: ketik *A / B / C / D*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (mathStore.has(jid)) {
            mathStore.delete(jid);
            try {
              await client.message.send(jid,
                `⏰ *Waktu habis!*\n\n` +
                `💡 Jawaban: *${jawabanHuruf}. ${jawaban}*\n\n` +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_FISIKA);

        mathStore.set(jid, { soal, pilihan, jawaban, jawabanHuruf, deskripsi, level, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── kuisislami — mulai game pilgan ────────────────────────────────────────
    case 'kuisislami': {      if (activeGame === 'kuisislami') {
        const s = islamiStore.get(jid);
        await reply(`⚠️ Masih ada soal kuis islami aktif!\n\n_"${s.soal}"_\n\nJawab dulu (A/B/C/D) atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🕌');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/kuisislami`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal      = hasilApi(data).soal;
        const pilihan   = hasilApi(data).pilihan;
        const jawaban   = hasilApi(data).jawaban;
        const deskripsi = hasilApi(data).deskripsi || '';
        if (!soal || !Array.isArray(pilihan) || !jawaban) throw new Error('Format data soal tidak valid dari API');

        const { jawabanHuruf, pilihanTeks } = parsePilgan(pilihan, jawaban);

        const caption =
          `🕌 *KUIS ISLAMI*\n\n` +
          `❓ ${soal}\n\n` +
          `${pilihanTeks}\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_FISIKA / 1000} detik*\n` +
          `│ 💬 Jawab: ketik *A / B / C / D*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (islamiStore.has(jid)) {
            islamiStore.delete(jid);
            try {
              await client.message.send(jid,
                `⏰ *Waktu habis!*\n\n` +
                `💡 Jawaban: *${jawabanHuruf}. ${jawaban}*\n\n` +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_FISIKA);

        islamiStore.set(jid, { soal, pilihan, jawaban, jawabanHuruf, deskripsi, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── siapakahaku — mulai game ──────────────────────────────────────────────
    case 'siapakahaku': {
      if (activeGame === 'siapakahaku') {
        const s = siapakahakuStore.get(jid);
        await reply(`⚠️ Masih ada soal siapa aku aktif!\n\n_"${s.soal}"_\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🕵️');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/siapakahaku`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        if (!soal || !jawaban) throw new Error('Format data soal tidak valid dari API');

        const caption =
          `🕵️ *SIAPA KAMU?*\n\n` +
          `❓ ${soal}\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (siapakahakuStore.has(jid)) {
            siapakahakuStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\nJawabannya: *${jawaban}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        siapakahakuStore.set(jid, { soal, jawaban, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── singkatan — mulai game ────────────────────────────────────────────────
    case 'singkatan': {
      if (activeGame === 'singkatan') {
        const s = singkatanStore.get(jid);
        await reply(`⚠️ Masih ada soal singkatan aktif!\n\n_"${s.singkatan}"_\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🔤');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/singkatan`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const singkatan    = hasilApi(data).singkatan;
        const kepanjangan  = hasilApi(data).kepanjangan;
        const deskripsi    = hasilApi(data).deskripsi || '';
        if (!singkatan || !kepanjangan) throw new Error('Format data soal tidak valid dari API');

        const caption =
          `🔤 *TEBAK SINGKATAN*\n\n` +
          `❓ Apa kepanjangan dari *${singkatan}*?\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (singkatanStore.has(jid)) {
            singkatanStore.delete(jid);
            try {
              await client.message.send(jid,
                `⏰ *Waktu habis!*\n\n` +
                `💡 *${singkatan}* = *${kepanjangan}*\n\n` +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        singkatanStore.set(jid, { singkatan, kepanjangan, deskripsi, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── susunkata — mulai game ────────────────────────────────────────────────
    case 'susunkata': {
      if (activeGame === 'susunkata') {
        const s = susunKataStore.get(jid);
        await reply(`⚠️ Masih ada soal susun kata aktif!\n\n_"${s.soal}"_\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🔀');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/susunkata`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        const tipe    = hasilApi(data).tipe || '';
        if (!soal || !jawaban) throw new Error('Format data soal tidak valid dari API');

        const caption =
          `🔀 *SUSUN KATA*\n\n` +
          `🏷️ Tipe: *${tipe}*\n\n` +
          `🔤 Susun huruf-huruf ini menjadi sebuah kata:\n` +
          `*${soal}*\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (susunKataStore.has(jid)) {
            susunKataStore.delete(jid);
            try {
              await client.message.send(jid,
                `⏰ *Waktu habis!*\n\n` +
                `💡 *${soal}* → *${jawaban}*`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        susunKataStore.set(jid, { soal, jawaban, tipe, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── tebakchara — mulai game ───────────────────────────────────────────────
    case 'tebakchara': {
      if (activeGame === 'tebakchara') {
        await reply(`⚠️ Masih ada soal tebak karakter aktif!\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🎭');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebakchara`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const name  = hasilApi(data).name;
        const image = hasilApi(data).image;
        const anime = hasilApi(data).anime || [];
        const desc  = hasilApi(data).desc || '';
        if (!name || !image) throw new Error('Format data soal tidak valid dari API');

        // Download + konversi ke JPEG
        const sharp     = require('sharp');
        const imgResp   = await axios.get(image, { responseType: 'arraybuffer', timeout: 15000 });
        const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();

        const caption =
          `🎭 *TEBAK KARAKTER ANIME*\n\n` +
          (anime.length
            ? `🎌 Muncul di: ${anime.slice(0, 2).join(', ')}${anime.length > 2 ? `, +${anime.length - 2} lagi` : ''}\n\n`
            : (desc ? `🎌 ${desc}\n\n` : '')) +
          `_Siapa karakter ini?_\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💬 Ketik nama karakternya!\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await client.message.send(jid, {
          type:     'image',
          media:    imgBuffer,
          mimetype: 'image/jpeg',
          caption,
        });

        const timer = setTimeout(async () => {
          if (tebakCharaStore.has(jid)) {
            tebakCharaStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\n🎭 Karakternya: *${name}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakCharaStore.set(jid, { name, image, anime, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── tebakbendera — mulai game ─────────────────────────────────────────────
    case 'tebakbendera': {
      if (activeGame === 'tebakbendera') {
        const s = tebakBenderaStore.get(jid);
        await reply(`⚠️ Masih ada soal tebak bendera aktif!\n\n${s.bendera}\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🌍');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebakbendera`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const bendera = hasilApi(data).bendera;
        const nama    = hasilApi(data).nama;
        if (!bendera || !nama) throw new Error('Format data soal tidak valid dari API');

        const caption =
          `🌍 *TEBAK BENDERA*\n\n` +
          `${bendera}\n\n` +
          `_Negara manakah bendera di atas?_\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (tebakBenderaStore.has(jid)) {
            tebakBenderaStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\n${bendera} Negaranya: *${nama}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakBenderaStore.set(jid, { bendera, nama, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── tebakanime — mulai game ───────────────────────────────────────────────
    case 'tebakanime': {
      if (activeGame === 'tebakanime') {
        const s = tebakAnimeStore.get(jid);
        await reply(`⚠️ Masih ada soal tebak anime aktif!\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🎌');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebakanime`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const gambar     = hasilApi(data).gambar;
        const deskripsi  = hasilApi(data).deskripsi || '';
        const tahunRilis = hasilApi(data).tahun_rilis || '?';
        const tipe       = hasilApi(data).tipe || '?';
        const genre      = hasilApi(data).genre || [];
        const studio     = hasilApi(data).studio || '?';
        const score      = hasilApi(data).score || '?';
        const jawaban    = hasilApi(data).jawaban;
        if (!gambar || !jawaban) throw new Error('Format data soal tidak valid dari API');

        // Download gambar dan konversi ke JPEG supaya tampil di semua platform
        const imgResp   = await axios.get(gambar, { responseType: 'arraybuffer', timeout: 15000 });
        const sharp     = require('sharp');
        const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();

        const caption =
          `🎌 *TEBAK ANIME*\n\n` +
          `🎬 Tipe: *${tipe}* | 📅 ${tahunRilis}\n` +
          `🏷️ Genre: ${genre.join(', ')}\n` +
          `🏢 Studio: *${studio}*\n` +
          `⭐ Score: *${score}*\n\n` +
          `_${deskripsi.length > 200 ? deskripsi.slice(0, 200) + '...' : deskripsi}_\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💬 Ketik nama anime!\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await client.message.send(jid, {
          type:     'image',
          media:    imgBuffer,
          mimetype: 'image/jpeg',
          caption,
        });

        const timer = setTimeout(async () => {
          if (tebakAnimeStore.has(jid)) {
            tebakAnimeStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\n🎌 Anime: *${jawaban}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakAnimeStore.set(jid, { gambar, jawaban, deskripsi, tahunRilis, tipe, genre, studio, score, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── tebakartis — mulai game (API /api/game/tebakartis, cadangan bank lokal) ─
    case 'tebakartis':
    case 'tebak-artis': {
      if (activeGame === 'tebakartis') {
        const s = tebakArtisStore.get(jid);
        await reply(`⚠️ Masih ada soal tebak artis aktif!\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      let soal = null;
      try {
        const axios = require('axios');
        await react('🎤');

        // 1) coba API dulu (kalau sedang hidup)
        try {
          let data = null;
          for (let i = 0; i < 3; i++) {
            try {
              ({ data } = await axios.get(`${process.env.BASE_API}api/game/tebakartis`, {
                headers: { 'X-API-Key': process.env.KEY_API },
                timeout: 12000,
              }));
              if (data && (data.success === true && (data.result || data.results))) break;
            } catch { data = null; }
            if (i < 2) await new Promise(r => setTimeout(r, 600));
          }
          const d = hasilApi(data);
          const nama = d.jawaban || d.artis || d.nama || d.name || '';
          if (nama) {
            let asal = d.asal || d.negara || d.country || '';
            if (/world|global|international|dunia/i.test(String(asal))) asal = '';
            soal = {
              nama: String(nama),
              gambar: d.gambar || d.image || d.foto || d.photo || d.thumbnail || '',
              genre: d.genre || (d.kategori && !/world|dunia/i.test(d.kategori) ? d.kategori : ''),
              asal,
              tahun: d.tahun || d.tahun_debut || d.debut || '',
              lagu: Array.isArray(d.lagu) ? d.lagu : (Array.isArray(d.songs) ? d.songs : []),
              petunjuk: d.petunjuk || '',
              inisial: d.inisial || '',
            };
            // lengkapi info yang tidak dikirim API dari bank lokal
            const kunci = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, '');
            const bank = BANK_ARTIS.find(x => kunci(x.nama) === kunci(soal.nama));
            if (bank) {
              soal.genre = soal.genre || bank.genre;
              soal.asal  = soal.asal  || bank.asal;
              soal.tahun = soal.tahun || bank.tahun;
              if (!soal.lagu.length) soal.lagu = bank.lagu;
            }
            const kat = String(d.kategori || d.negara || '');
            soal.kategori = /world|dunia|global/i.test(kat) ? '' : kat;
          }
        } catch { /* API mati → pakai bank lokal */ }

        // 2) cadangan: bank lokal
        if (!soal) {
          const acak = BANK_ARTIS[Math.floor(Math.random() * BANK_ARTIS.length)];
          soal = { ...acak, gambar: '' };
        }

        const caption = kartuArtis(soal, p);

        if (soal.gambar) {
          try {
            const axios2 = require('axios');
            const imgResp   = await axios2.get(soal.gambar, { responseType: 'arraybuffer', timeout: 15000 });
            const sharp     = require('sharp');
            const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();
            await client.message.send(jid, { type: 'image', media: imgBuffer, mimetype: 'image/jpeg', caption });
          } catch {
            await reply(caption);
          }
        } else {
          await reply(caption);
        }

        const timer = setTimeout(async () => {
          if (tebakArtisStore.has(jid)) {
            tebakArtisStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\n🎤 Artisnya: *${soal.nama}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakArtisStore.set(jid, { ...soal, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal mulai tebak artis: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── tebakfilm — mulai game (API /api/game/tebakfilm, cadangan bank lokal) ──
    case 'tebakfilm':
    case 'tebak-film': {
      if (activeGame === 'tebakfilm') {
        const s = tebakFilmStore.get(jid);
        await reply(`⚠️ Masih ada soal tebak film aktif!\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      let soal = null;
      try {
        const axios = require('axios');
        await react('🎬');

        try {
          let data = null;
          for (let i = 0; i < 3; i++) {
            try {
              ({ data } = await axios.get(`${process.env.BASE_API}api/game/tebakfilm`, {
                headers: { 'X-API-Key': process.env.KEY_API },
                timeout: 12000,
              }));
              if (data && (data.success === true && (data.result || data.results))) break;
            } catch { data = null; }
            if (i < 2) await new Promise(r => setTimeout(r, 600));
          }
          const d = hasilApi(data);
          const judul = d.jawaban || d.judul || d.title || d.film || '';
          if (judul) {
            soal = {
              judul: String(judul),
              video: d.video || d.clip || d.url_video || d.videoUrl || '',
              gambar: d.gambar || d.image || d.poster || d.cover || '',
              genre: d.genre || '',
              tahun: d.tahun || d.year || d.rilis || '',
              sutradara: d.sutradara || d.director || '',
              pemain: Array.isArray(d.pemain) ? d.pemain : (Array.isArray(d.cast) ? d.cast : []),
            };
          }
        } catch { /* API mati → bank lokal */ }

        if (!soal) {
          const acak = BANK_FILM[Math.floor(Math.random() * BANK_FILM.length)];
          soal = { ...acak, gambar: '' };
        }

        const caption = kartuFilm(soal, p);

        if (soal.video) {
          try {
            const axios2  = require('axios');
            const vidResp = await axios2.get(soal.video, {
              responseType: 'arraybuffer', timeout: 30000,
              maxContentLength: 80 * 1024 * 1024,
            });
            await client.message.send(jid, {
              type: 'video',
              media: Buffer.from(vidResp.data),
              mimetype: 'video/mp4',
              caption,
            });
          } catch {
            await reply(caption);
          }
        } else if (soal.gambar) {
          try {
            const axios2  = require('axios');
            const imgResp = await axios2.get(soal.gambar, { responseType: 'arraybuffer', timeout: 15000 });
            const sharp   = require('sharp');
            const poster  = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();
            await client.message.send(jid, { type: 'image', media: poster, mimetype: 'image/jpeg', caption });
          } catch {
            await reply(caption);
          }
        } else {
          await reply(caption);
        }

        const timer = setTimeout(async () => {
          if (tebakFilmStore.has(jid)) {
            tebakFilmStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\n🎬 Filmnya: *${soal.judul}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakFilmStore.set(jid, { ...soal, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal mulai tebak film: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── tebakgambar — mulai game (gambar dari endpoint /api/game/tebak-gambar) ──
    case 'tebakgambar':
    case 'tebak-gambar': {
      if (activeGame === 'tebakgambar') {
        const s = tebakGambarStore.get(jid);
        await reply(`⚠️ Masih ada soal tebak gambar aktif! _(soal #${s.index})_\n\nJawab dulu atau ketik *${p}nyerah* untuk skip.`);
        return true;
      } else if (activeGame) {
        await reply(
          `⚠️ Masih ada game *${activeGame}* aktif di sini!\n` +
          (sharedStore.dbBacked(jid)
            ? `Hentikan dulu: *${activeGame === 'Undercover' ? '.uc stop' : '.ww batal'}*`
            : `Ketik *${p}nyerah* untuk mengakhirinya dulu.`)
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🖼️');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebak-gambar`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const index   = hasilApi(data).index;
        const gambar  = hasilApi(data).image;
        const jawaban = hasilApi(data).answer;
        if (!gambar || !jawaban) throw new Error('Format data soal tidak valid dari API');

        // Download + konversi JPEG, sama kaya tebakanime biar tampil di semua platform
        const imgResp   = await axios.get(gambar, { responseType: 'arraybuffer', timeout: 15000 });
        const sharp     = require('sharp');
        const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();

        const caption =
          `🖼️ *TEBAK GAMBAR* _(soal #${index})_\n\n` +
          `_Tebak maksud gambar di atas — jawabannya bisa 1 kata atau 1 kalimat._\n\n` +
          `┌─────────────────\n` +
          `│ ⏱️ Timeout: *${TIMEOUT_MS / 1000} detik*\n` +
          `│ 💬 Ketik jawabannya langsung\n` +
          `│ 💡 Clue: ketik *${p}clue*\n` +
          `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
          `└─────────────────`;

        await client.message.send(jid, {
          type:     'image',
          media:    imgBuffer,
          mimetype: 'image/jpeg',
          caption,
        });

        const timer = setTimeout(async () => {
          if (tebakGambarStore.has(jid)) {
            tebakGambarStore.delete(jid);
            try {
              await client.message.send(jid, `⏰ *Waktu habis!*\n\n🖼️ Jawabannya: *${jawaban}*`);
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakGambarStore.set(jid, { index, gambar, jawaban, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(`❌ Gagal ambil soal: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── nyerah — universal stop untuk semua game ─────────────────────────────
    case 'nyerah':
    case 'stopasotak': {
      if (!activeGame) {
        await reply(`❗ Tidak ada game aktif saat ini.`);
        return true;
      }

      // Kunci game ber-DB (Undercover/Werewolf) bukan sesi kuis: jangan
      // diselesaikan dari .nyerah, biar kuncinya tidak ikut terlepas.
      if (sharedStore.dbBacked(jid)) {
        await reply(
          `⚠️ Yang aktif sekarang *${activeGame}*, bukan game kuis.\n` +
          'Hentikan dari command-nya sendiri (mis. *.uc stop* atau *.ww batal*).'
        );
        return true;
      }

      const session   = sharedStore.get(jid);
      const isStarter = session?.starter === sender;
      if (!isStarter && !ctx.isOwner && !ctx.isAdmin) {
        await reply(`⛔ Hanya yang memulai game, owner, atau admin yang bisa menghentikan game.`);
        return true;
      }

      if (activeGame === 'asahotak') {
        const s = asahotakStore.get(jid);
        clearTimeout(s.timer);
        asahotakStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `❓ Soal: _${s.soal}_\n` +
          `💡 Jawaban: *${s.jawaban}*`
        );
        return true;
      }

      if (activeGame === 'caklontong') {
        const s = clStore.get(jid);
        clearTimeout(s.timer);
        clStore.delete(jid);
        await rewardParticipants(botData.id, s.participants);
        const jumlah = s.participants.size;
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `❓ Soal: _${s.question}_\n` +
          `💡 Jawaban: *${s.answer}*\n\n` +
          `📖 _${s.detail}_\n\n` +
          (jumlah > 0
            ? `🎉 *${jumlah} orang* ikut tebak dan dapat reward partisipasi!`
            : `😅 Tidak ada yang tebak...`)
        );
        return true;
      }

      if (activeGame === 'family100') {
        const s     = f100Store.get(jid);
        const board = buildBoard(s.jawaban, s.found);
        clearTimeout(s.timer);
        f100Store.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `❓ Soal: _${s.soal}_\n\n` +
          `${board}\n\n` +
          (s.sisa.length > 0
            ? `💡 Jawaban yang belum ditemukan:\n${s.sisa.map(j => `• ${j}`).join('\n')}`
            : `🎉 Semua jawaban sudah ditemukan!`)
        );
        return true;
      }

      if (activeGame === 'fisika') {
        const s = fisikaStore.get(jid);
        clearTimeout(s.timer);
        fisikaStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `💡 Jawaban: *${s.jawabanHuruf}. ${s.jawaban}*\n\n` +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'kuisislami') {
        const s = islamiStore.get(jid);
        clearTimeout(s.timer);
        islamiStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `💡 Jawaban: *${s.jawabanHuruf}. ${s.jawaban}*\n\n` +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'math') {
        const s = mathStore.get(jid);
        clearTimeout(s.timer);
        mathStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `💡 Jawaban: *${s.jawabanHuruf}. ${s.jawaban}*\n\n` +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'siapakahaku') {
        const s = siapakahakuStore.get(jid);
        clearTimeout(s.timer);
        siapakahakuStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `💡 Jawaban: *${s.jawaban}*`
        );
        return true;
      }

      if (activeGame === 'singkatan') {
        const s = singkatanStore.get(jid);
        clearTimeout(s.timer);
        singkatanStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `💡 *${s.singkatan}* = *${s.kepanjangan}*\n\n` +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'susunkata') {
        const s = susunKataStore.get(jid);
        clearTimeout(s.timer);
        susunKataStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `💡 *${s.soal}* → *${s.jawaban}*`
        );
        return true;
      }

      if (activeGame === 'tebakanime') {
        const s = tebakAnimeStore.get(jid);
        clearTimeout(s.timer);
        tebakAnimeStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `🎌 Anime: *${s.jawaban}*\n` +
          `⭐ Score: *${s.score}* | 🎬 ${s.tipe} | 📅 ${s.tahunRilis}`
        );
        return true;
      }

      if (activeGame === 'tebakartis') {
        const s = tebakArtisStore.get(jid);
        clearTimeout(s.timer);
        tebakArtisStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `🎤 Artisnya: *${s.nama}*\n` +
          (s.asal ? `🌏 ${s.asal}` : '') +
          (s.lagu?.length ? `\n💽 _${s.lagu.slice(0, 2).join(' • ')}_` : '')
        );
        return true;
      }

      if (activeGame === 'tebakfilm') {
        const s = tebakFilmStore.get(jid);
        clearTimeout(s.timer);
        tebakFilmStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `🎬 Filmnya: *${s.judul}*` +
          (s.tahun || s.genre ? `\n📅 ${[s.tahun, s.genre].filter(Boolean).join(' | ')}` : '') +
          (s.sutradara ? `\n🎥 ${s.sutradara}` : '') +
          (s.pemain?.length ? `\n⭐ ${s.pemain.join(' • ')}` : '')
        );
        return true;
      }

      if (activeGame === 'tebakbendera') {
        const s = tebakBenderaStore.get(jid);
        clearTimeout(s.timer);
        tebakBenderaStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `${s.bendera} Negaranya: *${s.nama}*`
        );
        return true;
      }

      if (activeGame === 'tebakchara') {
        const s = tebakCharaStore.get(jid);
        clearTimeout(s.timer);
        tebakCharaStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `🎭 Karakternya: *${s.name}*\n` +
          `🎌 Anime: ${s.anime[0] || '-'}`
        );
        return true;
      }

      if (activeGame === 'tebakgambar') {
        const s = tebakGambarStore.get(jid);
        clearTimeout(s.timer);
        tebakGambarStore.delete(jid);
        await reply(
          `🏳️ *Menyerah!*\n\n` +
          `🖼️ Jawabannya: *${s.jawaban}* _(soal #${s.index})_`
        );
        return true;
      }

      return true;
    }

    default:
      return false;
  }
};

// Command yang kena limit untuk user biasa
module.exports.limitedCmds = new Set(['asahotak', 'clue', 'caklontong', 'family100', 'fisika', 'kuisislami', 'math', 'siapakahaku', 'singkatan', 'susunkata', 'tebakanime', 'tebakbendera', 'tebakchara', 'tebakgambar', 'nyerah']);
