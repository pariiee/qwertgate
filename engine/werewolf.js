'use strict';

/**
 * engine/werewolf.js — mesin game Werewolf.
 *
 * Aturan main (MVP):
 *  - Lobi di grup, minimal 5 pemain, maksimal 12.
 *  - Peran: serigala, peramal (lihat peran 1 orang/malam), dokter (lindungi
 *    1 orang/malam), sisanya warga.
 *  - Malam: serigala memilih korban lewat DM ke bot. Peramal & dokter juga DM.
 *  - Siang: bot kirim POLL di grup berisi pemain hidup. Yang terbanyak dipilih
 *    dieksekusi. Seri = tidak ada yang dieksekusi.
 *  - Serigala menang kalau jumlahnya >= warga hidup. Warga menang kalau semua
 *    serigala mati.
 *
 * Kenapa semua status ada di DB: proses bot sering restart. Fase yang
 * deadline-nya lewat dilanjutkan `prosesTempo()` (timer di plugins/14-werewolf.js),
 * jadi game tidak menggantung cuma karena bot restart.
 *
 * Catatan penting soal poll: nama opsi TIDAK bisa dibaca balik dari library
 * (`selectedOptions` isinya hash sha256), jadi kita hitung sendiri hash-nya
 * dari daftar opsi yang kita kirim. Lihat `petaOpsi()`.
 */

const crypto = require('crypto');
const { getClient } = require('./runtime');
const kunci = require('./gameStore');
const { bagiHadiah, teksHadiah } = require('./hadiah');

const MIN_PEMAIN = 5;
const MAX_PEMAIN = 12;
const MS_MALAM = 60 * 1000;
const MS_SIANG = 60 * 1000;

/** Batas umur lobi tanpa aktivitas (15 menit), ditutup otomatis oleh pengawas. */
const MS_LOBI = 15 * 60 * 1000;

const PERAN = {
  serigala: { emoji: '🐺', nama: 'Serigala' },
  peramal: { emoji: '🔮', nama: 'Peramal' },
  dokter: { emoji: '💉', nama: 'Dokter' },
  warga: { emoji: '👤', nama: 'Warga' },
};

const bare = (j) => String(j || '').split('@')[0].split(':')[0];

function hashOpsi(teks) {
  return crypto.createHash('sha256').update(String(teks)).digest('hex');
}

/** Peta nomor target -> jumlah suara. Seri dikembalikan sebagai `seri: true`. */
function pilihTerbanyak(petaSuara) {
  let max = 0;
  let kandidat = [];
  for (const [target, jumlah] of petaSuara.entries()) {
    if (jumlah > max) { max = jumlah; kandidat = [target]; }
    else if (jumlah === max) kandidat.push(target);
  }
  if (!kandidat.length || max === 0) return { target: null, seri: false, kandidat: [] };
  if (kandidat.length > 1) return { target: null, seri: true, kandidat };
  return { target: kandidat[0], seri: false, kandidat };
}

/** Susunan peran untuk n pemain. Peramal masuk mulai 5, dokter mulai 8. */
function bagiPeran(n) {
  const serigala = n <= 6 ? 1 : n <= 10 ? 2 : 3;
  const peramal = n >= 5 ? 1 : 0;
  const dokter = n >= 8 ? 1 : 0;
  const warga = n - serigala - peramal - dokter;
  const daftar = [];
  for (let i = 0; i < serigala; i++) daftar.push('serigala');
  for (let i = 0; i < peramal; i++) daftar.push('peramal');
  for (let i = 0; i < dokter; i++) daftar.push('dokter');
  for (let i = 0; i < warga; i++) daftar.push('warga');
  return daftar;
}

function acak(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** "3. Budi" -> 3. Dipakai waktu membaca label opsi poll. */
function nomorDariLabel(label) {
  const m = String(label || '').match(/^\s*(\d{1,2})\s*[.)]/);
  return m ? Number(m[1]) : null;
}

class Werewolf {
  constructor({ db, botId, log }) {
    this.db = db;
    this.botId = Number(botId);
    this.log = log || (() => {});
  }

  /**
   * Store dibaca ulang tiap akses, tidak disimpan di constructor: saat boot,
   * require bisa berada di tengah siklus sehingga db.werewolf kosong sesaat.
   * Dulu ini bikin prosesTempo melempar "reading game of undefined".
   */
  get ww() {
    if (this.db && this.db.werewolf) return this.db.werewolf;
    if (!this._dbCache || !this._dbCache.werewolf) {
      this._dbCache = require("./store").db;
    }
    return this._dbCache.werewolf;
  }

  // ── util ───────────────────────────────────────────────────────────────────
  /** Klien dibaca ulang tiap kirim: setelah reconnect objeknya berganti. */
  klien() {
    return getClient(this.botId) || getClient(String(this.botId)) || null;
  }

  async kirim(jid, isi, opsi) {
    const c = this.klien();
    if (!c) { this.log('klien belum siap', jid); return false; }
    try {
      const hasil = opsi ? await c.message.send(jid, isi, opsi) : await c.message.send(jid, isi);
      // Hasil asli dibutuhkan pemanggil (id poll, id pesan). Jangan ditelan jadi true.
      return hasil === undefined || hasil === null ? true : hasil;
    } catch (e) {
      this.log('kirim gagal', jid, e?.message || e);
      return false;
    }
  }

  async kirimDm(pemain, teks) {
    const kandidat = [];
    const tambah = (x) => {
      const s = x ? String(x) : '';
      if (s && !kandidat.includes(s)) kandidat.push(s);
    };
    tambah(pemain.pn);
    tambah(pemain.jid);

    // Sebagian akun tidak mau menerima kiriman ke nomornya (ack 403, "forbidden")
    // karena nomornya tidak dibagikan. Alamat yang sah untuk mereka adalah LID,
    // jadi cari padanannya di buku kontak dan coba itu juga.
    try {
      const toko = this.klien()?.stores?.contacts;
      for (const nomor of [pemain.pn, pemain.jid]) {
        if (!nomor) continue;
        const rec = await toko?.getByPhoneNumber?.(String(nomor));
        tambah(rec?.jid || rec?.lid);
      }
    } catch { /* tanpa padanan -> tetap coba kandidat yang ada */ }

    for (const k of kandidat) {
      if (await this.kirim(k, teks)) return true;
    }
    this.log('dm semua alamat gagal', kandidat.join(', '));
    return false;
  }

  labelPemain(pemain) {
    return pemain.map((p) => `${p.nomor}. ${p.nama}`);
  }

  /** hash sha256(label) -> nomor. Label harus persis sama dengan yang dikirim ke poll. */
  petaOpsi(pemain) {
    const peta = new Map();
    for (const label of this.labelPemain(pemain)) peta.set(hashOpsi(label), nomorDariLabel(label));
    return peta;
  }

  async game(groupJid) {
    return this.ww.game.aktif(this.botId, groupJid);
  }

  /** Nama game lain yang sedang memakai grup ini (null kalau bebas). */
  gameLain(groupJid) {
    const nama = kunci.activeGame(groupJid);
    return nama && nama !== 'Werewolf' ? nama : null;
  }

  async pemain(gameId) {
    return this.ww.pemain.daftar(gameId);
  }

  // ── lobi ───────────────────────────────────────────────────────────────────
  info() {
    return (
      '🐺 *WEREWOLF*\n\n' +
      'Cara main:\n' +
      '• .ww buka — buka lobi di grup\n' +
      '• .ww join — ikut masuk lobi\n' +
      '• .ww keluar — batal ikut\n' +
      '• .ww mulai — mulai game (pembuka lobi / admin)\n' +
      '• .ww batal — batalin lobi\n' +
      '• .ww status — lihat pemain & fase\n\n' +
      `Minimal ${MIN_PEMAIN}, maksimal ${MAX_PEMAIN} pemain.\n` +
      'Malam: aksi lewat DM ke bot. Siang: voting pakai poll di grup.'
    );
  }

  daftarNama(pemain) {
    return pemain.map((p) => `${p.nomor}. ${p.nama}${p.hidup ? '' : ' ☠️'}`).join('\n');
  }

  async bukaLobi(groupJid, sender, nama) {
    const ada = await this.game(groupJid);
    if (ada) return { ok: false, pesan: '⚠️ Masih ada game berjalan di grup ini. Selesaikan dulu.' };

    const lain = this.gameLain(groupJid);
    if (lain) {
      return { ok: false, pesan: `⚠️ Masih ada game *${lain}* aktif di grup ini. Selesaikan dulu sebelum buka game baru.` };
    }

    const id = await this.ww.game.buat(this.botId, groupJid, sender);
    const pn = await this.pnDari(sender);
    await this.ww.pemain.tambah(id, sender, nama, pn, 1);
    kunci.kunciDb(groupJid, 'Werewolf', this.botId);   // 1 grup = 1 game
    await this.ww.game.ubah(id, { deadline: new Date(Date.now() + MS_LOBI) });

    return {
      ok: true,
      pesan:
        '🐺 *Lobi Werewolf dibuka!*\n\n' +
        `1. ${nama}\n\n` +
        `Ketik .ww join untuk ikut (min ${MIN_PEMAIN}, maks ${MAX_PEMAIN}).\n` +
        'Pembuka lobi bisa mulai dengan .ww mulai.',
    };
  }

  async pnDari(sender) {
    try {
      const { lidToPnAsync } = require('./jid');
      return (await lidToPnAsync(this.klien(), sender)) || null;
    } catch {
      return null;
    }
  }

  async gabung(groupJid, sender, nama) {
    const g = await this.game(groupJid);
    if (!g) return { ok: false, pesan: 'Belum ada lobi. Ketik .ww buka untuk buka lobi.' };
    if (g.status !== 'lobby') return { ok: false, pesan: '⛔ Game sudah jalan, tidak bisa gabung lagi.' };

    const sudah = await this.ww.pemain.satu(g.id, sender);
    if (sudah) return { ok: false, pesan: 'Kamu sudah di daftar, tunggu yang lain.' };

    const jumlah = await this.ww.pemain.jumlah(g.id);
    if (jumlah >= MAX_PEMAIN) return { ok: false, pesan: `⛔ Lobi penuh (${MAX_PEMAIN} pemain).` };

    const pn = await this.pnDari(sender);
    await this.ww.pemain.tambah(g.id, sender, nama, pn, jumlah + 1);
    await this.ww.game.ubah(g.id, { deadline: new Date(Date.now() + MS_LOBI) });   // aktivitas -> umur lobi diperpanjang

    const pemain = await this.pemain(g.id);
    const catatan = pemain.length < MIN_PEMAIN
      ? `\n\nKurang *${MIN_PEMAIN - pemain.length}* pemain lagi untuk mulai.`
      : '\n\nSudah cukup pemain — pembuka lobi bisa .ww mulai.';

    return { ok: true, pesan: '✅ *' + nama + '* ikut bergabung.\n\n' + this.daftarNama(pemain) + catatan };
  }

  async keluar(groupJid, sender) {
    const g = await this.game(groupJid);
    if (!g) return { ok: false, pesan: 'Tidak ada game aktif.' };
    if (g.status !== 'lobby') return { ok: false, pesan: '⛔ Game sudah jalan.' };
    const ada = await this.ww.pemain.satu(g.id, sender);
    if (!ada) return { ok: false, pesan: 'Kamu tidak ada di lobi.' };

    await this.ww.pemain.hapus(g.id, sender);
    const sisa = await this.pemain(g.id);
    for (let i = 0; i < sisa.length; i++) await this.ww.pemain.ubah(g.id, sisa[i].jid, { nomor: i + 1 });

    if (!sisa.length) {
      await this.ww.game.tutup(g.id, null);
      kunci.bukaDb(groupJid, 'Werewolf', this.botId);
      return { ok: true, pesan: '🚪 Lobi kosong, game dibatalkan.' };
    }
    return { ok: true, pesan: '🚪 Keluar dari lobi.\n\n' + this.daftarNama(sisa) };
  }

  async batal(groupJid, sender, isAdmin) {
    const g = await this.game(groupJid);
    if (!g) return { ok: false, pesan: 'Tidak ada game aktif.' };
    if (!isAdmin && g.host_jid !== sender) return { ok: false, pesan: '⛔ Cuma pembuka lobi atau admin grup yang bisa batalin.' };

    await this.ww.aksi.hapusGame(g.id);
    await this.ww.game.tutup(g.id, null);
    kunci.bukaDb(groupJid, 'Werewolf', this.botId);
    return { ok: true, pesan: '🗑️ Game dibatalkan.' };
  }

  async status(groupJid) {
    const g = await this.game(groupJid);
    if (!g) return { ok: false, pesan: 'Tidak ada game aktif. Ketik .ww buka untuk buka lobi.' };

    const pemain = await this.pemain(g.id);
    const sehat = pemain.filter((p) => p.hidup).length;
    const fase = g.status === 'lobby'
      ? 'Lobi'
      : g.status === 'malam' ? `Malam ke-${g.hari}` : `Siang ke-${g.hari}`;
    const sisaDetik = g.deadline ? Math.max(0, Math.round((new Date(g.deadline).getTime() - Date.now()) / 1000)) : null;

    return {
      ok: true,
      pesan:
        `🐺 *Werewolf* — ${fase}\n` +
        `Hidup: *${sehat}* / ${pemain.length}` +
        (sisaDetik !== null ? `\nSisa waktu: *${sisaDetik}s*` : '') +
        '\n\n' + this.daftarNama(pemain),
    };
  }

  // ── mulai & peran ──────────────────────────────────────────────────────────
  async mulai(groupJid, sender, isAdmin) {
    const g = await this.game(groupJid);
    if (!g) return { ok: false, pesan: 'Belum ada lobi. Ketik .ww buka untuk buka lobi.' };
    if (g.status !== 'lobby') return { ok: false, pesan: '⛔ Game sudah jalan.' };
    if (!isAdmin && g.host_jid !== sender) return { ok: false, pesan: '⛔ Cuma pembuka lobi atau admin grup yang bisa mulai.' };

    const pemain = await this.pemain(g.id);
    if (pemain.length < MIN_PEMAIN) {
      return { ok: false, pesan: `⛔ Butuh minimal ${MIN_PEMAIN} pemain. Sekarang ${pemain.length}.` };
    }

    const peran = acak(bagiPeran(pemain.length));
    const urutan = acak(pemain);
    for (let i = 0; i < urutan.length; i++) {
      await this.ww.pemain.ubah(g.id, urutan[i].jid, { peran: peran[i], hidup: 1, cara_mati: null });
    }

    const semua = await this.pemain(g.id);
    const gagal = [];
    for (const p of semua) {
      const teks = this.teksPeran(p.peran);
      const teman = p.peran === 'serigala'
        ? semua.filter((x) => x.peran === 'serigala' && x.jid !== p.jid).map((x) => x.nama)
        : [];
      const terkirim = await this.kirimDm(
        p,
        `🐺 *WEREWOLF — Peranmu: ${teks.nama}* ${teks.emoji}\n\n` +
        teks.cara +
        (teman.length ? `\n\nTeman serigalamu: *${teman.join(', ')}*` : '') +
        `\n\nNomormu di grup: *${p.nomor}*. Jangan bocorkan peranmu.`
      );
      if (!terkirim) gagal.push(p.nama);
    }

    await this.ww.aksi.hapusGame(g.id);
    await this.kirim(groupJid,
      '🎲 *Peran sudah dibagikan lewat DM.*\n\n' +
      'Belum dapat DM? Buka chat pribadi ke bot ini (cek folder *Pesan diminta*).\n' +
      (gagal.length ? `⚠️ Gagal kirim DM ke: ${gagal.join(', ')}\n` : '') +
      '\nGame dimulai...'
    );

    await this.mulaiMalam(g.id);
    return { ok: true, sudahKirimSendiri: true };
  }

  teksPeran(peran) {
    switch (peran) {
      case 'serigala':
        return {
          nama: PERAN.serigala.nama,
          emoji: PERAN.serigala.emoji,
          cara: 'Setiap malam kau memilih satu pemain untuk dibunuh.\nBalas: .ww kill <nomor>\nSiang hari kau berpura-pura jadi warga biasa.',
        };
      case 'peramal':
        return {
          nama: PERAN.peramal.nama,
          emoji: PERAN.peramal.emoji,
          cara: 'Setiap malam kau bisa melihat peran satu pemain.\nBalas: .ww cek <nomor>\nGunakan hasilnya untuk meyakinkan warga.',
        };
      case 'dokter':
        return {
          nama: PERAN.dokter.nama,
          emoji: PERAN.dokter.emoji,
          cara: 'Setiap malam kau melindungi satu pemain dari serigala.\nBalas: .ww obat <nomor>\nBoleh melindungi diri sendiri.',
        };
      default:
        return {
          nama: PERAN.warga.nama,
          emoji: PERAN.warga.emoji,
          cara: 'Kau tidak punya aksi malam.\nTugasmu: ikuti diskusi dan pilih dengan benar saat voting siang.',
        };
    }
  }

  // ── malam ──────────────────────────────────────────────────────────────────
  async mulaiMalam(gameId) {
    const g = await this.ww.game.satu(gameId);
    if (!g) return;

    const hari = Number(g.hari || 0) + 1;
    await this.ww.game.ubah(gameId, {
      status: 'malam',
      hari,
      deadline: new Date(Date.now() + MS_MALAM),
      poll_msg_id: null,
    });

    const hidup = (await this.pemain(gameId)).filter((p) => p.hidup);
    const nomorList = this.labelPemain(hidup).join('\n');

    await this.kirim(g.group_jid,
      `🌙 *Malam ke-${hari}*\n\nSemua pemain tertidur...\n` +
      'Serigala, peramal, dan dokter: cek DM kalian.\n' +
      `⏳ ${MS_MALAM / 1000} detik.`
    );

    for (const p of hidup) {
      if (p.peran === 'serigala') {
        await this.kirimDm(p, `🐺 *Malam ke-${hari}* — Serigala\n\nPilih korban:\n${nomorList}\n\nBalas: .ww kill <nomor>`);
      } else if (p.peran === 'peramal') {
        await this.kirimDm(p, `🔮 *Malam ke-${hari}* — Peramal\n\nPilih siapa yang mau dilihat:\n${nomorList}\n\nBalas: .ww cek <nomor>`);
      } else if (p.peran === 'dokter') {
        await this.kirimDm(p, `💉 *Malam ke-${hari}* — Dokter\n\nPilih siapa yang mau dilindungi:\n${nomorList}\n\nBalas: .ww obat <nomor>`);
      }
    }
  }

  /** Aksi malam dari DM. `jenis`: kill | cek | obat. */
  async aksiMalam(sender, jenis, nomor) {
    const gameId = await this.gameDariPemain(sender);
    if (!gameId) return { ok: false, pesan: 'Kamu tidak sedang ikut game Werewolf yang aktif.' };

    const g = await this.ww.game.satu(gameId);
    if (!g || g.status !== 'malam') return { ok: false, pesan: 'Sekarang bukan fase malam.' };

    const aku = await this.cariPemain(g.id, sender);
    if (!aku || !aku.hidup) return { ok: false, pesan: 'Kamu tidak ikut atau sudah mati.' };

    const wajib = { kill: 'serigala', cek: 'peramal', obat: 'dokter' }[jenis];
    if (aku.peran !== wajib) return { ok: false, pesan: 'Aksi itu bukan untuk peranmu.' };

    const pemain = await this.pemain(g.id);
    const target = pemain.find((p) => Number(p.nomor) === Number(nomor));
    if (!target) return { ok: false, pesan: `Nomor ${nomor} tidak ada di daftar.` };
    if (!target.hidup) return { ok: false, pesan: `${target.nama} sudah mati.` };

    await this.ww.aksi.simpan(g.id, g.hari, 'malam', aku.jid, String(nomor));

    if (jenis === 'cek') {
      const peran = PERAN[target.peran] || PERAN.warga;
      return { ok: true, pesan: `🔮 *${target.nama}* adalah *${peran.nama}* ${peran.emoji}` };
    }
    return { ok: true, pesan: `✅ Pilihan diterima: *${target.nama}*` };
  }

  async cariPemain(gameId, sender) {
    const b = bare(sender);
    let p = await this.ww.pemain.cariDiGame(gameId, [sender, b]);
    if (p) return p;
    const pn = await this.pnDari(sender);
    if (pn) p = await this.ww.pemain.cariDiGame(gameId, [pn, bare(pn)]);
    return p || null;
  }

  async gameDariPemain(sender) {
    const daftar = await this.ww.game.semuaAktif();
    for (const g of daftar) {
      if (Number(g.bot_id) !== this.botId) continue;
      if (g.status === 'lobby') continue;
      const p = await this.cariPemain(g.id, sender);
      if (p) return g.id;
    }
    return null;
  }

  async selesaikanMalam(g) {
    const pemain = await this.pemain(g.id);
    const aksi = await this.ww.aksi.daftar(g.id, g.hari, 'malam');

    const suaraSerigala = new Map();
    let simpanNomor = null;

    for (const a of aksi) {
      const pelaku = pemain.find((p) => p.jid === a.pelaku);
      if (!pelaku || !pelaku.hidup) continue;
      if (pelaku.peran === 'serigala') {
        suaraSerigala.set(a.target, (suaraSerigala.get(a.target) || 0) + 1);
      } else if (pelaku.peran === 'dokter') {
        simpanNomor = a.target;
      }
    }

    const hasil = pilihTerbanyak(suaraSerigala);
    const korban = hasil.target !== null ? pemain.find((p) => Number(p.nomor) === Number(hasil.target)) : null;
    const selamat = simpanNomor !== null && korban && Number(simpanNomor) === Number(korban.nomor);

    if (korban && !selamat) {
      await this.ww.pemain.ubah(g.id, korban.jid, { hidup: 0, cara_mati: 'dibunuh serigala' });
    }

    const mati = korban && !selamat ? korban : null;
    const sisaHidup = (await this.pemain(g.id)).filter((p) => p.hidup);

    await this.kirim(g.group_jid,
      `☀️ *Pagi ke-${g.hari}*\n\n` +
      (mati
        ? `💀 *${mati.nama}* ditemukan tewas semalam. Perannya tetap rahasia.`
        : '😮 Tidak ada korban malam ini!') +
      `\n\nSisa pemain hidup: *${sisaHidup.length}*`
    );

    const menang = this.cekMenang(sisaHidup);
    if (menang) return this.selesai(g, menang);
    return this.mulaiSiang(g.id);
  }

  cekMenang(hidup) {
    const serigala = hidup.filter((p) => p.peran === 'serigala').length;
    const warga = hidup.length - serigala;
    if (serigala === 0) return 'warga';
    if (serigala >= warga) return 'serigala';
    return null;
  }

  async selesai(g, pemenang) {
    const pemain = await this.pemain(g.id);
    const judul = pemenang === 'serigala' ? '🐺 *SERIGALA MENANG!*' : '👥 *WARGA MENANG!*';
    const daftar = pemain
      .map((p) => `${PERAN[p.peran]?.emoji || '•'} ${p.nama} — ${PERAN[p.peran]?.nama || p.peran}${p.hidup ? '' : ' ☠️'}`)
      .join('\n');

    // Hadiah kemenangan buat sisi yang menang.
    const pemenangPemain = pemain.filter((p) =>
      pemenang === 'serigala' ? String(p.peran) === 'serigala' : String(p.peran) !== 'serigala'
    );
    const hadiah = await bagiHadiah(this.db, this.botId, pemenangPemain.map((p) => p.jid));
    const petaNama = Object.fromEntries(pemain.map((p) => [String(p.jid), p.nama]));
    const barisHadiah = teksHadiah(hadiah, petaNama);

    await this.ww.game.tutup(g.id, pemenang);
    await this.ww.aksi.hapusGame(g.id);
    kunci.bukaDb(g.group_jid, 'Werewolf', this.botId);
    await this.kirim(g.group_jid,
      `${judul}\n\n*Pembagian peran:*\n${daftar}\n\n` +
      (barisHadiah ? `${barisHadiah}\n\n` : '') +
      'Main lagi: .ww buka',
      barisHadiah ? { mentions: hadiah.map((h) => h.jid) } : undefined
    );
  }

  // ── siang & voting ─────────────────────────────────────────────────────────
  async mulaiSiang(gameId) {
    const g = await this.ww.game.satu(gameId);
    if (!g) return;

    const hidup = (await this.pemain(gameId)).filter((p) => p.hidup);
    const opsi = this.labelPemain(hidup);
    if (!opsi.length) return this.selesai(g, 'warga');

    let hasil;
    try {
      hasil = await this.kirim(g.group_jid, {
        type: 'poll',
        name: `Voting eksekusi — Siang ke-${g.hari}`,
        options: opsi,
        selectableCount: 1,
      });
    } catch (e) {
      this.log('poll gagal', e?.message || e);
      hasil = false;
    }
    if (hasil === false) {
      await this.kirim(g.group_jid, '⚠️ Gagal kirim poll voting. Game dihentikan, maaf.');
      return this.selesai(g, 'warga');
    }

    await this.ww.game.ubah(gameId, {
      status: 'siang',
      poll_msg_id: hasil?.key?.id || hasil?.message?.key?.id || hasil?.messageId || hasil?.id || null,
      deadline: new Date(Date.now() + MS_SIANG),
    });

    await this.kirim(g.group_jid,
      `🗳️ *Voting siang ke-${g.hari}*\n\n` +
      'Pilih siapa yang kalian anggap serigala lewat poll di atas.\n' +
      `⏳ ${MS_SIANG / 1000} detik. Suara pemain mati / penonton tidak dihitung.`
    );
  }

  /** Poll vote masuk. Balikan true kalau suara itu untuk game kita. */
  async suaraPoll(ev) {
    if (ev?.kind !== 'poll_vote') return false;
    const targetId = ev?.targetMessageId || null;
    const grupJid = ev?.key?.remoteJid || null;
    const mentah = ev?.decrypted?.pollVote?.selectedOptions || [];
    const namaOpsi = ev?.decrypted?.selectedOptionNames || [];

    const daftar = await this.ww.game.semuaAktif();
    let g = targetId
      ? daftar.find((x) => Number(x.bot_id) === this.botId && String(x.poll_msg_id) === String(targetId))
      : null;
    // Cadangan: id poll bisa hilang (game lama / kirim balik tanpa id). Satu game per grup, jadi
    // grup + fase siang sudah cukup unik.
    if (!g && grupJid) {
      g = daftar.find((x) =>
        Number(x.bot_id) === this.botId &&
        x.status === 'siang' &&
        !x.poll_msg_id &&
        String(x.group_jid) === String(grupJid)
      );
    }
    this.log('poll_vote target=', targetId, 'grup=', grupJid, 'opsi=', mentah.length,
      'nama=', namaOpsi.join('|') || '-', 'game=', g ? g.id + '/' + g.status : 'tidak cocok');
    if (!g || g.status !== 'siang') return false;

    const hidup = (await this.pemain(g.id)).filter((p) => p.hidup);
    const peta = this.petaOpsi(hidup);

    const nomorList = [];
    for (const b of mentah) {
      const hex = this.keHex(b);
      if (!hex) continue;
      const nomor = peta.get(hex);
      if (nomor) nomorList.push(nomor);
    }
    // Cadangan: kalau library sudah menerjemahkan hash jadi nama opsi, pakai itu.
    if (!nomorList.length) {
      for (const label of namaOpsi) {
        const nomor = nomorDariLabel(label);
        if (nomor) nomorList.push(nomor);
      }
    }
    if (!nomorList.length) {
      this.log('poll_vote: opsi tidak terpetakan', mentah.map((b) => this.keHex(b)).join(','));
      return true;
    }

    const pemilihJid = ev?.key?.participant || ev?.key?.remoteJid || null;
    if (!pemilihJid) return true;

    const pemilih = await this.cariPemain(g.id, pemilihJid);
    if (!pemilih || !pemilih.hidup) {
      this.log('poll_vote: pemilih tidak dikenal', pemilihJid);
      return true;
    }

    await this.ww.aksi.simpan(g.id, g.hari, 'siang', pemilih.jid, String(nomorList[0]));
    return true;
  }

  keHex(b) {
    if (!b) return null;
    if (Buffer.isBuffer(b)) return b.toString('hex');
    if (b instanceof Uint8Array) return Buffer.from(b).toString('hex');
    if (typeof b === 'object') {
      const kunci = Object.keys(b).map(Number).filter((n) => !Number.isNaN(n)).sort((a, c) => a - c);
      if (!kunci.length) return null;
      return Buffer.from(kunci.map((k) => b[k])).toString('hex');
    }
    return null;
  }

  async selesaikanSiang(g) {
    const pemain = await this.pemain(g.id);
    const hidup = pemain.filter((p) => p.hidup);
    const aksi = await this.ww.aksi.daftar(g.id, g.hari, 'siang');

    const suara = new Map();
    for (const a of aksi) {
      const pelaku = pemain.find((p) => p.jid === a.pelaku);
      if (!pelaku || !pelaku.hidup) continue;
      suara.set(String(a.target), (suara.get(String(a.target)) || 0) + 1);
    }

    const hasil = pilihTerbanyak(suara);
    const dieksekusi = hasil.target !== null ? hidup.find((p) => Number(p.nomor) === Number(hasil.target)) : null;

    if (dieksekusi) {
      await this.ww.pemain.ubah(g.id, dieksekusi.jid, { hidup: 0, cara_mati: 'dieksekusi warga' });
    }

    const catatan = hidup
      .filter((p) => suara.get(String(p.nomor)))
      .map((p) => `${p.nama}: ${suara.get(String(p.nomor))}`)
      .join('\n');

    await this.kirim(g.group_jid,
      `🗳️ *Hasil voting siang ke-${g.hari}*\n\n` +
      (catatan ? catatan + '\n\n' : '') +
      (dieksekusi
        ? `⚖️ *${dieksekusi.nama}* dieksekusi warga! Perannya: *${PERAN[dieksekusi.peran]?.nama || '?'}* ${PERAN[dieksekusi.peran]?.emoji || ''}`
        : hasil.seri ? '🤔 Suara seri — tidak ada yang dieksekusi.' : '🤔 Tidak ada suara — tidak ada yang dieksekusi.')
    );

    const sisaHidup = (await this.pemain(g.id)).filter((p) => p.hidup);
    const menang = this.cekMenang(sisaHidup);
    if (menang) return this.selesai(g, menang);
    return this.mulaiMalam(g.id);
  }

  // ── pengawas waktu ─────────────────────────────────────────────────────────
  /** Samakan kunci grup dengan isi DB (dipanggil pengawas tiap 10 detik). */
  async sinkronKunci() {
    const aktif = (await this.ww.game.semuaAktif()).filter((g) => Number(g.bot_id) === this.botId);
    const punya = new Set(aktif.map((g) => String(g.group_jid)));
    for (const jid of punya) kunci.kunciDb(jid, 'Werewolf', this.botId);
    for (const [jid, isi] of kunci.daftarKunciDb()) {
      if (isi.game === 'Werewolf' && isi.botId === this.botId && !punya.has(jid)) {
        kunci.bukaDb(jid, 'Werewolf', this.botId);
      }
    }
  }

  /** Lobi yang tidak ada aktivitas sampai deadline ditutup otomatis. */
  async tutupLobiBasi(g) {
    await this.ww.game.tutup(g.id, null);
    await this.ww.aksi.hapusGame(g.id);
    kunci.bukaDb(g.group_jid, 'Werewolf', this.botId);
    await this.kirim(g.group_jid, '⏳ *Lobi Werewolf kedaluwarsa* (tidak ada aktivitas). Buka lagi: *.ww buka*');
  }

  async prosesTempo() {
    const tempo = await this.ww.game.tempo(this.botId, new Date());
    for (const g of tempo) {
      try {
        if (g.status === 'lobby') await this.tutupLobiBasi(g);
        else if (g.status === 'malam') await this.selesaikanMalam(g);
        else if (g.status === 'siang') await this.selesaikanSiang(g);
      } catch (e) {
        this.log('tempo gagal', `game ${g.id}`, e?.message || e);
      }
    }
  }
}

module.exports = {
  Werewolf,
  // dipakai tes offline
  _internal: { bagiPeran, pilihTerbanyak, hashOpsi, nomorDariLabel, acak, PERAN, MIN_PEMAIN, MAX_PEMAIN, MS_MALAM, MS_SIANG },
};
