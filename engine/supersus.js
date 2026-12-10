'use strict';

/**
 * engine/supersus.js — game deduksi sosial "SuperSus" untuk grup.
 *
 * Alur: lobi → malam (aksi rahasia via DM) → rapat (diskusi + voting) → ulang.
 *
 * Crew punya daftar tugas (`.sus tugas <no>` lewat DM). Progres misi tampil di
 * grup dan naik tiap tugas selesai; misi penuh = crew menang. Impostor juga
 * dapat daftar tugas, tapi itu tugas palsu (tidak menambah progres crew).
 *
 * Crew menang kalau semua impostor mati atau misi 100%.
 * Impostor menang kalau jumlah mereka sudah >= jumlah crew yang hidup.
 *
 * State disimpan di memori per bot (Map per grup) — cukup untuk satu sesi
 * main, tidak perlu tabel DB baru.
 */

const { efekAktif } = require('./karakter');
const { lidToPn } = require('./jid');

const MIN_PEMAIN = 4;
const MAX_PEMAIN = 10;
const DURASI = { lobi: 5 * 60 * 1000, malam: 60 * 1000, rapat: 90 * 1000 };

// Opsi poll di-hash SHA-256 oleh WhatsApp; hash ini yang dikirim balik saat vote.
const hashOpsi = (nama) => require('crypto').createHash('sha256').update(String(nama), 'utf8').digest('hex');

const TUGAS_PER_PEMAIN = 3;

const DAFTAR_TUGAS = [
  'Perbaiki panel listrik',
  'Kalibrasi mesin pendingin',
  'Isi ulang tabung oksigen',
  'Bersihkan filter udara',
  'Pasang kabel darurat',
  'Cek tekanan pipa bahan bakar',
  'Ganti sekring ruang mesin',
  'Scan kartu akses gudang',
  'Laporkan kerusakan tangga',
  'Setting ulang antena komunikasi',
  'Bawa sampel ke laboratorium',
  'Tutup katup limbah',
];

const bare = (j) => String(j || '').split('@')[0].split(':')[0];
const digit = (j) => bare(j).replace(/\D/g, '');

function acak(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Registry mesin per bot: dipakai gerbang gconly di whatsappEngine untuk cek
// apakah ada game SuperSus yang jalan (aksi tugas/aksi peran wajib lewat DM).
const mesinPerBot = new Map();

function adaSuperSusJalan(botId, jidPemain) {
  const m = mesinPerBot.get(Number(botId));
  if (!m) return false;
  if (jidPemain) return !!m.gameDariPemain(jidPemain);
  for (const g of m.games.values()) if (g.fase !== 'selesai') return true;
  return false;
}

// Fasilitas yang bisa dirusak impostor tiap malam.
const FASILITAS = [
  'Panel listrik',
  'Mesin pendingin',
  'Sistem oksigen',
  'Pipa bahan bakar',
  'Antena komunikasi',
  'Katup limbah',
];

const AKSI_PERAN = {
  impostor: 'bunuh',
  sheriff: 'tembak',
  medic: 'lindungi',
  detektif: 'cek',
};

const NAMA_PERAN = {
  impostor: '😈 Impostor',
  sheriff: '🎯 Sheriff',
  medic: '💉 Medic',
  detektif: '🔍 Detektif',
  crew: '👷 Crew',
};

class SuperSus {
  constructor({ db, botId, log, client } = {}) {
    this.db = db;
    this.botId = Number(botId) || 0;
    this.log = log || (() => {});
    this._klien = client || null;
    this.games = new Map();      // groupJid -> game
    this.urut = 0;
    mesinPerBot.set(this.botId, this);
  }

  /* ── util kirim ──────────────────────────────────────────────────────── */
  klien() {
    if (this._klien) return this._klien;
    const { getClient } = require('./runtime');
    return getClient(this.botId) || getClient(String(this.botId)) || null;
  }

  async kirim(jid, isi, opsi) {
    const c = this.klien();
    if (!c) { this.log('klien belum siap', jid); return false; }
    try {
      const hasil = opsi ? await c.message.send(jid, isi, opsi) : await c.message.send(jid, isi);
      return hasil === undefined || hasil === null ? true : hasil;
    } catch (e) {
      this.log('kirim gagal', jid, e?.message || e);
      return false;
    }
  }

  /** Edit pesan yang sudah pernah dikirim (butuh id dari hasil kirim). */
  async kirimEdit(jid, id, isi) {
    const c = this.klien();
    if (!c || !id) return false;
    try {
      const hasil = await c.message.send(jid, isi, { editKey: { id } });
      return hasil === undefined || hasil === null ? true : hasil;
    } catch (e) {
      this.log('edit gagal', jid, e?.message || e);
      return false;
    }
  }

  async kandidatDm(p) {
    const kandidat = [];
    const tambah = (x) => {
      const s = x ? String(x) : '';
      if (s && !kandidat.includes(s)) kandidat.push(s);
    };
    tambah(p.pn);
    tambah(p.jid);

    // Sebagian akun menolak kiriman ke nomor (nomor tidak dibagikan);
    // alamat sah untuk mereka adalah LID. Cari padanannya di buku kontak.
    try {
      const toko = this.klien()?.stores?.contacts;
      for (const nomor of [p.pn, p.jid]) {
        if (!nomor) continue;
        const rec = await toko?.getByPhoneNumber?.(String(nomor));
        tambah(rec?.jid || rec?.lid);
      }
    } catch { /* tanpa padanan -> tetap coba kandidat yang ada */ }
    return kandidat;
  }

  async kirimDm(p, teks) {
    const kandidat = await this.kandidatDm(p);
    for (const k of kandidat) if (await this.kirim(k, teks)) return true;
    this.log('dm gagal', kandidat.join(', '));
    return false;
  }

  /** Kirim DM sekali, balikkan { jid, id } supaya pesannya bisa diedit. */
  async kirimDmAmbil(p, teks) {
    const kandidat = await this.kandidatDm(p);
    for (const k of kandidat) {
      const hasil = await this.kirim(k, teks);
      if (hasil === false) continue;
      return { jid: k, id: (hasil && hasil.id) || null };
    }
    this.log('dm gagal', kandidat.join(', '));
    return null;
  }

  tag(p) { return '@' + bare(p.pn || p.jid); }
  daftar(pemain) { return pemain.map((p) => p.nomor); }

  bar(persen, lebar = 10) {
    const p = Math.max(0, Math.min(100, Number(persen) || 0));
    const isi = Math.round((p / 100) * lebar);
    return '▓'.repeat(isi) + '░'.repeat(Math.max(0, lebar - isi));
  }

  /* ── pencarian state ─────────────────────────────────────────────────── */
  game(groupJid) {
    const g = this.games.get(String(groupJid));
    return g && g.fase !== 'selesai' ? g : null;
  }

  gameDariPemain(jidMentah) {
    const d = digit(jidMentah);
    if (!d) return null;
    for (const g of this.games.values()) {
      if (g.fase === 'selesai') continue;
      if (g.pemain.some((p) => digit(p.pn) === d || digit(p.jid) === d)) return g;
    }
    return null;
  }

  pemainDari(g, jidMentah) {
    const d = digit(jidMentah);
    return g.pemain.find((p) => digit(p.pn) === d || digit(p.jid) === d) || null;
  }

  cariNomor(g, nomor) {
    const n = Number(nomor);
    return g.pemain.find((p) => p.nomor === n) || null;
  }

  hidup(g) { return g.pemain.filter((p) => p.hidup); }
  impostorHidup(g) { return g.pemain.filter((p) => p.hidup && p.peran === 'impostor'); }

  daftarPemain(g, hidupSaja = false) {
    const list = hidupSaja ? this.hidup(g) : g.pemain;
    return list
      .map((p) => `${p.nomor}. ${p.nama}${p.hidup ? '' : ' 💀'}${p.keluar ? ' 🚪' : ''}`)
      .join('\n');
  }

  /* ── progres misi ────────────────────────────────────────────────────── */
  hitungProgres(g, abaikanTahan = false) {
    let selesai = 0;
    let total = 0;
    for (const p of g.pemain) {
      if (p.peran === 'impostor') continue;          // tugas impostor palsu
      const tugas = p.tugas || [];
      const done = tugas.filter((t) => t.selesai).length;
      selesai += done;
      // Tugas pemain yang sudah mati/keluar tidak bisa dikerjakan lagi,
      // jadi bagian yang belum selesai dikeluarkan dari total.
      total += done + (p.hidup ? tugas.length - done : 0);
    }
    let persen = total ? Math.min(100, Math.round((selesai / total) * 100)) : 0;
    const daftarRusak = abaikanTahan ? [] : (g.sabotase || []);
    const tertahan = daftarRusak.length > 0;
    if (tertahan) persen = Math.min(persen, g.progresTahan || 0);
    return { selesai, total, persen, tertahan, sabotase: daftarRusak.length };
  }

  async kirimProgres(g, paksa = false) {
    const { selesai, total, persen, tertahan, sabotase } = this.hitungProgres(g);
    g.progres = { selesai, total, persen };
    if (!paksa && g.progresKirim === persen && g.progresTahanInfo === sabotase) return;
    g.progresKirim = persen;
    g.progresTahanInfo = sabotase;

    const teks = `🎯 *MISI CREW*\n\n${this.bar(persen)} *${persen}%*\n` +
      `Tugas selesai: *${selesai}/${total}*\n` +
      (tertahan
        ? `⚠️ *MISI TERHENTI* — ${sabotase} sabotase belum diperbaiki.\nPerbaiki: *.sus perbaiki* (DM bot).`
        : (persen >= 100 ? 'Misi penuh — crew menang! 🎉' : 'Crew menang kalau bar ini penuh.'));

    // Satu pesan bar di grup, diedit tiap progres naik.
    const lama = g.progresPesan;
    if (lama && lama.id) {
      const hasil = await this.kirimEdit(lama.jid, lama.id, teks);
      if (hasil && hasil.id) { g.progresPesan = { jid: lama.jid, id: hasil.id }; return; }
    }
    const hasil = await this.kirim(g.group, teks);
    g.progresPesan = { jid: g.group, id: (hasil && hasil.id) || null };
  }

  async cekMisi(g) {
    if ((g.sabotase || []).length) return false;   // misi terhenti selama sabotase
    const { selesai, total, persen } = this.hitungProgres(g);
    g.progres = { selesai, total, persen };
    if (total > 0 && selesai >= total) {
      await this.selesai(g, 'crew', 'semua tugas misi selesai');
      return true;
    }
    return false;
  }

  /* ── lobi ────────────────────────────────────────────────────────────── */
  async bukaLobi(groupJid, sender, nama) {
    const lama = this.game(groupJid);
    if (lama) {
      return { pesan: `⚠️ Masih ada game berjalan (fase *${lama.fase}*). Selesaikan dulu atau ${'`'}.sus batal${'`'}.` };
    }
    const g = {
      id: ++this.urut,
      group: String(groupJid),
      host: sender,
      fase: 'lobi',
      babak: 0,
      deadline: Date.now() + DURASI.lobi,
      pemain: [{
        jid: sender, pn: lidToPn(sender) || sender, nama: String(nama || digit(sender)).slice(0, 24),
        nomor: 1, peran: null, hidup: true, keluar: false,
        tameng: 0, kebal: 0, suara: 1, intel: false, karakter: null, aksi: null,
        tugas: [], tugasSelesai: 0,
      }],
      votes: new Map(),
      rekap: [],
      progres: { selesai: 0, total: 0, persen: 0 },
    };
    this.games.set(String(groupJid), g);
    await this.kirim(groupJid,
      `🎮 *SUPERSUS — LOBI DIBUKA*\n\n` +
      `Host: ${this.tag(g.pemain[0])}\n` +
      `Pemain: *1* orang\n\n` +
      `Gabung: *${'.sus join'}*\n` +
      `Mulai : *${'.sus mulai'}* (minimal ${MIN_PEMAIN} pemain)\n` +
      `Batal : *${'.sus batal'}*`,
      { mentions: [sender] });
    return null;
  }

  async gabung(groupJid, sender, nama) {
    const g = this.game(groupJid);
    if (!g) return { pesan: 'Belum ada lobi. Buka dulu: *.sus buka*' };
    if (g.fase !== 'lobi') return { pesan: 'Game sudah mulai, tunggu babak berikutnya ya.' };
    if (this.pemainDari(g, sender)) return { pesan: 'Kamu sudah ikut di lobi ini.' };
    if (g.pemain.length >= MAX_PEMAIN) return { pesan: `Lobi penuh (maks ${MAX_PEMAIN} pemain).` };

    const p = {
      jid: sender, pn: lidToPn(sender) || sender, nama: String(nama || digit(sender)).slice(0, 24),
      nomor: g.pemain.length + 1, peran: null, hidup: true, keluar: false,
      tameng: 0, kebal: 0, suara: 1, intel: false, karakter: null, aksi: null,
      tugas: [], tugasSelesai: 0,
    };
    g.pemain.push(p);
    await this.kirim(groupJid,
      `✅ ${this.tag(p)} ikut main (nomor *${p.nomor}*).\nPemain: *${g.pemain.length}/${MAX_PEMAIN}*`,
      { mentions: [sender] });
    return null;
  }

  async keluar(groupJid, sender) {
    const g = this.game(groupJid);
    if (!g) return { pesan: 'Tidak ada lobi.' };
    const p = this.pemainDari(g, sender);
    if (!p) return { pesan: 'Kamu bukan peserta game ini.' };

    if (g.fase === 'lobi') {
      const i = g.pemain.indexOf(p);
      g.pemain.splice(i, 1);
      g.pemain.forEach((x, n) => { x.nomor = n + 1; });
      if (!g.pemain.length) { this.games.delete(g.group); return { pesan: 'Lobi kosong, ditutup.' }; }
      return { pesan: `👋 Keluar dari lobi. Sisa *${g.pemain.length}* pemain.` };
    }

    if (!p.hidup) return { pesan: 'Kamu sudah tidak hidup di game ini.' };

    p.hidup = false;
    p.keluar = true;
    p.aksi = null;
    g.rekap.push(`${p.nama} keluar dari game (${NAMA_PERAN[p.peran]}).`);
    await this.kirim(g.group,
      `🚪 ${this.tag(p)} keluar dari game.\n` +
      `Perannya: *${NAMA_PERAN[p.peran]}*`,
      { mentions: [p.pn] });
    await this.kirimProgres(g, true);
    if (await this.cekMisi(g)) return null;
    await this.cekMenang(g);
    return null;
  }

  /* ── mulai ───────────────────────────────────────────────────────────── */
  bagiPeran(g) {
    const n = g.pemain.length;
    const peran = [];
    const nImp = n >= 8 ? 2 : 1;
    for (let i = 0; i < nImp; i++) peran.push('impostor');
    if (n >= 5) peran.push('sheriff');
    if (n >= 5) peran.push('medic');
    if (n >= 6) peran.push('detektif');
    while (peran.length < n) peran.push('crew');
    const bagus = acak(peran);
    g.pemain.forEach((p, i) => { p.peran = bagus[i]; });
  }

  bagiTugas(g) {
    for (const p of g.pemain) {
      const pilihan = acak(DAFTAR_TUGAS).slice(0, TUGAS_PER_PEMAIN);
      p.tugas = pilihan.map((nama, i) => ({ no: i + 1, nama, selesai: false }));
      p.tugasSelesai = 0;
    }
    g.progresKirim = undefined;
    g.progresPesan = null;
    g.sabotase = [];
    g.progresTahan = 0;
    g.progres = { selesai: 0, total: 0, persen: 0 };
  }

  async isiKarakter(g) {
    for (const p of g.pemain) {
      try {
        const row = await this.db?.rpg?.find?.(this.botId, p.pn);
        const e = efekAktif(row);
        p.tameng = e.tameng;
        p.kebal = e.kebal;
        p.suara = e.suara;
        p.intel = e.intel;
        p.karakter = e.nama;
      } catch { /* tanpa karakter = efek kosong */ }
    }
  }

  teksTugas(p) {
    const baris = (p.tugas || [])
      .map((t) => `${t.no}. ${t.selesai ? '✅' : '⬜'} ${t.nama}`)
      .join('\n');
    const catatan = p.peran === 'impostor'
      ? '\n\n_Tugas ini palsu — dikerjakan cuma biar kelihatan sibuk, progres crew tidak naik._'
      : '';
    return `📋 *TUGAS KAMU* (${p.tugasSelesai || 0}/${(p.tugas || []).length})\n\n` +
      `${baris}${catatan}\n\nKerjakan: *.sus tugas <no>*`;
  }

  kartuPeran(p, g) {
    const imp = this.impostorHidup(g).length;
    const kepala = `🎮 *SUPERSUS — BABAK ${g && g.babak ? g.babak : 1}*\n\nPeranmu: *${NAMA_PERAN[p.peran]}*\n`;
    const karakter = p.karakter ? `\n🎭 Karakter: *${p.karakter}*\n` : '\n';
    const daftar = `\n\n👥 *PEMAIN*\n${this.daftarPemain(g)}\n\n` +
      `Panggil aksi pakai *nomor* di atas ya.`;

    if (p.peran === 'impostor') {
      return kepala + karakter +
        `\nTugas: habisi crew di malam hari.` +
        `\nAksi malam (pilih satu per malam, balas di chat pribadi ini):\n` +
        `• *.sus bunuh <nomor>* — habisi crew\n` +
        `• *.sus rusak* — sabotase fasilitas, misi crew terhenti sampai diperbaiki\n` +
        (imp > 1 ? `Impostor lain: *${imp - 1}* orang.\n` : `Impostor: *1* orang (kamu sendiri).\n`) +
        daftar;
    }
    if (p.peran === 'sheriff') {
      return kepala + karakter +
        `\nTugas: tembak impostor.\nAksi: *.sus tembak <nomor>*\n` +
        `⚠️ Kalau salah tembak (kena crew), kamu yang mati.` + daftar;
    }
    if (p.peran === 'medic') {
      return kepala + karakter +
        `\nTugas: lindungi pemain dari serangan malam.\nAksi: *.sus lindungi <nomor>*` + daftar;
    }
    if (p.peran === 'detektif') {
      return kepala + karakter +
        `\nTugas: periksa pemain.\nAksi: *.sus cek <nomor>*\n` +
        (p.intel ? `🎭 Karaktermu membuat hasil cek langsung menampilkan *peran asli*.` : `Hasil cek cuma menunjukkan sisi: impostor atau bukan.`) + daftar;
    }
    return kepala + karakter +
      `\nTugas: selesaikan misi (lihat *.sus tugas*) dan cari impostor lewat voting.` + daftar;
  }

  async mulai(groupJid, sender, isAdmin) {
    const g = this.game(groupJid);
    if (!g) return { pesan: 'Belum ada lobi. Buka dulu: *.sus buka*' };
    if (g.fase !== 'lobi') return { pesan: 'Game sudah berjalan.' };
    const host = digit(g.host) === digit(sender);
    if (!host && !isAdmin) return { pesan: 'Hanya host atau admin grup yang bisa memulai.' };
    if (g.pemain.length < MIN_PEMAIN) {
      return { pesan: `Kurang pemain. Minimal *${MIN_PEMAIN}* orang, sekarang *${g.pemain.length}*.` };
    }

    this.bagiPeran(g);
    await this.isiKarakter(g);
    this.bagiTugas(g);
    g.babak = 1;
    g.fase = 'malam';
    g.deadline = Date.now() + DURASI.malam;

    await this.kirim(groupJid,
      `🌙 *SUPERSUS DIMULAI!*\n\n${this.daftarPemain(g)}\n\n` +
      `Peran & tugas dikirim ke chat pribadi bot ya.\n` +
      `Malam ke-1: aksi rahasia ${Math.round(DURASI.malam / 1000)} detik.`,
      { mentions: g.pemain.map((p) => p.pn) });

    await this.kirimProgres(g, true);

    for (const p of g.pemain) {
      const ok = await this.kirimDm(p, this.kartuPeran(p, g));
      if (!ok) this.log('kartu gagal', p.nama);
      await this.kirimDm(p, this.teksTugas(p));
    }
    return null;
  }

  /* ── malam ───────────────────────────────────────────────────────────── */
  /** Impostor: rusak satu fasilitas. Misi crew terhenti sampai diperbaiki. */
  async rusak(sender) {
    const g = this.gameDariPemain(sender);
    if (!g) return { pesan: 'Kamu tidak sedang ikut game SuperSus.' };
    if (g.fase !== 'malam') return { pesan: 'Sabotase cuma bisa pas fase malam.' };
    const p = this.pemainDari(g, sender);
    if (!p || !p.hidup) return { pesan: 'Kamu sudah tidak hidup di game ini.' };
    if (p.peran !== 'impostor') return { pesan: 'Sabotase cuma untuk impostor.' };
    if (p.sabotaseBabak === g.babak) return { pesan: 'Sabotase malam ini sudah kamu pakai. Coba lagi malam berikutnya.' };

    g.sabotase = g.sabotase || [];
    if (g.sabotase.length >= 2) return { pesan: 'Sudah ada 2 sabotase aktif. Tunggu crew perbaiki dulu.' };

    const sisa = FASILITAS.filter((f) => !g.sabotase.some((x) => x.nama === f));
    const nama = sisa[Math.floor(Math.random() * sisa.length)] || FASILITAS[0];
    g.sabotase.push({ nama, babak: g.babak });
    p.sabotaseBabak = g.babak;
    if (!g.progresTahan) g.progresTahan = this.hitungProgres(g, true).persen;

    const crew = g.pemain.filter((x) => x.hidup && x.peran !== 'impostor');
    await this.kirim(g.group,
      `⚠️ *SABOTASE!*\n\n😈 Impostor merusak *${nama}*.\n` +
      `Misi crew *terhenti* sampai fasilitas ini diperbaiki.\n\n` +
      `Crew: ketik *.sus perbaiki* di chat pribadi bot.\n` +
      `Aktif sekarang: ${g.sabotase.map((x) => `*${x.nama}*`).join(', ')}`,
      { mentions: crew.map((x) => x.pn) });
    await this.kirimProgres(g, true);
    return { pesan: `✅ *${nama}* kamu rusak. Misi crew terhenti sampai ada yang perbaiki.` };
  }

  /** Crew: perbaiki satu sabotase. */
  async perbaiki(sender) {
    const g = this.gameDariPemain(sender);
    if (!g) return { pesan: 'Kamu tidak sedang ikut game SuperSus.' };
    const p = this.pemainDari(g, sender);
    if (!p || !p.hidup) return { pesan: 'Kamu sudah tidak hidup di game ini.' };
    if (p.peran === 'impostor') return { pesan: 'Impostor nggak bisa perbaiki — kamu yang bikin rusak 😈' };
    if (!(g.sabotase || []).length) return { pesan: 'Nggak ada sabotase yang perlu diperbaiki.' };

    const s = g.sabotase.shift();
    if (!g.sabotase.length) g.progresTahan = 0;

    await this.kirim(g.group,
      `🔧 ${this.tag(p)} memperbaiki *${s.nama}*.\n` +
      (g.sabotase.length
        ? `⚠️ Masih ada *${g.sabotase.length}* sabotase aktif — misi belum jalan.`
        : '✅ Semua sabotase beres, misi jalan lagi.'),
      { mentions: [p.pn] });
    await this.kirimProgres(g, true);
    return { pesan: `🔧 *${s.nama}* sudah kamu perbaiki.` };
  }

  async aksiMalam(groupJidAtauDm, sender, jenis, nomor) {
    const g = this.gameDariPemain(sender);
    if (!g) return { pesan: 'Kamu tidak sedang ikut game SuperSus.' };
    if (g.fase !== 'malam') return { pesan: 'Sekarang bukan fase malam.' };
    const p = this.pemainDari(g, sender);
    if (!p || !p.hidup) return { pesan: 'Kamu sudah tidak hidup di game ini.' };
    if ((AKSI_PERAN[p.peran] || null) !== jenis) return { pesan: `Aksi itu bukan untuk peranmu (${NAMA_PERAN[p.peran]}).` };

    const target = this.cariNomor(g, nomor);
    if (!target) return { pesan: `Nomor *${nomor}* tidak ada di daftar pemain.` };
    if (!target.hidup) return { pesan: `Pemain nomor *${nomor}* sudah mati.` };
    if (target.nomor === p.nomor && jenis !== 'lindungi') return { pesan: 'Tidak bisa memilih diri sendiri.' };
    if (p.aksi) return { pesan: `Aksi malam ini sudah kamu pakai (target nomor *${p.aksi.nomor}*).` };

    p.aksi = { jenis, nomor: target.nomor };
    return { pesan: `✅ Aksi dicatat: ${jenis} → nomor *${target.nomor}* (${target.nama}).` };
  }

  async resolveMalam(g) {
    const catatan = [];
    const korban = new Set();
    const dilindungi = new Set();

    // Medic dulu: perlindungan berlaku untuk semua serangan malam ini.
    for (const p of g.pemain) {
      if (!p.hidup || !p.aksi) continue;
      if (p.aksi.jenis === 'lindungi') dilindungi.add(p.aksi.nomor);
    }

    for (const p of g.pemain) {
      if (!p.hidup || !p.aksi) continue;
      const a = p.aksi;
      if (a.jenis === 'bunuh') {
        const t = this.cariNomor(g, a.nomor);
        if (!t || !t.hidup) continue;
        if (dilindungi.has(t.nomor)) { catatan.push(`💉 Serangan ke nomor ${t.nomor} gagal — ada yang melindungi.`); continue; }
        if (t.tameng > 0) { t.tameng--; catatan.push(`🛡️ Nomor ${t.nomor} selamat — tameng karakternya pecah.`); continue; }
        korban.add(t.nomor);
      } else if (a.jenis === 'tembak') {
        const t = this.cariNomor(g, a.nomor);
        if (!t || !t.hidup) continue;
        if (dilindungi.has(t.nomor)) { catatan.push(`💉 Tembakan ke nomor ${t.nomor} gagal — ada yang melindungi.`); continue; }
        if (t.peran === 'impostor') korban.add(t.nomor);
        else korban.add(p.nomor);   // sheriff salah tembak
      } else if (a.jenis === 'cek') {
        const t = this.cariNomor(g, a.nomor);
        if (!t) continue;
        const hasil = p.intel
          ? `Peran nomor *${t.nomor}* (${t.nama}): *${NAMA_PERAN[t.peran]}*`
          : `Nomor *${t.nomor}* (${t.nama}) ${t.peran === 'impostor' ? 'TERMASUK *IMPOSTOR* 😈' : 'bukan impostor 👷'}`;
        await this.kirimDm(p, `🔍 *HASIL CEK*\n\n${hasil}`);
      }
    }

    const mati = [];
    for (const nomor of korban) {
      const t = this.cariNomor(g, nomor);
      if (!t || !t.hidup) continue;
      t.hidup = false;
      mati.push(t);
    }

    // Reset aksi semua pemain untuk babak berikutnya.
    for (const p of g.pemain) p.aksi = null;

    if (mati.length) {
      g.rekap.push(`Babak ${g.babak}: ${mati.map((t) => t.nama).join(', ')} tewas.`);
    } else {
      g.rekap.push(`Babak ${g.babak}: tidak ada korban.`);
    }

    // Notif satu-satu biar kelihatan jelas di grup.
    for (const t of mati) {
      await this.kirim(g.group, `💀 ${this.tag(t)} tewas di malam ke-${g.babak}.`, { mentions: [t.pn] });
    }

    const nama = mati.map((t) => this.tag(t)).join(', ');
    await this.kirim(g.group,
      `☀️ *PAGI — MALAM ${g.babak} SELESAI*\n\n` +
      (mati.length ? `💀 Tewas: ${nama}` : `😴 Tidak ada korban malam ini.`) +
      (catatan.length ? `\n\n${catatan.join('\n')}` : '') +
      ((g.sabotase || []).length
        ? `\n\n⚠️ Sabotase belum beres: ${g.sabotase.map((x) => `*${x.nama}*`).join(', ')}\n` +
          `Crew perbaiki pakai *.sus perbaiki* sebelum misi bisa jalan.`
        : '') +
      `\n\nDiskusi & voting dimulai.`,
      { mentions: mati.map((t) => t.pn) });

    await this.kirimProgres(g, true);
    if (await this.cekMisi(g)) return;
    if (await this.cekMenang(g)) return;
    await this.mulaiRapat(g);
  }

  /* ── rapat & voting ──────────────────────────────────────────────────── */
  async mulaiRapat(g) {
    g.fase = 'rapat';
    g.votes = new Map();
    g.deadline = Date.now() + DURASI.rapat;
    const hidup = this.hidup(g);

    // Opsi poll: pemain hidup + skip. Kalau poll gagal, voting manual tetap jalan.
    const opsi = hidup.map((p) => `${p.nomor}. ${p.nama}`);
    opsi.push('⬜ Skip');
    g.pollVote = null;
    let hasil = null;
    try {
      hasil = await this.kirim(g.group, {
        type: 'poll',
        name: `Siapa impostor? — rapat babak ${g.babak}`,
        options: opsi,
        selectableCount: 1,
      });
    } catch (e) {
      this.log('poll gagal', e?.message || e);
    }
    if (hasil && hasil.id) {
      g.pollVote = { id: hasil.id, opsi: opsi.map((nama) => ({ nama, hash: hashOpsi(nama) })) };
    }

    await this.kirim(g.group,
      `🗣️ *RAPAT BABAK ${g.babak}*\n\n${this.daftarPemain(g, true)}\n\n` +
      (g.pollVote
        ? `Vote lewat *polling di atas* — pilih satu.\nBisa juga *.sus vote <nomor>* / *.sus skip*.\n`
        : `Voting: *.sus vote <nomor>* atau *.sus skip*\n`) +
      `Waktu: *${Math.round(DURASI.rapat / 1000)} detik*`,
      { mentions: hidup.map((p) => p.pn) });
  }

  /** Suara dari poll WhatsApp (event message_addon kind=poll_vote). */
  async catatPoll(ev) {
    const idPoll = String(ev?.targetMessageId || '');
    if (!idPoll) return;
    let g = null;
    for (const kandidat of this.games.values()) {
      if (kandidat.fase === 'rapat' && kandidat.pollVote && kandidat.pollVote.id === idPoll) { g = kandidat; break; }
    }
    if (!g) return;
    if (ev.key && ev.key.fromMe) return;

    const jid = ev.key?.participant || ev.key?.remoteJid;
    const p = this.pemainDari(g, jid);
    if (!p || !p.hidup) return;

    const d = ev.decrypted || {};
    let nama = Array.isArray(d.selectedOptionNames) && d.selectedOptionNames.length
      ? d.selectedOptionNames[0]
      : null;

    const terpilih = d.pollVote?.selectedOptions || [];
    if (!nama && terpilih.length) {
      const hex = terpilih.map((b) => Buffer.from(b).toString('hex'));
      const cocok = g.pollVote.opsi.find((o) => hex.includes(o.hash));
      nama = cocok ? cocok.nama : null;
    }
    if (!nama) {
      if (!terpilih.length) g.votes.delete(p.nomor);   // user mencabut suaranya
      return;
    }

    const target = g.pollVote.opsi.find((o) => o.nama === nama);
    if (!target) return;

    if (nama.includes('Skip')) {
      g.votes.set(p.nomor, 'skip');
    } else {
      const nomor = Number(nama.split('.')[0]);
      const t = this.cariNomor(g, nomor);
      if (!t || !t.hidup || t.nomor === p.nomor) return;   // vote diri sendiri / target mati: diamkan
      g.votes.set(p.nomor, t.nomor);
    }

    const belum = this.hidup(g).filter((x) => !g.votes.has(x.nomor)).length;
    await this.kirimDm(p, `🗳️ Suara kamu dicatat: *${nama}*.` + (belum ? ` Sisa ${belum} pemain belum vote.` : ''));
    if (!belum) await this.selesaikanVoting(g);
  }

  async vote(groupJid, sender, nomor) {
    const g = this.game(groupJid);
    if (!g) return { pesan: 'Tidak ada game berjalan.' };
    if (g.fase !== 'rapat') return { pesan: 'Voting hanya saat fase rapat.' };
    const p = this.pemainDari(g, sender);
    if (!p || !p.hidup) return { pesan: 'Kamu tidak bisa vote (bukan pemain hidup).' };
    const t = this.cariNomor(g, nomor);
    if (!t) return { pesan: `Nomor *${nomor}* tidak ada.` };
    if (!t.hidup) return { pesan: `Nomor *${nomor}* sudah mati.` };
    if (t.nomor === p.nomor) return { pesan: 'Tidak bisa vote diri sendiri.' };
    g.votes.set(p.nomor, t.nomor);
    const belum = this.hidup(g).filter((x) => !g.votes.has(x.nomor)).length;
    return { pesan: `🗳️ Vote kamu: nomor *${t.nomor}* (${t.nama}). Sisa ${belum} pemain belum vote.` };
  }

  async skip(groupJid, sender) {
    const g = this.game(groupJid);
    if (!g) return { pesan: 'Tidak ada game berjalan.' };
    if (g.fase !== 'rapat') return { pesan: 'Skip hanya saat fase rapat.' };
    const p = this.pemainDari(g, sender);
    if (!p || !p.hidup) return { pesan: 'Kamu tidak bisa vote.' };
    g.votes.set(p.nomor, 'skip');
    const belum = this.hidup(g).filter((x) => !g.votes.has(x.nomor)).length;
    if (!belum) { await this.selesaikanVoting(g); return null; }
    return { pesan: `⏭️ Kamu skip. Sisa ${belum} pemain belum vote.` };
  }

  async selesaikanVoting(g) {
    if (g.fase !== 'rapat') return;
    const hitung = new Map();
    let skip = 0;
    for (const [dari, ke] of g.votes) {
      const p = this.cariNomor(g, dari);
      if (!p || !p.hidup) continue;
      if (ke === 'skip') { skip += p.suara; continue; }
      hitung.set(ke, (hitung.get(ke) || 0) + p.suara);
    }

    let tertinggi = 0;
    let seri = false;
    let pilih = null;
    for (const [nomor, jumlah] of hitung) {
      if (jumlah > tertinggi) { tertinggi = jumlah; pilih = nomor; seri = false; }
      else if (jumlah === tertinggi) seri = true;
    }
    if (!pilih) {
      await this.kirim(g.group, `🗳️ *HASIL VOTING*\n\nTidak ada yang dipilih. Tidak ada eliminasi.`);
    } else if (seri || tertinggi <= skip) {
      await this.kirim(g.group, `🗳️ *HASIL VOTING*\n\nSuara seri / skip menang. Tidak ada eliminasi.`);
    } else {
      const t = this.cariNomor(g, pilih);
      if (!t || !t.hidup) {
        await this.kirim(g.group, `🗳️ *HASIL VOTING*\n\nTarget sudah tidak hidup. Tidak ada eliminasi.`);
      } else if (t.kebal > 0) {
        t.kebal--;
        await this.kirim(g.group,
          `🗳️ *HASIL VOTING*\n\n${this.tag(t)} tereliminasi... tapi karakternya menahan!\n` +
          `🛡️ Dia *selamat* (kebal 1x voting terpakai).`,
          { mentions: [t.pn] });
      } else {
        t.hidup = false;
        g.rekap.push(`Babak ${g.babak}: ${t.nama} dieliminasi lewat voting.`);
        await this.kirim(g.group,
          `🗳️ *HASIL VOTING*\n\n${this.tag(t)} dieliminasi dengan *${tertinggi}* suara.`,
          { mentions: [t.pn] });
      }
    }

    g.votes = new Map();
    await this.kirimProgres(g, true);
    if (await this.cekMisi(g)) return;
    if (await this.cekMenang(g)) return;
    g.babak++;
    g.fase = 'malam';
    g.deadline = Date.now() + DURASI.malam;
    const hidup = this.hidup(g);
    await this.kirim(g.group,
      `🌙 *MALAM ${g.babak}* dimulai.\n\nMasih hidup: *${hidup.length}* orang\n${this.daftarPemain(g, true)}\n\n` +
      `Aksi rahasia lewat chat pribadi bot (*${Math.round(DURASI.malam / 1000)} detik*).`,
      { mentions: hidup.map((p) => p.pn) });
  }

  /* ── tugas ───────────────────────────────────────────────────────────── */
  async tugas(groupJidAtauDm, sender, no) {
    const g = this.gameDariPemain(sender);
    if (!g) return { pesan: 'Kamu tidak sedang ikut game SuperSus.' };
    if (g.fase === 'lobi') return { pesan: 'Game belum dimulai.' };
    const p = this.pemainDari(g, sender);
    if (!p || !p.hidup) return { pesan: 'Kamu sudah tidak hidup di game ini.' };

    if (no === null || no === undefined || no === '') return { pesan: this.teksTugas(p) };

    const t = (p.tugas || []).find((x) => x.no === Number(no));
    if (!t) return { pesan: `Tugas nomor *${no}* tidak ada. Ketik *.sus tugas* buat lihat daftar.` };
    if (t.selesai) return { pesan: `Tugas *${t.nama}* sudah selesai.` };
    if (t.sedang) return { pesan: `Tugas *${t.nama}* masih dikerjakan...` };
    t.sedang = true;

    const total = (p.tugas || []).length;
    const judul = `🛠️ *${t.nama}*`;
    const teksProgres = (persen) =>
      `${judul}\n\n${this.bar(persen)} *${persen}%*\n` +
      (persen < 100 ? 'Sedang dikerjakan...' : 'Menyelesaikan...');

    // Satu pesan di DM, isinya diedit naik 10% demi 10% sampai penuh.
    const pos = await this.kirimDmAmbil(p, teksProgres(0));
    for (const persen of [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) {
      await new Promise((r) => setTimeout(r, 320));
      if (g.fase === 'selesai') break;
      if (pos && pos.id) await this.kirimEdit(pos.jid, pos.id, teksProgres(persen));
    }

    t.sedang = false;
    t.selesai = true;
    p.tugasSelesai = (p.tugas || []).filter((x) => x.selesai).length;

    const sisa = total - p.tugasSelesai;
    const akhir = p.peran === 'impostor'
      ? `🧩 ${judul} beres (tugas palsu, progres crew tidak naik).`
      : `✅ *TUGAS SELESAI*\n\n${t.nama}\n\n📊 Tugasmu: *${p.tugasSelesai}/${total}*` +
        (sisa ? `\nSisa ${sisa} tugas lagi.` : '\nSemua tugasmu beres 🎉');
    // Kalau edit tidak didukung klien, kirim hasil akhirnya sebagai pesan baru.
    const terkirim = pos && pos.id ? await this.kirimEdit(pos.jid, pos.id, akhir) : false;
    if (!terkirim) await this.kirimDm(p, akhir);

    if (p.peran === 'impostor') return null;

    await this.kirimProgres(g);
    if (await this.cekMisi(g)) return null;
    return null;
  }

  /* ── menang / selesai ────────────────────────────────────────────────── */
  async cekMenang(g) {
    const imp = this.impostorHidup(g).length;
    const lain = this.hidup(g).filter((p) => p.peran !== 'impostor').length;
    if (imp === 0) { await this.selesai(g, 'crew', 'semua impostor mati'); return true; }
    if (imp >= lain) { await this.selesai(g, 'impostor', 'impostor menyamai jumlah crew'); return true; }
    return false;
  }

  async selesai(g, pemenang, alasan = '') {
    if (g.fase === 'selesai') return;
    g.fase = 'selesai';
    const daftar = g.pemain
      .map((p) => `${p.nomor}. ${p.nama} — ${NAMA_PERAN[p.peran]}${p.hidup ? '' : ' 💀'}`)
      .join('\n');

    const juara = pemenang === 'crew'
      ? g.pemain.filter((p) => p.peran !== 'impostor')
      : g.pemain.filter((p) => p.peran === 'impostor');

    for (const p of juara) {
      try {
        await this.db?.rpg?.tambah?.(this.botId, p.pn, { money: 5000, xp: 40 });
      } catch { /* hadiah gagal tidak menggagalkan game */ }
    }

    const misi = g.progres ? `\nMisi crew: *${g.progres.persen}%*` : '';
    await this.kirim(g.group,
      `🏁 *SUPERSUS SELESAI*\n\n` +
      `Pemenang: *${pemenang === 'crew' ? '👷 CREW' : '😈 IMPOSTOR'}*` +
      (alasan ? `\nSebab: ${alasan}` : '') + `${misi}\n\n${daftar}\n\n` +
      `Hadiah: *+5.000* 🪙 & *+40 XP* untuk tim pemenang.`,
      { mentions: g.pemain.map((p) => p.pn) });

    if (g.rekap.length) {
      await this.kirim(g.group, `📜 *CATATAN GAME*\n\n${g.rekap.join('\n')}`);
    }
    this.games.delete(g.group);
  }

  /* ── status & batal ──────────────────────────────────────────────────── */
  async status(groupJid) {
    const g = this.game(groupJid);
    if (!g) return { pesan: 'Tidak ada game SuperSus di grup ini.' };
    const hidup = this.hidup(g);
    const sisa = Math.max(0, Math.ceil((g.deadline - Date.now()) / 1000));
    const p = this.hitungProgres(g);
    const misi = g.fase === 'lobi'
      ? ''
      : `\n\n🎯 Misi: ${this.bar(p.persen)} *${p.persen}%* (${p.selesai}/${p.total})`;
    return {
      pesan: `🎮 *SUPERSUS — ${g.fase.toUpperCase()}*\n\n` +
        `Babak: *${g.babak}*\nSisa waktu: *${sisa} detik*${misi}\n\n` +
        `Hidup (${hidup.length}):\n${this.daftarPemain(g, true)}`,
    };
  }

  async batal(groupJid, sender, isAdmin, alasan = 'dibatalkan', paksa = false) {
    const g = this.game(groupJid);
    if (!g) return { pesan: 'Tidak ada game berjalan.' };
    if (!paksa && digit(g.host) !== digit(sender) && !isAdmin) {
      return { pesan: 'Hanya host atau admin grup yang bisa membatalkan.' };
    }
    g.fase = 'selesai';
    this.games.delete(g.group);
    await this.kirim(g.group, `🛑 Game SuperSus ${alasan}.`);
    return null;
  }

  /* ── timer ───────────────────────────────────────────────────────────── */
  async prosesTempo() {
    const kini = Date.now();
    for (const g of [...this.games.values()]) {
      if (g.fase === 'selesai') { this.games.delete(g.group); continue; }
      if (kini < g.deadline) continue;
      try {
        if (g.fase === 'lobi') {
          if (g.pemain.length >= MIN_PEMAIN) continue;   // tunggu host menekan mulai
          g.fase = 'selesai';
          this.games.delete(g.group);
          await this.kirim(g.group, '⌛ Lobi batal karena tidak ada yang memulai (5 menit).');
        } else if (g.fase === 'malam') {
          await this.resolveMalam(g);
        } else if (g.fase === 'rapat') {
          await this.selesaikanVoting(g);
        }
      } catch (e) {
        this.log('prosesTempo gagal', g.group, e?.message || e);
      }
    }
  }

  info() {
    return (
      `🎮 *SUPERSUS* — crew vs impostor\n\n` +
      `*Siapkan lobi*\n` +
      `• .sus buka — buka lobi (host)\n` +
      `• .sus join — ikut main\n` +
      `• .sus mulai — mulai game (min ${MIN_PEMAIN}, maks ${MAX_PEMAIN})\n` +
      `• .sus status — lihat fase, pemain & misi\n` +
      `• .sus batal — batalkan game\n\n` +
      `*Aksi malam (lewat DM bot)*\n` +
      `• .sus bunuh <no> — impostor\n` +
      `• .sus rusak — impostor sabotase fasilitas (misi crew terhenti)\n` +
      `• .sus perbaiki — crew perbaiki sabotase\n` +
      `• .sus tembak <no> — sheriff\n` +
      `• .sus lindungi <no> — medic\n` +
      `• .sus cek <no> — detektif\n\n` +
      `*Tugas (lewat DM bot)*\n` +
      `• .sus tugas — daftar tugasmu\n` +
      `• .sus tugas <no> — kerjakan tugas\n\n` +
      `*Rapat*\n` +
      `• .sus vote <no> — pilih tersangka\n` +
      `• .sus skip — tidak memilih\n\n` +
      `*Karakter*\n` +
      `• .karakter — toko karakter (harga dari 2 juta)\n` +
      `• .karakter beli <id/nama> — beli pakai Money\n` +
      `• .karakter pakai <id/nama> — pakai karakter\n\n` +
      `👷 Crew menang kalau semua impostor mati *atau* misi 100%.`
    );
  }
}

/** Dipanggil engine WA saat addon `poll_vote` masuk. */
async function terimaPoll(botId, ev) {
  const mesin = mesinPerBot.get(botId);
  if (!mesin) return;
  try { await mesin.catatPoll(ev); } catch (e) { mesin.log('poll vote gagal', e?.message || e); }
}

module.exports = { SuperSus, MIN_PEMAIN, MAX_PEMAIN, DURASI, DAFTAR_TUGAS, TUGAS_PER_PEMAIN, adaSuperSusJalan, terimaPoll };
