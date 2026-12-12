'use strict';

/**
 * engine/poker.js — poker 5-kartu (draw poker) untuk grup, dibuka ADMIN.
 *
 * Aturan versi bot (sederhana & tanpa transfer uang antar pemain):
 *   1. Admin buka meja → pemain join → mulai
 *   2. Tiap pemain dapat 5 kartu lewat DM
 *   3. Satu kali tukar: `.poker tukar 1 3 5` atau `.poker simpan`
 *   4. Showdown otomatis: kombinasi terbaik menang, hadiah dari kas bot
 *      (money + XP lewat engine/hadiah), bukan taruhan antar pemain.
 *
 * Hadiah house dipakai supaya tidak ada operasi "pindah saldo" antar pemain.
 */

const kunci = require('./gameStore');
const { bagiHadiah, teksHadiah } = require('./hadiah');

const SUIT = ['♠', '♥', '♦', '♣'];
const NAMA_NILAI = { 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const MIN_PEMAIN = 2;
const MAX_PEMAIN = 6;
const DURASI_LOBI = 5 * 60 * 1000;
const DURASI_TUKAR = 120 * 1000;

const digit = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');

function acak(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const teksKartu = (c) => `${NAMA_NILAI[c.r]}${c.s}`;

/**
 * Nilai satu tangan 5 kartu.
 * Balikin { kat, nama, tie } — `tie` dibandingkan dari depan.
 */
function evaluasi(kartu) {
  const nilai = kartu.map((c) => c.r).sort((a, b) => b - a);
  const warna = kartu.map((c) => c.s);
  const flush = warna.every((s) => s === warna[0]);

  const uniq = [...new Set(nilai)];
  let straight = false;
  let tinggi = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) { straight = true; tinggi = uniq[0]; }
    else if (uniq[0] === 14 && uniq[1] === 5) { straight = true; tinggi = 5; } // A-2-3-4-5
  }

  const hitung = new Map();
  for (const v of nilai) hitung.set(v, (hitung.get(v) || 0) + 1);
  const grup = [...hitung.entries()].sort((a, b) => (b[1] - a[1]) || (b[0] - a[0]));
  const pola = grup.map((g) => g[1]);

  if (straight && flush) return { kat: 8, nama: tinggi === 14 ? 'ROYAL FLUSH' : 'STRAIGHT FLUSH', tie: [8, tinggi] };
  if (pola[0] === 4) return { kat: 7, nama: 'FOUR OF A KIND', tie: [7, grup[0][0], grup[1][0]] };
  if (pola[0] === 3 && pola[1] === 2) return { kat: 6, nama: 'FULL HOUSE', tie: [6, grup[0][0], grup[1][0]] };
  if (flush) return { kat: 5, nama: 'FLUSH', tie: [5, ...nilai] };
  if (straight) return { kat: 4, nama: 'STRAIGHT', tie: [4, tinggi] };
  if (pola[0] === 3) return { kat: 3, nama: 'THREE OF A KIND', tie: [3, grup[0][0], ...grup.slice(1).map((g) => g[0])] };
  if (pola[0] === 2 && pola[1] === 2) {
    return { kat: 2, nama: 'TWO PAIR', tie: [2, grup[0][0], grup[1][0], grup[2][0]] };
  }
  if (pola[0] === 2) return { kat: 1, nama: 'ONE PAIR', tie: [1, grup[0][0], ...grup.slice(1).map((g) => g[0])] };
  return { kat: 0, nama: 'HIGH CARD', tie: [0, ...nilai] };
}

function bandingkan(a, b) {
  const ta = a.tie, tb = b.tie;
  for (let i = 0; i < Math.max(ta.length, tb.length); i++) {
    const x = ta[i] === undefined ? -1 : ta[i];
    const y = tb[i] === undefined ? -1 : tb[i];
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

class Poker {
  constructor({ db, botId, log, client } = {}) {
    this.db = db;
    this.botId = Number(botId) || 0;
    this.log = log || (() => {});
    this._klien = client || null;
    this.games = new Map();
    this._pengawas = setInterval(() => { this._cekTempo().catch(() => {}); }, 5000);
    this._pengawas.unref?.();
  }

  klien() {
    if (this._klien) return this._klien;
    const { getClient } = require('./runtime');
    return getClient(this.botId) || getClient(String(this.botId)) || null;
  }

  async kirim(jid, isi, opsi) {
    const c = this.klien();
    if (!c) return false;
    try {
      const r = opsi ? await c.message.send(jid, isi, opsi) : await c.message.send(jid, isi);
      return r === undefined || r === null ? true : r;
    } catch (e) { this.log('kirim gagal', e?.message || e); return false; }
  }

  async kandidatDm(p) {
    const out = [];
    const tambah = (x) => { const s = x ? String(x) : ''; if (s && !out.includes(s)) out.push(s); };
    tambah(p.pn); tambah(p.jid);
    try {
      const toko = this.klien()?.stores?.contacts;
      for (const n of [p.pn, p.jid]) {
        if (!n) continue;
        const rec = await toko?.getByPhoneNumber?.(String(n));
        tambah(rec?.jid || rec?.lid);
      }
    } catch { /* pakai kandidat yang ada */ }
    return out;
  }

  async kirimDm(p, teks) {
    for (const k of await this.kandidatDm(p)) if (await this.kirim(k, teks)) return true;
    this.log('dm gagal', p.pn || p.jid);
    return false;
  }

  game(jid) {
    const g = this.games.get(String(jid));
    return g && g.fase !== 'selesai' ? g : null;
  }

  gameDariPemain(jidMentah) {
    const d = digit(jidMentah);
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

  buatDeck() {
    const d = [];
    for (const s of SUIT) for (let r = 2; r <= 14; r++) d.push({ r, s });
    return acak(d);
  }

  teksKartu(g, p, judul = 'KARTU POKER KAMU') {
    const baris = p.kartu.map((c, i) => `${i + 1}. ${teksKartu(c)}`).join('   ');
    const ev = p.kartu.length === 5 ? evaluasi(p.kartu) : null;
    return `🃏 *${judul}*\n` +
      `Meja: ${g.namaGrup || 'grup'}\n\n${baris}\n\n` +
      (ev ? `Kombinasi sekarang: *${ev.nama}*\n` : '') +
      '\nTukar kartu (sekali): *.poker tukar 1 3 5*\n' +
      'Simpan semua: *.poker simpan*';
  }

  info(p = '.') {
    return `🃏 *POKER (5 KARTU)*\n\n` +
      `Meja cuma bisa dibuka *admin grup*.\n\n` +
      `1. Admin: ${p}poker buka\n` +
      `2. Pemain: ${p}poker join (2–${MAX_PEMAIN} orang)\n` +
      `3. Admin/host: ${p}poker mulai — 5 kartu dikirim ke DM\n` +
      `4. Satu kali tukar: ${p}poker tukar 1 3 5 — atau ${p}poker simpan\n` +
      `5. Showdown otomatis, kombinasi terbaik menang\n\n` +
      `Kombinasi (kuat → lemah): royal/straight flush, four of a kind, full house, flush, straight, three of a kind, two pair, one pair, high card.\n\n` +
      `Hadiah dari kas bot (money + XP), *bukan* taruhan antar pemain.\n\n` +
      `Lain: ${p}poker kartu · ${p}poker status · ${p}poker batal`;
  }

  async bukaLobi(group, sender, nama, namaGrup) {
    if (this.game(group)) return { pesan: '❌ Masih ada meja poker yang jalan di grup ini.' };
    const lain = kunci.activeGame(group);
    if (lain && lain !== 'poker') return { pesan: `❌ Ada game lain yang jalan di grup ini (${lain}). Selesaikan dulu.` };

    const p = { pn: digit(sender), jid: sender, nama: String(nama || 'Pemain').slice(0, 24), kartu: [], selesaiTukar: false };
    const g = {
      fase: 'lobi', group: String(group), namaGrup: String(namaGrup || '').slice(0, 40),
      host: p, pemain: [p], deadline: Date.now() + DURASI_LOBI,
    };
    this.games.set(String(group), g);
    kunci.kunciDb(group, 'poker', this.botId);

    return {
      pesan: `🃏 *MEJA POKER DIBUKA*\n\nHost: *${p.nama}*\nPemain (1/${MAX_PEMAIN}):\n1. ${p.nama}\n\n` +
        `Join: *.poker join*\nMulai: *.poker mulai* (min ${MIN_PEMAIN} pemain)\nLobi tutup 5 menit.`,
      mentions: [p.jid],
    };
  }

  async gabung(group, sender, nama) {
    const g = this.game(group);
    if (!g) return { pesan: '❌ Belum ada meja poker. Admin buka dulu: *.poker buka*' };
    if (g.fase !== 'lobi') return { pesan: '❌ Kartu sudah dibagikan, nggak bisa join.' };
    if (g.pemain.some((p) => digit(p.pn) === digit(sender))) return { pesan: 'Kamu sudah di daftar pemain.' };
    if (g.pemain.length >= MAX_PEMAIN) return { pesan: `❌ Meja penuh (${MAX_PEMAIN} pemain).` };

    const p = { pn: digit(sender), jid: sender, nama: String(nama || 'Pemain').slice(0, 24), kartu: [], selesaiTukar: false };
    g.pemain.push(p);
    g.deadline = Date.now() + DURASI_LOBI;
    return {
      pesan: `✅ *${p.nama}* duduk di meja.\n\nPemain (${g.pemain.length}/${MAX_PEMAIN}):\n` +
        g.pemain.map((x, i) => `${i + 1}. ${x.nama}`).join('\n') +
        `\n\nHost *${g.host.nama}*: *.poker mulai* kalau sudah siap.`,
      mentions: [p.jid],
    };
  }

  async mulai(group, sender) {
    const g = this.game(group);
    if (!g) return { pesan: '❌ Belum ada meja. Admin: *.poker buka*' };
    if (g.fase !== 'lobi') return { pesan: '❌ Game sudah jalan.' };
    if (digit(sender) !== digit(g.host.pn)) return { pesan: `❌ Cuma host (*${g.host.nama}*) yang bisa mulai.` };
    if (g.pemain.length < MIN_PEMAIN) return { pesan: `❌ Butuh minimal ${MIN_PEMAIN} pemain. Sekarang ${g.pemain.length}.` };

    const deck = this.buatDeck();
    for (const p of g.pemain) { p.kartu = []; p.selesaiTukar = false; }
    for (let i = 0; i < 5; i++) for (const p of g.pemain) p.kartu.push(deck.pop());

    g.fase = 'jalan';
    g.deadline = Date.now() + DURASI_TUKAR;

    const gagal = [];
    for (const p of g.pemain) if (!(await this.kirimDm(p, this.teksKartu(g, p, 'KARTU AWAL KAMU')))) gagal.push(p.nama);

    return {
      pesan: `🃏 *POKER DIMULAI* (${g.pemain.length} pemain)\n\n` +
        g.pemain.map((p, i) => `${i + 1}. ${p.nama}`).join('\n') +
        '\n\n' + (gagal.length
          ? `⚠️ DM gagal ke: ${gagal.join(', ')} — buka chat bot lalu ketik *.poker kartu*\n`
          : '✉️ 5 kartu sudah dikirim ke DM masing-masing.\n') +
        '\nSemua pemain: *.poker tukar <nomor>* sekali, atau *.poker simpan*\nBatas tukar: 2 menit.',
    };
  }

  async tukar(group, sender, nomorArr) {
    const g = this.game(group);
    if (!g) return { pesan: '❌ Nggak ada meja poker.' };
    if (g.fase !== 'jalan') return { pesan: '❌ Kartu belum dibagikan.' };

    const p = this.pemainDari(g, sender);
    if (!p) return { pesan: '❌ Kamu bukan pemain di meja ini.' };
    if (p.selesaiTukar) return { pesan: '❌ Kamu sudah selesai tukar kartu. Tunggu showdown.' };

    const nomor = [...new Set(nomorArr.map((n) => parseInt(n, 10)).filter((n) => n >= 1 && n <= 5))].sort((a, b) => a - b);
    if (!nomor.length) return { pesan: '❌ Sebut nomor kartu yang mau dibuang: *.poker tukar 1 3 5* (1–5)' };

    // Kartu pengganti dari dek sisa (deck tidak disimpan, ambil acak baru yang belum ada di tangan siapa pun)
    const dipakai = new Set(g.pemain.flatMap((x) => x.kartu.map(teksKartu)));
    const sisa = [];
    for (const s of SUIT) for (let r = 2; r <= 14; r++) if (!dipakai.has(`${NAMA_NILAI[r]}${s}`)) sisa.push({ r, s });
    const cadangan = acak(sisa);

    const dibuang = nomor.map((i) => p.kartu[i - 1]);
    for (const i of nomor) {
      const baru = cadangan.pop();
      if (baru) p.kartu[i - 1] = baru;
    }
    p.selesaiTukar = true;

    const ev = evaluasi(p.kartu);
    const teksDm = `🃏 *HASIL TUKAR*\n\n` +
      `Dibuang: ${dibuang.map(teksKartu).join(' ')}\n` +
      `Kartu sekarang:\n${p.kartu.map((c, i) => `${i + 1}. ${teksKartu(c)}`).join('   ')}\n\n` +
      `Kombinasi: *${ev.nama}*\n\nTunggu pemain lain, showdown otomatis.`;
    const dmOk = await this.kirimDm(p, teksDm);

    const sisaOrang = g.pemain.filter((x) => !x.selesaiTukar);
    if (!sisaOrang.length) {
      await this.showdown(g);
      return { pesan: null };
    }

    return {
      pesan: `🃏 *${p.nama}* tukar ${nomor.length} kartu${dmOk ? '' : ' (DM gagal — ketik *.poker kartu*)'}.\n\n` +
        `Nunggu: ${sisaOrang.map((x) => x.nama).join(', ')}`,
      mentions: sisaOrang.map((x) => x.jid),
    };
  }

  async simpan(group, sender) {
    const g = this.game(group);
    if (!g) return { pesan: '❌ Nggak ada meja poker.' };
    if (g.fase !== 'jalan') return { pesan: '❌ Kartu belum dibagikan.' };

    const p = this.pemainDari(g, sender);
    if (!p) return { pesan: '❌ Kamu bukan pemain di meja ini.' };
    if (p.selesaiTukar) return { pesan: '❌ Kamu sudah selesai.' };

    p.selesaiTukar = true;
    const sisaOrang = g.pemain.filter((x) => !x.selesaiTukar);
    if (!sisaOrang.length) { await this.showdown(g); return { pesan: null }; }

    return {
      pesan: `🃏 *${p.nama}* simpan kartu.\nNunggu: ${sisaOrang.map((x) => x.nama).join(', ')}`,
      mentions: sisaOrang.map((x) => x.jid),
    };
  }

  async showdown(g) {
    if (g.fase === 'selesai') return;
    g.fase = 'selesai';
    g.deadline = 0;
    kunci.bukaDb(g.group, 'poker', this.botId);

    const hasil = g.pemain.map((p) => ({ p, ev: evaluasi(p.kartu) }));
    hasil.sort((a, b) => bandingkan(b.ev, a.ev));

    const juara = hasil[0];
    const petaNama = new Map(g.pemain.map((p) => [p.jid, p.nama]));
    let hadiah = [];
    try { hadiah = (await bagiHadiah(this.db, this.botId, [juara.p.jid])) || []; }
    catch (e) { this.log('hadiah gagal', e?.message || e); }

    const baris = hasil.map((h, i) => `${i + 1}. ${h.p.nama} — *${h.ev.nama}* (${h.p.kartu.map(teksKartu).join(' ')})`);
    const teksHadiahStr = teksHadiah(hadiah, petaNama);

    await this.kirim(g.group,
      `🏆 *SHOWDOWN* — pemenang: *${juara.p.nama}* (${juara.ev.nama})\n\n` +
      baris.join('\n') +
      (teksHadiahStr ? `\n\n${teksHadiahStr}` : ''),
      { mentions: hadiah.map((h) => h.jid) }
    );

    this.games.delete(g.group);
  }

  kartuSaya(group, sender) {
    const g = this.game(group);
    if (!g) return { pesan: '❌ Nggak ada meja poker di grup ini.' };
    const p = this.pemainDari(g, sender);
    if (!p) return { pesan: '❌ Kamu bukan pemain di meja ini.' };
    if (g.fase === 'lobi') return { pesan: '⏳ Kartu dibagikan setelah host ketik *.poker mulai*.' };
    return { pesan: null, dmPemain: p, dmTeks: this.teksKartu(g, p) };
  }

  status(group) {
    const g = this.game(group);
    if (!g) return { pesan: '❌ Nggak ada meja poker di grup ini.' };
    if (g.fase === 'lobi') {
      return { pesan: `🃏 *Meja Poker* (${g.pemain.length}/${MAX_PEMAIN})\n\n` +
        g.pemain.map((p, i) => `${i + 1}. ${p.nama}${p === g.host ? ' 👑' : ''}`).join('\n') };
    }
    return {
      pesan: `🃏 *POKER — STATUS*\n\n` +
        g.pemain.map((p) => `• ${p.nama} — ${p.selesaiTukar ? '✅ selesai' : '⏳ masih tukar'}`).join('\n') +
        `\n\nSisa waktu tukar: ${Math.max(0, Math.ceil((g.deadline - Date.now()) / 1000))}s`,
    };
  }

  async batal(group, sender, bolehHentikan = false) {
    const g = this.game(group);
    if (!g) return { pesan: '❌ Nggak ada meja poker yang jalan.' };
    if (!bolehHentikan && digit(sender) !== digit(g.host.pn)) {
      return { pesan: '❌ Cuma admin atau host yang bisa menghentikan meja.' };
    }
    g.fase = 'selesai';
    kunci.bukaDb(g.group, 'poker', this.botId);
    this.games.delete(g.group);
    return { pesan: '🛑 Meja poker ditutup.' };
  }

  async _cekTempo() {
    const kini = Date.now();
    for (const g of [...this.games.values()]) {
      if (g.fase === 'lobi' && kini > g.deadline) {
        g.fase = 'selesai';
        kunci.bukaDb(g.group, 'poker', this.botId);
        this.games.delete(g.group);
        await this.kirim(g.group, '⏰ Meja poker ditutup (5 menit nggak dimulai).');
      } else if (g.fase === 'jalan' && kini > (g.deadline || 0)) {
        for (const p of g.pemain) if (!p.selesaiTukar) p.selesaiTukar = true;
        await this.showdown(g);
      }
    }
  }
}

module.exports = { Poker, evaluasi, bandingkan, teksKartu, MIN_PEMAIN, MAX_PEMAIN };
