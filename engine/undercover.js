'use strict';

/**
 * engine/undercover.js — mesin game Undercover (sipil / undercover / Mr. White).
 *
 * Alur satu babak:
 *   bicara (semua kasih 1 kata petunjuk di grup)
 *     → voting (poll di grup)
 *       → kalau yang keluar Mr. White: fase `tebakan` (dia boleh menebak kata
 *         sipil lewat DM; benar = penyusup menang)
 *         → cek menang, lanjut babak berikutnya kalau belum ada pemenang.
 *
 * Catatan desain:
 *  - Status disimpan di DB (uc_games/uc_players/uc_aksi) supaya restart tidak
 *    menghapus game; fase yang deadline-nya lewat diselesaikan `prosesTempo`.
 *  - Peran + kata dikirim lewat DM. Kalau DM gagal (nomor belum pernah chat
 *    bot), pemain bisa ketik `.uc kartu` di DM untuk minta ulang.
 */

const crypto = require('crypto');

const MIN_PEMAIN = 4;
const MAX_PEMAIN = 12;
const MS_BICARA = 120 * 1000;
const MS_VOTING = 90 * 1000;
const MS_TEBAK = 60 * 1000;

const PERAN = {
  sipil: { emoji: '👤', nama: 'Sipil' },
  uc: { emoji: '🕵️', nama: 'Undercover' },
  white: { emoji: '🤍', nama: 'Mr. White' },
};

/** Pasangan kata: [kata A, kata B]. Urutannya diacak saat pembagian. */
const PASANGAN = [
  ['Kopi', 'Teh'],
  ['Bakso', 'Soto'],
  ['Kucing', 'Anjing'],
  ['Pantai', 'Gunung'],
  ['Buku', 'Koran'],
  ['Sepeda', 'Motor'],
  ['Hujan', 'Gerimis'],
  ['Nasi', 'Bubur'],
  ['Pisang', 'Mangga'],
  ['Dokter', 'Perawat'],
  ['Guru', 'Dosen'],
  ['Kipas', 'AC'],
  ['Sandal', 'Sepatu'],
  ['Pensil', 'Pulpen'],
  ['TikTok', 'Instagram'],
  ['Netflix', 'YouTube'],
  ['Sate', 'Tongseng'],
  ['Es Teh', 'Es Jeruk'],
  ['Sawah', 'Kebun'],
  ['Kereta', 'Bus'],
  ['Pesawat', 'Helikopter'],
  ['Bulan', 'Bintang'],
  ['Martabak', 'Pizza'],
  ['Sambal', 'Kecap'],
  ['Bantal', 'Guling'],
  ['Selimut', 'Jaket'],
  ['Cermin', 'Kaca'],
  ['Pasar', 'Mal'],
  ['Warung', 'Kafe'],
  ['Dompet', 'Tas'],
  ['Kursi', 'Sofa'],
  ['Sapu', 'Pel'],
  ['Ikan', 'Udang'],
  ['Ayam', 'Bebek'],
  ['Baju', 'Kemeja'],
  ['Sepak Bola', 'Basket'],
  ['Gunting', 'Pisau'],
  ['Obat', 'Vitamin'],
  ['Kamera', 'HP'],
  ['Payung', 'Jas Hujan'],
];

const bare = (j) => String(j || '').split('@')[0].split(':')[0];

function hashOpsi(teks) {
  return crypto.createHash('sha256').update(String(teks)).digest('hex');
}

function acak(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** "3. Budi" -> 3. */
function nomorDariLabel(label) {
  const m = String(label || '').match(/^\s*(\d{1,2})\s*[.)]/);
  return m ? Number(m[1]) : null;
}

/**
 * Susunan peran untuk n pemain.
 *   4–5  : 1 undercover
 *   6–8  : 1 undercover + 1 Mr. White
 *   9–11 : 2 undercover + 1 Mr. White
 *   12+  : 3 undercover + 1 Mr. White
 * Mr. White hanya masuk kalau diaktifkan untuk grup itu.
 */
function bagiPeran(n, whiteAktif) {
  const uc = n <= 8 ? 1 : n <= 11 ? 2 : 3;
  const white = whiteAktif && n >= 6 ? 1 : 0;
  const sipil = Math.max(0, n - uc - white);
  const daftar = [];
  for (let i = 0; i < uc; i++) daftar.push('uc');
  for (let i = 0; i < white; i++) daftar.push('white');
  for (let i = 0; i < sipil; i++) daftar.push('sipil');
  return daftar;
}

/** Suara terbanyak; seri dikembalikan `seri: true`. */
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

const normalKata = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function jarakEdit(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** Tebakan dianggap benar kalau sama (abaikan spasi/tanda baca) atau beda 1 huruf. */
function tebakanBenar(tebakan, kunci) {
  const a = normalKata(tebakan);
  const b = normalKata(kunci);
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.length >= 4 && Math.abs(a.length - b.length) <= 1 && jarakEdit(a, b) <= 1) return true;
  return false;
}

class Undercover {
  constructor({ db, botId, log, client }) {
    this.db = db;
    this.botId = Number(botId);
    this.log = log || (() => {});
    this._klien = client || null;
  }

  /**
   * Store dibaca ulang tiap akses (lihat catatan Werewolf: saat boot,
   * require bisa berada di tengah siklus sehingga db.undercover kosong sesaat).
   */
  get uc() {
    if (this.db && this.db.undercover) return this.db.undercover;
    if (!this._dbCache || !this._dbCache.undercover) {
      this._dbCache = require('./store').db;
    }
    return this._dbCache.undercover;
  }

  // ── util ───────────────────────────────────────────────────────────────────
  /** Klien dibaca ulang tiap kirim: setelah reconnect objeknya berganti. */
  klien() {
    if (this._klien) return this._klien;
    const { getClient } = require('./runtime');
    return getClient(this.botId) || getClient(String(this.botId)) || null;
  }

  async kirim(jid, isi) {
    const c = this.klien();
    if (!c) { this.log('klien belum siap', jid); return false; }
    try {
      const hasil = await c.message.send(jid, isi);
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

    // Sebagian akun menolak kiriman ke nomornya (nomor tidak dibagikan);
    // alamat sah untuk mereka adalah LID. Cari padanannya di buku kontak.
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

  /** hash sha256(label) -> nomor. Label harus persis sama dengan opsi poll. */
  petaOpsi(pemain) {
    const peta = new Map();
    for (const label of this.labelPemain(pemain)) peta.set(hashOpsi(label), nomorDariLabel(label));
    return peta;
  }

  keHex(b) {
    if (!b) return null;
    if (typeof b === 'string') return /^[0-9a-f]{64}$/i.test(b) ? b.toLowerCase() : null;
    if (Buffer.isBuffer(b)) return b.toString('hex');
    if (b instanceof Uint8Array) return Buffer.from(b).toString('hex');
    if (typeof b === 'object') {
      const kunci = Object.keys(b).map(Number).filter((n) => !Number.isNaN(n)).sort((a, c) => a - c);
      if (!kunci.length) return null;
      return Buffer.from(kunci.map((k) => b[k])).toString('hex');
    }
    return null;
  }

  pnDari(sender) {
    const s = String(sender || '');
    return s.endsWith('@s.whatsapp.net') ? s : null;
  }

  /** Cari baris pemain dari jid apa pun (LID / PN / nomor polos). */
  async cariPemain(gameId, jidMentah) {
    const mentah = String(jidMentah || '');
    const nomor = bare(mentah);
    const kandidat = [mentah];
    if (nomor) {
      kandidat.push(nomor, `${nomor}@s.whatsapp.net`);
      try {
        const rec = await this.klien()?.stores?.contacts?.getByPhoneNumber?.(nomor);
        if (rec?.jid) kandidat.push(rec.jid);
        if (rec?.lid) kandidat.push(rec.lid);
      } catch { /* tanpa kontak -> pakai kandidat yang ada */ }
    }
    const unik = [...new Set(kandidat.filter(Boolean))];
    return this.uc.pemain.cariDiGame(gameId, unik);
  }

  async game(groupJid) {
    return this.uc.game.aktif(this.botId, groupJid);
  }

  async pemain(gameId) {
    return this.uc.pemain.daftar(gameId);
  }

  // ── info & daftar ──────────────────────────────────────────────────────────
  info() {
    return (
      '🕵️ *UNDERCOVER*\n\n' +
      '*Peran:*\n' +
      '👤 Sipil — dapat satu kata, cari penyusup\n' +
      '🕵️ Undercover — kata beda tipis, harus nyamar\n' +
      '🤍 Mr. White — tidak dapat kata, harus ngarang & nebak\n\n' +
      '*Cara main:*\n' +
      '• .uc buka — buka lobi di grup\n' +
      '• .uc join — ikut masuk lobi\n' +
      '• .uc keluar — batal ikut\n' +
      '• .uc mulai — mulai game (host / admin)\n' +
      '• .uc vote <nomor> — cadangan voting kalau poll gagal\n' +
      '• .uc kartu — kirim ulang kartu peranmu (lewat DM)\n' +
      '• .uc tebak <kata> — tebakan Mr. White (lewat DM)\n' +
      '• .uc white on/off — nyalakan/matikan Mr. White di grup ini\n' +
      '• .uc status — lihat fase & pemain\n' +
      '• .uc batal — batalkan game (host / admin)\n\n' +
      `Pemain ${MIN_PEMAIN}–${MAX_PEMAIN} orang. ` +
      `Bicara ${MS_BICARA / 1000}s, voting ${MS_VOTING / 1000}s.`
    );
  }

  daftarNama(pemain) {
    return pemain.map((p) => `${p.nomor}. ${p.nama}${p.hidup ? '' : ' ☠️'}`).join('\n');
  }

  async bukaLobi(groupJid, sender, nama) {
    const ada = await this.game(groupJid);
    if (ada) return { pesan: '⚠️ Masih ada game berjalan di grup ini. Selesaikan dulu.' };

    const whiteAktif = await this.uc.setting.white(this.botId, groupJid);
    const id = await this.uc.game.buat(this.botId, groupJid, sender, whiteAktif);
    await this.uc.pemain.tambah(id, sender, nama, this.pnDari(sender), 1);

    return {
      pesan:
        '🕵️ *LOBI UNDERCOVER DIBUKA*\n\n' +
        `1. ${nama} (host)\n\n` +
        `Ketik *.uc join* buat ikut. Minimal ${MIN_PEMAIN} orang.\n` +
        'Host ketik *.uc mulai* kalau sudah cukup.\n' +
        `Mr. White: ${whiteAktif ? 'aktif (mulai 6 pemain)' : 'nonaktif'}`,
    };
  }

  async gabung(groupJid, sender, nama) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: 'Belum ada lobi. Ketik .uc buka dulu.' };
    if (g.status !== 'lobby') return { pesan: '⚠️ Game sudah jalan, tidak bisa join lagi.' };

    const ada = await this.uc.pemain.satu(g.id, sender);
    if (ada) return { pesan: `Kamu sudah ikut sebagai *${ada.nomor}. ${ada.nama}*.` };

    const n = await this.uc.pemain.jumlah(g.id);
    if (n >= MAX_PEMAIN) return { pesan: `⚠️ Lobi penuh (maks ${MAX_PEMAIN} pemain).` };

    await this.uc.pemain.tambah(g.id, sender, nama, this.pnDari(sender), n + 1);
    const pemain = await this.pemain(g.id);
    return {
      pesan:
        `✅ *${nama}* ikut (${pemain.length} orang).\n\n` +
        this.daftarNama(pemain) +
        `\n\nSiap? Host ketik *.uc mulai*.`,
    };
  }

  async keluar(groupJid, sender) {
    const g = await this.game(groupJid);
    if (!g || g.status !== 'lobby') return { pesan: 'Tidak ada lobi yang bisa ditinggal.' };
    const p = await this.uc.pemain.satu(g.id, sender);
    if (!p) return { pesan: 'Kamu tidak ikut lobi ini.' };

    await this.uc.pemain.hapus(g.id, sender);
    if (String(p.jid) === String(g.host_jid)) {
      await this.uc.game.tutup(g.id, null);
      return { pesan: '🚪 Host keluar, lobi dibatalkan. Buka lagi dengan .uc buka.' };
    }

    // Rapikan nomor urut supaya tidak bolong.
    const sisa = await this.pemain(g.id);
    for (let i = 0; i < sisa.length; i++) {
      if (Number(sisa[i].nomor) !== i + 1) await this.uc.pemain.ubah(g.id, sisa[i].jid, { nomor: i + 1 });
    }
    return { pesan: `🚪 *${p.nama}* keluar.\n\n` + this.daftarNama(await this.pemain(g.id)) };
  }

  // ── mulai & pembagian peran ───────────────────────────────────────────────
  async mulai(groupJid, sender, isAdmin) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: 'Belum ada lobi. Ketik .uc buka dulu.' };
    if (g.status !== 'lobby') return { pesan: '⚠️ Game sudah jalan.' };
    if (String(g.host_jid) !== String(sender) && !isAdmin) {
      return { pesan: 'Hanya host atau admin grup yang bisa memulai.' };
    }

    const pemain = await this.pemain(g.id);
    if (pemain.length < MIN_PEMAIN) {
      return { pesan: `⚠️ Kurang pemain: ${pemain.length}/${MIN_PEMAIN} minimal.` };
    }

    const whiteAktif = !!g.white_aktif;
    const peran = acak(bagiPeran(pemain.length, whiteAktif));

    const [kataA, kataB] = PASANGAN[Math.floor(Math.random() * PASANGAN.length)];
    const tukar = Math.random() < 0.5;
    const kataSipil = tukar ? kataB : kataA;
    const kataUc = tukar ? kataA : kataB;

    await this.uc.game.ubah(g.id, {
      status: 'bicara',
      babak: 1,
      kata_sipil: kataSipil,
      kata_uc: kataUc,
      deadline: new Date(Date.now() + MS_BICARA),
      poll_msg_id: null,
      tersangka_jid: null,
    });

    const gagalDm = [];
    for (let i = 0; i < pemain.length; i++) {
      const p = pemain[i];
      const r = peran[i];
      await this.uc.pemain.ubah(g.id, p.jid, { peran: r, hidup: 1, cara_mati: null });
      const kartu = this.kartuPeran(r, kataSipil, kataUc, 1);
      if (!(await this.kirimDm({ ...p, peran: r }, kartu))) gagalDm.push(p.nama);
    }

    return {
      pesan:
        `🕵️ *UNDERCOVER — BABAK 1*\n\n` +
        `Pemain (${pemain.length}):\n${this.daftarNama(pemain)}\n\n` +
        `Peran & kata sudah dikirim lewat *DM bot*. ` +
        `Jangan sebut katamu di grup.\n\n` +
        `🗣️ Giliran bicara: tiap pemain kirim *1 kata petunjuk* di grup, ` +
        `tidak boleh menyebut kata aslinya.\n⏳ ${MS_BICARA / 1000} detik, lalu voting.\n` +
        (gagalDm.length
          ? `\n⚠️ DM gagal ke: ${gagalDm.join(', ')}. ` +
            'Buka chat pribadi ke bot ini lalu ketik *.uc kartu*.'
          : ''),
    };
  }

  kartuPeran(peran, kataSipil, kataUc, babak) {
    if (peran === 'white') {
      return (
        `🕵️ *UNDERCOVER — Babak ${babak}*\n\n` +
        'Peran kamu: *Mr. White* 🤍\n\n' +
        'Kamu *tidak dapat kata*. Dengar petunjuk orang lain di grup, ' +
        'tebak kata mereka, dan jangan sampai kelihatan ngarang.\n\n' +
        'Kalau nanti kamu tereliminasi, kamu dapat satu kesempatan menebak ' +
        'kata sipil: balas *.uc tebak <kata>* di chat ini.'
      );
    }
    if (peran === 'uc') {
      return (
        `🕵️ *UNDERCOVER — Babak ${babak}*\n\n` +
        'Peran kamu: *Undercover* 🕵️\n' +
        `Kata kamu: *${kataUc}*\n\n` +
        'Kata kamu beda tipis dari kata mayoritas. Nyamar, jangan mencolok.'
      );
    }
    return (
      `🕵️ *UNDERCOVER — Babak ${babak}*\n\n` +
      'Peran kamu: *Sipil* 👤\n' +
      `Kata kamu: *${kataSipil}*\n\n` +
      'Cari siapa yang katanya beda dari kamu.'
    );
  }

  /** Kirim ulang kartu peran ke pemain yang minta (lewat DM). */
  async kartu(jid) {
    const g = await this.gameDariPemain(jid);
    if (!g) return { pesan: 'Kamu tidak sedang ikut game Undercover.' };
    if (!g.kata_sipil) return { pesan: 'Game belum mulai, belum ada kartu peran.' };

    const p = await this.cariPemain(g.id, jid);
    if (!p) return { pesan: 'Kamu tidak sedang ikut game Undercover.' };
    return { pesan: this.kartuPeran(p.peran, g.kata_sipil, g.kata_uc, g.babak) };
  }

  async gameDariPemain(jid) {
    const daftar = await this.uc.game.semuaAktif();
    for (const g of daftar) {
      if (Number(g.bot_id) !== this.botId) continue;
      const p = await this.cariPemain(g.id, jid);
      if (p) return g;
    }
    return null;
  }

  // ── fase bicara → voting ──────────────────────────────────────────────────
  async mulaiVoting(gameId) {
    const g = await this.uc.game.satu(gameId);
    if (!g || g.status !== 'bicara') return;

    const hidup = (await this.pemain(gameId)).filter((p) => p.hidup);
    if (hidup.length < 2) return this.selesaikanDiam(g);

    const opsi = this.labelPemain(hidup);
    let hasil;
    try {
      hasil = await this.kirim(g.group_jid, {
        type: 'poll',
        name: `Voting Undercover — Babak ${g.babak}`,
        options: opsi,
        selectableCount: 1,
      });
    } catch (e) {
      this.log('poll gagal', e?.message || e);
      hasil = false;
    }

    if (hasil === false) {
      await this.uc.game.ubah(gameId, {
        status: 'voting',
        poll_msg_id: null,
        deadline: new Date(Date.now() + MS_VOTING),
      });
      return this.kirim(g.group_jid,
        '⚠️ Poll gagal dikirim. Voting manual: ketik *.uc vote <nomor>* di grup.\n' +
        `⏳ ${MS_VOTING / 1000} detik.`
      );
    }

    await this.uc.game.ubah(gameId, {
      status: 'voting',
      poll_msg_id: hasil?.key?.id || hasil?.message?.key?.id || hasil?.messageId || hasil?.id || null,
      deadline: new Date(Date.now() + MS_VOTING),
    });

    await this.kirim(g.group_jid,
      `🗳️ *Voting babak ${g.babak}*\n\n` +
      'Pilih siapa yang kalian anggap penyusup lewat poll di atas.\n' +
      `⏳ ${MS_VOTING / 1000} detik. Pemain mati tidak dihitung.`
    );
  }

  /** Satu suara manual (cadangan poll). */
  async vote(groupJid, jid, nomor) {
    const g = await this.game(groupJid);
    if (!g || g.status !== 'voting') return { pesan: 'Sekarang bukan fase voting.' };
    const p = await this.cariPemain(g.id, jid);
    if (!p || !p.hidup) return { pesan: 'Hanya pemain yang masih hidup yang bisa vote.' };

    const target = Number(nomor);
    const hidup = (await this.pemain(g.id)).filter((x) => x.hidup);
    const korban = hidup.find((x) => Number(x.nomor) === target);
    if (!korban) return { pesan: 'Nomor itu tidak ada di daftar pemain hidup.' };
    if (String(korban.jid) === String(p.jid)) return { pesan: 'Tidak bisa vote diri sendiri.' };

    await this.uc.aksi.simpan(g.id, g.babak, 'voting', p.jid, String(target));
    return { pesan: `✅ Suara *${p.nama}* → ${korban.nama}. (bisa diubah sebelum waktu habis)` };
  }

  /** Poll vote masuk. Balikan true kalau suara itu untuk game kita. */
  async suaraPoll(ev) {
    if (ev?.kind !== 'poll_vote') return false;
    const targetId = ev?.targetMessageId || null;
    const grupJid = ev?.key?.remoteJid || null;
    const mentah = ev?.decrypted?.pollVote?.selectedOptions || [];
    const namaOpsi = ev?.decrypted?.selectedOptionNames || [];

    const daftar = await this.uc.game.semuaAktif();
    let g = targetId
      ? daftar.find((x) => Number(x.bot_id) === this.botId && String(x.poll_msg_id) === String(targetId))
      : null;
    if (!g && grupJid) {
      g = daftar.find((x) =>
        Number(x.bot_id) === this.botId &&
        x.status === 'voting' &&
        !x.poll_msg_id &&
        String(x.group_jid) === String(grupJid)
      );
    }
    if (!g || g.status !== 'voting') return false;

    const hidup = (await this.pemain(g.id)).filter((p) => p.hidup);
    const peta = this.petaOpsi(hidup);

    const nomorList = [];
    for (const b of mentah) {
      const hex = this.keHex(b);
      if (!hex) continue;
      const nomor = peta.get(hex);
      if (nomor) nomorList.push(nomor);
    }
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

    await this.uc.aksi.simpan(g.id, g.babak, 'voting', pemilih.jid, String(nomorList[0]));
    return true;
  }

  // ── hasil voting ──────────────────────────────────────────────────────────
  async selesaikanVoting(g) {
    const pemain = await this.pemain(g.id);
    const hidup = pemain.filter((p) => p.hidup);
    const aksi = await this.uc.aksi.daftar(g.id, g.babak, 'voting');

    const suara = new Map();
    for (const a of aksi) {
      const pelaku = pemain.find((p) => String(p.jid) === String(a.pelaku));
      if (!pelaku || !pelaku.hidup) continue;
      suara.set(String(a.target), (suara.get(String(a.target)) || 0) + 1);
    }

    const hasil = pilihTerbanyak(suara);
    const keluar = hasil.target !== null
      ? hidup.find((p) => Number(p.nomor) === Number(hasil.target))
      : null;

    const catatan = hidup
      .filter((p) => suara.get(String(p.nomor)))
      .map((p) => `${p.nama}: ${suara.get(String(p.nomor))}`)
      .join('\n');

    if (!keluar) {
      await this.kirim(g.group_jid,
        `🗳️ *Hasil voting babak ${g.babak}*\n\n` +
        (catatan ? catatan + '\n\n' : '') +
        (hasil.seri ? '🤔 Suara seri — tidak ada yang keluar.' : '🤔 Tidak ada suara — tidak ada yang keluar.') +
        '\n\nLanjut babak berikutnya.'
      );
      return this.mulaiBicara(g.id, g.babak + 1);
    }

    await this.uc.pemain.ubah(g.id, keluar.jid, { hidup: 0, cara_mati: 'divote' });
    const info = PERAN[keluar.peran] || { emoji: '', nama: '?' };

    await this.kirim(g.group_jid,
      `🗳️ *Hasil voting babak ${g.babak}*\n\n` +
      (catatan ? catatan + '\n\n' : '') +
      `⚖️ *${keluar.nama}* keluar. Perannya: *${info.nama}* ${info.emoji}`
    );

    if (keluar.peran === 'white') {
      return this.mulaiTebakan(g.id, keluar);
    }

    const sisa = (await this.pemain(g.id)).filter((p) => p.hidup);
    const menang = this.cekMenang(sisa);
    if (menang) return this.selesai(g.id, menang);
    return this.mulaiBicara(g.id, g.babak + 1);
  }

  // ── Mr. White menebak ─────────────────────────────────────────────────────
  async mulaiTebakan(gameId, white) {
    const g = await this.uc.game.satu(gameId);
    if (!g) return;

    await this.uc.game.ubah(gameId, {
      status: 'tebakan',
      tersangka_jid: white.jid,
      deadline: new Date(Date.now() + MS_TEBAK),
    });

    const terkirim = await this.kirimDm(white,
      `🤍 *Mr. White tereliminasi!*\n\n` +
      'Kamu dapat satu kesempatan menebak *kata sipil*.\n' +
      'Balas di chat ini: *.uc tebak <kata>*\n\n' +
      `⏳ ${MS_TEBAK / 1000} detik.`
    );

    await this.kirim(g.group_jid,
      `🤍 *${white.nama}* Mr. White! Dia dapat satu kesempatan menebak kata sipil.\n` +
      `⏳ ${MS_TEBAK / 1000} detik.` +
      (terkirim ? '' : `\n⚠️ DM gagal — ${white.nama} buka chat pribadi ke bot lalu kirim .uc tebak <kata>.`)
    );
  }

  /** Tebakan Mr. White (lewat DM). */
  async tebak(jid, teks) {
    const g = await this.gameDariPemain(jid);
    if (!g || g.status !== 'tebakan') return { pesan: 'Sekarang tidak ada kesempatan menebak.' };

    const p = await this.cariPemain(g.id, jid);
    if (!p || String(p.jid) !== String(g.tersangka_jid)) {
      return { pesan: 'Hanya Mr. White yang sedang tereliminasi yang bisa menebak.' };
    }
    const kata = String(teks || '').trim();
    if (!kata) return { pesan: 'Format: .uc tebak <kata>' };

    await this.uc.aksi.simpan(g.id, g.babak, 'tebak', p.jid, kata);
    return this.selesaikanTebakan(await this.uc.game.satu(g.id));
  }

  async selesaikanTebakan(g) {
    if (!g || g.status !== 'tebakan') return { pesan: '' };
    const pemain = await this.pemain(g.id);
    const white = pemain.find((p) => String(p.jid) === String(g.tersangka_jid));
    if (!white) return this.selesai(g.id, 'sipil');

    const aksi = await this.uc.aksi.daftar(g.id, g.babak, 'tebak');
    const tebakan = aksi.find((a) => String(a.pelaku) === String(white.jid));
    const benar = tebakan && tebakanBenar(tebakan.target, g.kata_sipil);

    if (benar) {
      await this.kirim(g.group_jid,
        `🤍 *${white.nama}* menebak: *${tebakan.target}*\n` +
        `✅ Benar! Kata sipilnya memang *${g.kata_sipil}*.`
      );
      await this.selesai(g.id, 'penyusup');
      return { pesan: '' };
    }

    await this.kirim(g.group_jid,
      `🤍 *${white.nama}* ` +
      (tebakan ? `menebak *${tebakan.target}* — salah.` : 'tidak menebak.') +
      '\nDia keluar permanen.'
    );

    const sisa = (await this.pemain(g.id)).filter((p) => p.hidup);
    const menang = this.cekMenang(sisa);
    if (menang) return this.selesai(g.id, menang);
    return this.mulaiBicara(g.id, g.babak + 1);
  }

  // ── fase bicara ───────────────────────────────────────────────────────────
  async mulaiBicara(gameId, babak) {
    const g = await this.uc.game.satu(gameId);
    if (!g) return;

    await this.uc.game.ubah(gameId, {
      status: 'bicara',
      babak,
      deadline: new Date(Date.now() + MS_BICARA),
      poll_msg_id: null,
    });

    const hidup = (await this.pemain(gameId)).filter((p) => p.hidup);
    await this.kirim(g.group_jid,
      `🗣️ *Babak ${babak} — giliran bicara*\n\n` +
      `Sisa ${hidup.length} pemain:\n${this.daftarNama(hidup)}\n\n` +
      'Masing-masing kirim *1 kata petunjuk* di grup. Jangan sebut kata aslinya.\n' +
      `⏳ ${MS_BICARA / 1000} detik, lalu voting.`
    );
  }

  // ── menang / selesai / batal ──────────────────────────────────────────────
  /** 'sipil' | 'penyusup' | null */
  cekMenang(hidup) {
    const penyusup = hidup.filter((p) => p.peran === 'uc' || p.peran === 'white').length;
    const sipil = hidup.filter((p) => p.peran === 'sipil').length;
    if (penyusup === 0) return 'sipil';
    if (penyusup >= sipil) return 'penyusup';
    return null;
  }

  async selesai(gameId, pemenang) {
    const g = await this.uc.game.satu(gameId);
    if (!g || g.status === 'selesai') return;

    const pemain = await this.pemain(gameId);
    const baris = pemain
      .map((p) => `${p.nomor}. ${p.nama} — ${PERAN[p.peran]?.nama || '?'} ${PERAN[p.peran]?.emoji || ''}${p.hidup ? '' : ' ☠️'}`)
      .join('\n');

    await this.uc.game.tutup(gameId, pemenang);
    await this.uc.aksi.hapusGame(gameId);

    const judul = pemenang === 'sipil'
      ? '🎉 *SIPIL MENANG!* Semua penyusup tumbang.'
      : pemenang === 'penyusup'
        ? '🕵️ *PENYUSUP MENANG!* Mereka menguasai grup.'
        : '🛑 *Game dibatalkan.*';

    await this.kirim(g.group_jid,
      `${judul}\n\n` +
      `Kata sipil: *${g.kata_sipil || '?'}*\nKata undercover: *${g.kata_uc || '?'}*\n\n` +
      `*Peran semua pemain:*\n${baris}\n\nMain lagi: .uc buka`
    );
  }

  async selesaikanDiam(g) {
    const pemain = await this.pemain(g.id);
    const menang = this.cekMenang(pemain.filter((p) => p.hidup));
    return this.selesai(g.id, menang || 'penyusup');
  }

  async batal(groupJid, sender, isAdmin, alasan) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: 'Tidak ada game Undercover di grup ini.' };
    if (String(g.host_jid) !== String(sender) && !isAdmin) {
      return { pesan: 'Hanya host atau admin grup yang bisa membatalkan.' };
    }
    await this.uc.game.tutup(g.id, null);
    await this.uc.aksi.hapusGame(g.id);
    return { pesan: `🛑 Game Undercover dibatalkan${alasan ? ` (${alasan})` : ''}.` };
  }

  async status(groupJid) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: 'Tidak ada game Undercover di grup ini. Buka dengan .uc buka.' };

    const pemain = await this.pemain(g.id);
    const fase = {
      lobby: 'lobby (nunggu pemain)',
      bicara: `bicara babak ${g.babak}`,
      voting: `voting babak ${g.babak}`,
      tebakan: `Mr. White menebak (babak ${g.babak})`,
    }[g.status] || g.status;

    const sisaDetik = g.deadline
      ? Math.max(0, Math.round((new Date(g.deadline).getTime() - Date.now()) / 1000))
      : null;

    return {
      pesan:
        `🕵️ *UNDERCOVER — ${fase}*\n\n` +
        `Pemain (${pemain.length}):\n${this.daftarNama(pemain)}` +
        (g.status === 'lobby' ? '' : `\n\nSisa hidup: ${pemain.filter((p) => p.hidup).length}`) +
        (sisaDetik !== null ? `\n⏳ ${sisaDetik} detik lagi` : '') +
        (g.status === 'lobby' ? '\n\nHost: ketik .uc mulai kalau sudah cukup.' : ''),
    };
  }

  // ── pengawas waktu ───────────────────────────────────────────────────────
  async prosesTempo() {
    const tempo = await this.uc.game.tempo(this.botId, new Date());
    for (const g of tempo) {
      try {
        if (g.status === 'bicara') await this.mulaiVoting(g.id);
        else if (g.status === 'voting') await this.selesaikanVoting(g);
        else if (g.status === 'tebakan') await this.selesaikanTebakan(await this.uc.game.satu(g.id));
      } catch (e) {
        this.log('tempo gagal', `game ${g.id}`, e?.message || e);
      }
    }
  }
}

module.exports = {
  Undercover,
  // dipakai tes offline
  _internal: {
    bagiPeran, pilihTerbanyak, hashOpsi, nomorDariLabel, acak,
    normalKata, jarakEdit, tebakanBenar, PERAN, PASANGAN,
    MIN_PEMAIN, MAX_PEMAIN, MS_BICARA, MS_VOTING, MS_TEBAK,
  },
};
