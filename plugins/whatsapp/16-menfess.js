'use strict';

/**
 * plugins/whatsapp/16-menfess.js
 * Command: menfess (mf/menfes/fess), balasmenfess (balesmenfess), setmenfesgc,
 *          unsetmenfesgc, listmenfes
 *
 * Menfes = sistem curhat anonim, DUA JENIS:
 *   JENIS 1 — MENFES GRUP:
 *     1. Owner menetapkan grup tujuan: `.setmenfesgc` (dijalankan DI dalam grup itu).
 *     2. User mana pun kirim `.menfess <pesan>` → bot mempostingnya ke grup tujuan
 *        secara ANONIM dengan nomor antrean (#N).
 *     3. Member membalas secara anonim — reply langsung ke pesan menfes, atau
 *        `.balasmenfess <nomor> <pesan>` → jawaban masuk DM pengirim aslinya.
 *   JENIS 2 — MENFES JAPRI (mode chat, sesi 3 menit):
 *     1. `.menfes <nomor> <nama>, <pesan>` (atau @orang / reply + `.mf`) → bot
 *        mengirim DM anonim ke orang itu DAN membuka sesi chat 3 menit (sliding).
 *        Nama sebelum koma = tanda tangan "From:"; tanpa nama otomatis "Rahasia"
 *        (nama WA / pushName sengaja TIDAK ditampilkan).
 *     2. Cuma REPLY yang bikin pesan jalan: lawan bicara membalas dengan reply
 *        ke pesan anonim (tiap pesan cuma bisa dibalas 1x). Balasan MEDIA (foto/
 *        video/stiker/voice) ikut diteruskan. Pesan POLOS / reply ke pesan lain
 *        → senyap, nggak diterusin ke lawan bicaranya.
 *     3. Pengirim membalas dengan reply ke jawaban yang masuk ke DM-nya, jadi
 *        kalau ada beberapa percakapan nggak ketukar.
 *     4. `.menfess stop` nutup sesi; balasan setelah itu nggak diterusin (senyap).
 *
 * State per-bot di data/menfess.json: grup tujuan, counter, peta nomor→pengirim
 * (untuk balasan), dan peta ID pesan WA→nomor (dukungan reply-to).
 * Peta dibatasi 300 entri (entri tertua dibuang).
 */

const fs = require('fs');
const path = require('path');
const { lidToPnAsync } = require('../../engine/jid');
const mess = require('../../config/mess');

const COMMANDS = new Set([
  'menfess', 'mf', 'menfes', 'fess',
  'balasmenfess', 'balesmenfess',
  'setmenfesgc', 'unsetmenfesgc', 'listmenfes',
]);

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'menfess.json');
const MAX_ENTRI = 300;

let _state = {};
try {
  if (fs.existsSync(STATE_FILE)) _state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
} catch { /* file rusak -> mulai kosong */ }

function save() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(_state, null, 2));
  } catch { /* skip */ }
}

function getState(botId) {
  const k = String(botId);
  if (!_state[k]) _state[k] = { group: null, counter: 0, kirim: {}, ids: {}, japri: {}, sesi: {}, sesiAktif: {} };
  if (!_state[k].japri) _state[k].japri = {};
  if (!_state[k].sesi) _state[k].sesi = {};
  if (!_state[k].sesiAktif) _state[k].sesiAktif = {};
  return _state[k];
}

/** Simpan hanya MAX_ENTRI entri terbaru (entri tertua dibuang). */
function trimObj(obj) {
  const keys = Object.keys(obj);
  if (keys.length <= MAX_ENTRI) return;
  for (const k of keys.slice(0, keys.length - MAX_ENTRI)) delete obj[k];
}

// ── Sesi chat menfes japri ─────────────────────────────────────────────────────
// Sesudah `.menfes <nomor>`, kebuka sesi 3 menit (sliding: tiap aktivitas
// mengulang timer). Selama sesi pengirim bisa kirim pesan POLLOS tanpa ngetik
// `.menfes` lagi. `.menfes stop` nutup sesi — balasan setelah itu nggak diterus.
const SESI_MS = 3 * 60 * 1000;

function wrapPesanAnonim(teks, nama) {
  const from = nama ? `\n👤 *From:* ${nama}` : '';
  return `💌 *Pesan Anonim*\n\n${teks}\n\n━━━━━━━━━━━━━━${from}\n📮 jadi Reply pesan ini untuk menjawab secara anonim.`;
}

function wrapJawabanAnonim(teks, nama) {
  const dari = nama ? `_Dari ${nama}._` : '_Dari orang yang mengirim pesan anonim ke kamu._';
  return `💌 *Jawaban Anonim untuk Kamu*\n\n${teks}\n\n${dari}`;
}

/** Nama tampilan pengirim: nama kustom dari sesi, kalau tidak ada → 'Rahasia'. */
function resolveNama(ctx, st, pk, jid) {
  const kustom = pk && st?.sesi?.[pk]?.nama ? st.sesi[pk].nama[jid] : null;
  return kustom || 'Rahasia';
}

/** Sesi percakapan masih hidup? Entri lawas (tanpa field `sesi`) selalu hidup. */
function sesiMasihHidup(st, entry) {
  if (!entry || !entry.sesi) return true;
  const s = st.sesi?.[entry.sesi];
  return !!(s && !s.tutup && Date.now() <= s.expires);
}

/** Deteksi tipe media dari isi pesan (image/video/sticker/audio). */
function deteksiMedia(mMsg) {
  if (mMsg?.imageMessage) return 'image';
  if (mMsg?.videoMessage) return 'video';
  if (mMsg?.stickerMessage) return 'sticker';
  if (mMsg?.audioStickerMessage) return 'sticker'; // stiker suara — zapo nggak kenal tipe ini, dibungkus sbg stiker biasa
  if (mMsg?.audioMessage) return 'audio';
  return null;
}

/** Download media pesan lalu kirim ulang ke tujuan. Caption = teks (kalau ada). */
async function unduhDanKirimMedia(ctx, tujuan, tipe, mMsg, teks) {
  const { downloadMediaMessage } = require('zapo-js'); // lazy biar gampang di-stub di test
  // audioStickerMessage = FutureProofMessage { message: <Message> } — buka bungkusnya;
  // isi nested (stickerMessage) dikenali resolveMediaPayload zapp.
  const sumber = mMsg.audioStickerMessage && !mMsg.stickerMessage
    ? { ...ctx.msg, message: mMsg.audioStickerMessage.message || mMsg.audioStickerMessage }
    : ctx.msg;
  const stream = await downloadMediaMessage(sumber);
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  const media = Buffer.concat(chunks);
  if (!media.length) throw new Error('media kosong');
  const asal = mMsg.imageMessage || mMsg.videoMessage || mMsg.stickerMessage || mMsg.audioStickerMessage?.message?.stickerMessage || mMsg.audioStickerMessage || mMsg.audioMessage;
  const mimetype = asal?.mimetype
    || (tipe === 'image' ? 'image/jpeg' : tipe === 'video' ? 'video/mp4' : tipe === 'sticker' ? 'image/webp' : 'audio/mp4');
  const konten = { type: tipe, media, mimetype };
  if (tipe !== 'sticker' && teks) konten.caption = teks;
  if (tipe === 'audio' && mMsg.audioMessage?.ptt) konten.ptt = true;
  // label native WA "Diteruskan" — biar kelihatan ini pesan terusan menfes
  konten.contextInfo = { forwardingScore: 1, isForwarded: true };
  return ctx.client.message.send(tujuan, konten);
}

/**
 * Teruskan balasan japri ke pihak lainya (teks ATAU media — foto/video/stiker/voice):
 *  - pesan asal CUMA bisa dibalas sekali (setelah ini ditandai `replied`),
 *  - pesan baru yang masuk ke DM lawan dilacak, supaya bisa dibalas balik 1x,
 *  - timer sesi diperpanjang (sliding).
 * Hasil: 'terkirim' | 'udah-dibalas' | 'sesi-mati' | 'gagal'.
 */
async function teruskanBalasanJapri(ctx, st, entry, teksBalas, mediaTipe) {
  if (entry.replied) return 'udah-dibalas';
  if (!sesiMasihHidup(st, entry)) return 'sesi-mati';
  const teks = String(teksBalas || '').trim();
  if (!teks && !mediaTipe) return 'gagal';

  const s = entry.sesi ? st.sesi?.[entry.sesi] : null;
  let tujuan = entry.balasKe || entry.from; // entri lawas: from = pengirim
  try { tujuan = await lidToPnAsync(ctx.client, tujuan); } catch { /* biarkan */ }
  const jidPengirim = s ? s.a : (entry.from || '');
  const keArahPengirim = String(tujuan).split('@')[0] === String(jidPengirim).split('@')[0];
  let jidNama = ctx.sender;
  try { jidNama = await lidToPnAsync(ctx.client, jidNama); } catch { /* biarkan */ }
  const nomorN = String(jidNama).split('@')[0]; // identitas jawaban = NOMOR yang bales
  const kustomN = entry.sesi && st?.sesi?.[entry.sesi]?.nama ? st.sesi[entry.sesi].nama[jidNama] : null;
  const teksKirim = keArahPengirim
    ? wrapJawabanAnonim(teks, kustomN || nomorN) // jawaban -> "Dari <nomor>" (atau nama kustom)
    : wrapPesanAnonim(teks, resolveNama(ctx, st, entry.sesi || null, jidNama));

  let sent = null;
  try {
    if (mediaTipe) sent = await unduhDanKirimMedia(ctx, tujuan, mediaTipe, ctx.msg?.message || {}, teks);
    else sent = await ctx.client.message.send(tujuan, teksKirim);
  } catch { return 'gagal'; }
  const idBaru = sent?.key?.id || sent?.id || null;
  if (idBaru) {
    if (!st.japri) st.japri = {};
    st.japri[idBaru] = {
      from: entry.from, to: entry.to,
      ke: tujuan, balasKe: entry.ke || entry.to,
      sesi: entry.sesi || null, replied: false, waktu: Date.now(),
    };
    trimObj(st.japri);
  }
  entry.replied = true;
  if (s) s.expires = Date.now() + SESI_MS;
  save();
  return 'terkirim';
}

async function namaGrup(client, jid, activeGroups) {
  const cached = activeGroups?.get?.(jid);
  if (cached) return cached;
  try {
    const meta = await client.group.queryGroupMetadata(jid);
    return meta?.subject || null;
  } catch { return null; }
}

module.exports = async function (ctx) {
  // ── Menfes Japri: balasan POLOS di DM (tanpa perintah) yang me-reply pesan
  //    japri kiriman bot → teruskan sebagai jawaban anonim ke pengirim asli.
  //   Harus jalan SEBELUM gate command, karena balasan polos bukan perintah. ──
  // ── Menfes Japri mode chat — semua interaksi DM tanpa perintah:
  //   (a) Reply ke pesan japri yang dilacak → teruskan ke pihak lainya, CUMA 1x.
  //       Sesi ditutup/kedaluwarsa atau pesan udah dibalas → senyap ("ya udah").
  //   (b) Pesan POLOS / reply ke pesan tak-terlacak saat sesi aktif → SENYAP —
  //       nggak diterusin. Cuma reply ke pesan anonim yang bikin pesan jalan. ──
  if (!ctx.isCmd && !ctx.isGroup) {
    const stJp = getState(ctx.botData.id);
    const ci0 = [
      ctx.msg?.message?.extendedTextMessage?.contextInfo,
      ctx.msg?.message?.imageMessage?.contextInfo,
      ctx.msg?.message?.videoMessage?.contextInfo,
      ctx.msg?.message?.stickerMessage?.contextInfo,
      ctx.msg?.message?.audioStickerMessage?.contextInfo,
      ctx.msg?.message?.audioStickerMessage?.message?.stickerMessage?.contextInfo, // FutureProofMessage: Message nested
      ctx.msg?.message?.audioMessage?.contextInfo,
      ctx.msg?.message?.messageContextInfo, // WA baru: contextInfo bisa di top-level message
    ].find((c) => c && c.stanzaId) || null;

    // (a) balasan reply ke pesan japri yang dilacak
    const jp0 = ci0?.stanzaId ? stJp.japri?.[ci0.stanzaId] : null;
    if (jp0) {
      const mMsg0 = ctx.msg?.message || {};
      const mediaTipe0 = deteksiMedia(mMsg0); // foto/video/stiker/voice ikut diteruskan
      const teksBalas = String(ctx.body || '').trim();
      if (!teksBalas && !mediaTipe0) return false; // reply tanpa teks & media (lokasi/dll) — bukan urusan plugin ini
      const hasil0 = await teruskanBalasanJapri(ctx, stJp, jp0, teksBalas, mediaTipe0);
      if (hasil0 === 'terkirim') {
        await ctx.reply('✅ Jawaban anonimm terkirim. 💌');
      } else if (hasil0 === 'gagal') {
        await ctx.reply('❌ Gagal meneruskan jawaban ke pengirim aslinya.');
      }
      // 'udah-dibalas' / 'sesi-mati' → senyap, sesuai request owner.
      return true;
    }

    // (b) Pesan POLOS / reply ke pesan yang nggak terlacak saat sesi aktif →
    //     SENYAP total: nggak diterusin ke lawan bicaranya. Request owner: cuma
    //     REPLY ke pesan anonim/menfes yang bikin pesan jalan.
    const teksPolos = String(ctx.body || '').trim();
    if (!teksPolos) return false; // reply tanpa teks (media saja) — bukan urusan plugin ini
    let diri0 = ctx.sender;
    try { diri0 = await lidToPnAsync(ctx.client, diri0); } catch { /* biarkan */ }
    const pk0 = stJp.sesiAktif?.[diri0];
    const sesi0 = pk0 ? stJp.sesi?.[pk0] : null;
    if (!sesi0 || sesi0.tutup) return false; // nggak ada sesi → biarkan plugin lain
    // Teks yang jelas milik game lain (suit: batu/gunting/kertas) jangan ditelan.
    const PILIH_GAME = new Set(['batu', 'gunting', 'kertas']);
    if (PILIH_GAME.has(teksPolos.toLowerCase())) return false;

    if (Date.now() > sesi0.expires) {
      // kedaluwarsa: bersihin penunjuk sekali. Kabari HANYA kalau pesannya reply
      // ke pesan menfes — teks bebas di DM biarkan ditangani plugin lain.
      delete stJp.sesiAktif[diri0];
      save();
      const ci0 = ctx.msg?.message?.extendedTextMessage?.contextInfo
               || ctx.msg?.message?.imageMessage?.contextInfo
               || ctx.msg?.message?.videoMessage?.contextInfo;
      if (!ci0?.quotedMessage) return false;
      const gs0 = String(diri0).split('@')[0] === String(sesi0.a).split('@')[0];
      await ctx.reply(gs0
        ? '⏳ Sesi chat menfes-nya udah habis. Ketik `.menfes <nomor> <pesan>` lagi buat buka sesi baru.'
        : '⏳ Sesi chat menfes-nya udah habis — tunggu lawannya bikin sesi baru ya.');
      return true;
    }
    return true; // sesi hidup → senyap: pesan polos nggak diterusin ke lawan bicaranya
  }

  // ── Menfes Grup: balasan POLOS di grup (tanpa perintah) yang me-reply pesan
  //    menfes → teruskan sebagai jawaban anonim ke pengirim aslinya. Tinggal reply,
  //    nggak perlu ngetik `.balasmenfess` lagi. ────────────────────────────────────
  if (!ctx.isCmd && ctx.isGroup) {
    const ciG = ctx.msg?.message?.extendedTextMessage?.contextInfo
             || ctx.msg?.message?.imageMessage?.contextInfo
             || ctx.msg?.message?.videoMessage?.contextInfo;
    const stG = getState(ctx.botData.id);
    const nomorG = ciG?.stanzaId ? stG.ids?.[ciG.stanzaId] : null;
    if (nomorG) {
      // Balas anonim di grup = fitur premium, sama seperti kirim menfes.
      if (!ctx.isOwner && !ctx.isPremium) { await ctx.reply(mess.onlyPremium); return true; }
      const teksBalasG = String(ctx.body || '').trim();
      if (!teksBalasG) return false; // reply tanpa teks (media saja) — bukan urusan plugin ini
      const entriG = stG.kirim?.[String(nomorG)];
      if (!entriG?.pengirim) return false; // menfes lama / pengirim hilang — biarkan lewat
      let tujuanG = entriG.pengirim;
      try { tujuanG = await lidToPnAsync(ctx.client, tujuanG); } catch { /* biarkan */ }
      const teksG = `💌 *Jawaban untuk Menfes #${nomorG}*\n\n${teksBalasG}\n\n_Dikirim anonim dari grup menfes._`;
      try {
        await ctx.client.message.send(tujuanG, teksG);
        await ctx.reply(`✅ Jawaban anonimm untuk menfes *#${nomorG}* terkirim. 💌`);
      } catch {
        await ctx.reply('❌ Gagal mengirim DM ke pengirim aslinya (nomor mungkin berubah, atau bot diblokir).');
      }
      return true;
    }
  }

  if (!ctx.isCmd || !COMMANDS.has(ctx.command)) return false;

  const { client, botData, jid, isGroup, sender, args, reply } = ctx;
  const st = getState(botData.id);
  const cmd = ctx.command;

  // ── Fitur PREMIUM: aksi KIRIM menfes (bikin pesan anonim baru) khusus premium.
  //    Balasan dari penerima GRATIS. Owner dibebaskan untuk uji coba. ─────────────
  const AKSI_PREMIUM = new Set(['menfess', 'mf', 'menfes', 'fess']);

  // ── .menfes stop — nutup sesi chat japri. Gratis, nggak butuh premium. ─────────
  if (AKSI_PREMIUM.has(cmd) && String(args[0] || '').toLowerCase() === 'stop') {
    let diriStop = sender;
    try { diriStop = await lidToPnAsync(client, sender); } catch { /* biarkan */ }
    const pkStop = st.sesiAktif?.[diriStop];
    const sesiStop = pkStop ? st.sesi?.[pkStop] : null;
    if (!sesiStop || sesiStop.tutup) {
      await reply('Nggak ada sesi menfes yang aktif saat ini.');
      return true;
    }
    sesiStop.tutup = true;
    delete st.sesiAktif[diriStop];
    save();
    await reply('✅ Sesi chat ditutup. Kalau dia balas dari sekarang, pesannya nggak diterusin ya.');
    return true;
  }
  if (!ctx.isOwner && !ctx.isPremium && AKSI_PREMIUM.has(cmd)) {
    await reply(mess.onlyPremium);
    return true;
  }

  // ── .setmenfesgc — owner menetapkan grup saat ini sebagai tujuan menfes ────────
  if (cmd === 'setmenfesgc') {
    if (!isGroup) { await reply('❌ Jalankan `.setmenfesgc` *di dalam grup* yang mau dijadikan tujuan menfes.'); return true; }
    if (!ctx.isOwner) { await reply('❌ Khusus owner. Jalankan `.setmenfesgc` di dalam grup yang mau dijadikan tujuan menfes.'); return true; }
    st.group = jid;
    save();
    const nama = await namaGrup(client, jid, ctx.activeGroups);
    await reply(`✅ Grup *${nama || 'ini'}* ditetapkan sebagai tujuan menfes.\n\nSemua pesan \`.menfess\` akan diposting di sini secara anonim.`);
    return true;
  }

  // ── .unsetmenfesgc — lepas grup tujuan ──────────────────────────────────────────
  if (cmd === 'unsetmenfesgc') {
    if (!ctx.isOwner) { await reply('❌ Khusus owner.'); return true; }
    if (!st.group) { await reply('Belum ada grup tujuan menfes yang ditetapkan.'); return true; }
    st.group = null;
    save();
    await reply('✅ Grup tujuan menfes dilepas.\n\nNomor antrean dan riwayat tetap tersimpan — pasang lagi berarti lanjut dari nomor sebelumnya.');
    return true;
  }

  // ── .listmenfes — status fitur ───────────────────────────────────────────────────
  if (cmd === 'listmenfes') {
    let baris = '📮 *Status Menfes*\n\n';
    if (st.group) {
      const nama = await namaGrup(client, st.group, ctx.activeGroups);
      baris += `Grup tujuan: *${nama || st.group}*\n`;
    } else {
      baris += 'Grup tujuan: _belum diset_ — owner jalankan `.setmenfesgc` di grup yang diinginkan\n';
    }
    const sesiHidup = Object.values(st.sesi || {}).filter((s) => !s.tutup && Date.now() <= s.expires).length;
    baris += `Sesi japri aktif: *${sesiHidup}*`;
    baris += `Total menfes terkirim: *${st.counter || 0}*`;
    await reply(baris);
    return true;
  }

  // ── .balasmenfess — jawaban anonim ke pengirim asli ──────────────────────────────
  if (cmd === 'balasmenfess' || cmd === 'balesmenfess') {
    // Balas anonim di grup = fitur premium. Balasan lewat sesi japri tetap gratis.
    if (isGroup && !ctx.isOwner && !ctx.isPremium) { await reply(mess.onlyPremium); return true; }
    let nomor = null;
    let sisaArgs = args;

    // Jalur 1: reply langsung ke pesan menfes di grup.
    const ci = ctx.msg?.message?.extendedTextMessage?.contextInfo
            || ctx.msg?.message?.imageMessage?.contextInfo
            || ctx.msg?.message?.videoMessage?.contextInfo;
    // Jalur 1b: reply ke pesan DM japri yang dikirim bot → jawaban ke pengirimnya.
    const jpEntry = ci?.stanzaId ? st.japri?.[ci.stanzaId] : null;
    if (jpEntry) {
      const pesanJp = args.join(' ').trim();
      if (!pesanJp) { await reply('Tulis pesan balasannya ya.'); return true; }
      const hasilJp = await teruskanBalasanJapri(ctx, st, jpEntry, pesanJp);
      if (hasilJp === 'terkirim') {
        await reply('✅ Jawaban anonimm terkirim. 💌');
      } else if (hasilJp === 'udah-dibalas') {
        await reply('Pesan itu udah dibalas 1x — tiap pesan cuma bisa dibalas sekali.');
      } else if (hasilJp === 'sesi-mati') {
        await reply('Sesi chat-nya udah ditutup atau kedaluwarsa, jadi pesannya nggak diterusin.');
      } else {
        await reply('❌ Gagal meneruskan jawaban ke pengirim aslinya.');
      }
      return true;
    }

    if (ci?.stanzaId && st.ids?.[ci.stanzaId]) {
      nomor = Number(st.ids[ci.stanzaId]); // semua argumen = isi pesan
    } else {
      // Jalur 2: nomor eksplisit — `.balasmenfess 13 <pesan>`
      const argNomor = parseInt(args[0], 10);
      if (Number.isFinite(argNomor) && argNomor > 0) {
        nomor = argNomor;
        sisaArgs = args.slice(1);
      }
    }

    const pesan = sisaArgs.join(' ').trim();
    if (!nomor || !pesan) {
      await reply('Cara pakai: reply langsung ke pesan menfes, atau:\n\n*.balasmenfess <nomor> <pesan>*\nContoh: `.balasmenfess 13 halo juga!`');
      return true;
    }

    const entri = st.kirim?.[String(nomor)];
    if (!entri?.pengirim) { await reply(`❌ Menfes *#${nomor}* tidak ditemukan.`); return true; }

    // Resolusi LID → PN supaya pengiriman DM andal.
    let tujuan = entri.pengirim;
    try { tujuan = await lidToPnAsync(client, tujuan); } catch { /* biarkan apa adanya */ }

    const teks = `💌 *Jawaban untuk Menfes #${nomor}*\n\n${pesan}\n\n_Dikirim anonim dari grup menfes._`;
    try {
      await client.message.send(tujuan, teks);
      await reply(`✅ Jawaban anonim untuk menfes *#${nomor}* terkirim.`);
    } catch {
      await reply('❌ Gagal mengirim DM ke pengirim aslinya (nomor mungkin berubah, atau bot diblokir).');
    }
    return true;
  }

  // ── .menfess — kirim curhatan anonim ─────────────────────────────────────────────
  const pesan = args.join(' ').trim();
  if (!pesan) {
    await reply('Cara pakai — 2 jenis menfes:\n\n' +
      '1️⃣ *.menfess <pesan>* → curhat anonim ke grup menfes\n' +
      '2️⃣ *.menfess <nomor> <nama>, <pesan>* → kirim pesan anonim ke DM orang itu\n' +
      '   Nama = tanda tangan "From:" (opsional; tanpa nama otomatis "Rahasia").\n' +
      '   Bisa juga: `.menfess @orang <pesan>` atau reply pesan dia lalu `.mf <pesan>`.\n' +
      '   Contoh: `.menfes 6281234567890 Budi, halo_sem`\n' +
      'Cuma bisa dibales pakai REPLY ke pesannya (1x) — kirim polos nggak diterusin.\n' +
      'Sesi chat 3 menit; *.menfes stop* buat nutup sesi.');
    return true;
  }
  // ── Tentukan jenis: ada target (@mention / reply orang) → MENFES JAPRI ─────────
  const ciMf = ctx.msg?.message?.extendedTextMessage?.contextInfo
            || ctx.msg?.message?.imageMessage?.contextInfo
            || ctx.msg?.message?.videoMessage?.contextInfo;
  // Nomor eksplisit di teks MENANG atas reply/mention: user yang menyebut nomor
  // tujuan jelas maksudnya ke situ. Dulu reply ke stiker sendiri bikin target
  // ketuker jadi diri sendiri walau nomornya sudah diketik.
  let rawMention = null;
  let target = null;
  {
    const mRaw = pesan.match(/@(\+?\d[\d\s\-().]{7,19}\d)/);
    const mBare = mRaw ? null : pesan.match(/^(\+?\d[\d\s\-().]{7,19}\d)(?=\s|$)/);
    const mNum = mRaw || mBare;
    if (mNum) {
      const digits = mNum[1].replace(/\D/g, '');
      if (digits.length >= 9 && digits.length <= 15) {
        rawMention = mNum[0];
        target = `${digits}@s.whatsapp.net`;
      }
    }
  }
  if (!target && Array.isArray(ctx.mentioned) && ctx.mentioned[0]) target = ctx.mentioned[0];
  if (!target && ciMf?.participant && ciMf.participant !== sender) target = ciMf.participant;

  // Fallback nomor polos (bukan entity mention WA) jadi target japri:
  //  (a) "@<nomor>" di mana saja  -> `.menfes @62xxx halo`
  //  (b) "<nomor>" di AWAL pesan   -> `.menfes 62xxx halo` (tanpa @)
  if (!target) {
    const mRaw = pesan.match(/@(\+?\d[\d\s\-().]{7,19}\d)/);
    if (mRaw) {
      const digits = mRaw[1].replace(/\D/g, '');
      if (digits.length >= 9 && digits.length <= 15) {
        rawMention = mRaw[0];
        target = `${digits}@s.whatsapp.net`;
      }
    }
  }
  if (!target) {
    const mBare = pesan.match(/^(\+?\d[\d\s\-().]{7,19}\d)(?=\s|$)/);
    if (mBare) {
      const digits = mBare[1].replace(/\D/g, '');
      if (digits.length >= 9 && digits.length <= 15) {
        rawMention = mBare[0];
        target = `${digits}@s.whatsapp.net`;
      }
    }
  }

  if (target) {
    let tujuanJp;
    try { tujuanJp = await lidToPnAsync(client, target); } catch { tujuanJp = target; }
    let diriJp;
    try { diriJp = await lidToPnAsync(client, sender); } catch { diriJp = sender; }
    const samaDiri = String(tujuanJp).split('@')[0] === String(diriJp).split('@')[0];
    if (samaDiri) {
      await reply('❌ Tidak bisa menfess diri sendiri 😅 Tag atau reply orang lain ya.');
      return true;
    }
    // Buang token mention (@62xxx) dari isi pesan supaya bersih.
    let pesanJp = pesan;
    if (rawMention) {
      pesanJp = pesanJp.replace(rawMention, ' ').replace(/\s{2,}/g, ' ').trim();
    } else if (Array.isArray(ctx.mentioned)) {
      for (const m of ctx.mentioned) {
        const nomorM = String(m).split('@')[0];
        pesanJp = pesanJp.split(/\s+/)
          .filter(tok => tok && tok.replace(/^@/, '').split('@')[0] !== nomorM)
          .join(' ');
      }
      pesanJp = pesanJp.trim();
    }
    // Format jelas: ".menfes <nomor> <nama>, <pesan>" — teks sebelum koma pertama
    // jadi tanda tangan "From:". Tanpa koma, pakai nama WA pengirim (pushName).
    let namaKustom = null;
    const kIdx = pesanJp.indexOf(',');
    if (kIdx > 0) {
      const cNama = pesanJp.slice(0, kIdx).trim();
      const cPesan = pesanJp.slice(kIdx + 1).trim();
      if (cNama && cPesan && cNama.length <= 40) { namaKustom = cNama; pesanJp = cPesan; }
    }
    // Media menempel di pesan yang DI-REPLY, bukan di pesan perintahnya (yang isinya teks).
    const kutipJp = ciMf?.quotedMessage || null;
    const mediaJp = deteksiMedia(kutipJp || {});
    if (!pesanJp && !mediaJp) { await reply('Pesan menfes-nya jangan kosong ya 😅'); return true; }

    const namaTampil = namaKustom || 'Rahasia';
    const teksJp = wrapPesanAnonim(pesanJp, namaTampil);
    let sentJp = null;
    try {
      if (mediaJp) {
        const ctxMedia = { ...ctx, msg: { ...ctx.msg, message: kutipJp } };
        sentJp = await unduhDanKirimMedia(ctxMedia, tujuanJp, mediaJp, kutipJp, teksJp);
        // Stiker nggak punya caption: kirim teks anonim sebagai pesan kedua biar
        // penerima tahu itu menfes dan bisa reply.
        if (mediaJp === 'sticker') await client.message.send(tujuanJp, teksJp);
      } else {
        sentJp = await client.message.send(tujuanJp, teksJp);
      }
    } catch {
      await reply('❌ Gagal mengirim DM ke orang itu (nomornya mungkin salah, atau bot-nya diblokir).');
      return true;
    }
    const idJp = sentJp?.key?.id || sentJp?.id || null;
    if (!st.japri) st.japri = {};
    // ── Buka sesi chat 3 menit (sliding) buat percakapan ini ────────────────────
    const pkJp = `${diriJp}|${tujuanJp}`;
    if (!st.sesi) st.sesi = {};
    if (!st.sesiAktif) st.sesiAktif = {};
    st.sesi[pkJp] = { a: diriJp, b: tujuanJp, expires: Date.now() + SESI_MS, tutup: false };
    if (namaKustom) { st.sesi[pkJp].nama = {}; st.sesi[pkJp].nama[diriJp] = namaKustom; }
    st.sesiAktif[diriJp] = pkJp;   // penunjuk sesi buat pengirim
    st.sesiAktif[tujuanJp] = pkJp; // ...dan penerima — reply-nya ke-track juga
    trimObj(st.sesi);
    trimObj(st.sesiAktif);
    if (idJp) {
      st.japri[idJp] = { from: diriJp, to: tujuanJp, ke: tujuanJp, balasKe: diriJp, sesi: pkJp, replied: false, waktu: Date.now() };
      trimObj(st.japri);
    }
    save();
    await reply('✅ Pesan anonimm terkirim ke DM-nya. 💌\n\nSesi chat 3 menit kebuka: dia cuma bisa bales pakai REPLY ke pesan ini (1x). `.menfes stop` buat nutup sesi.');
    return true;
  }

  // ── Jenis 1: menfes grup — butuh grup tujuan ───────────────────────────────────
  if (!st.group) {
    await reply('😶 Fitur menfes belum aktif — belum ada grup tujuan.\n\nOwner: jalankan `.setmenfesgc` di grup yang diinginkan dulu ya.');
    return true;
  }

  st.counter = (st.counter || 0) + 1;
  const nomor = st.counter;
  const teks =
    `💬 *MENFESS #${nomor}*\n\n` +
    `${pesan}\n\n` +
    '━━━━━━━━━━━━━━\n' +
    '📮 *Cara membalas:* reply pesan ini untuk membalas secara anonim _(khusus premium)_.\n' +
    `   Bisa juga: .balasmenfess ${nomor} <pesan>`;

  let sent = null;
  try {
    sent = await client.message.send(st.group, teks);
  } catch {
    st.counter -= 1; // jangan buang nomor kalau gagal kirim
    save();
    await reply('❌ Gagal memposting menfes ke grup tujuan. Kabari owner ya.');
    return true;
  }

  const idKirim = sent?.key?.id || sent?.id || null;
  if (idKirim) { st.ids[idKirim] = nomor; trimObj(st.ids); }
  st.kirim[String(nomor)] = { pengirim: sender, waktu: Date.now() };
  trimObj(st.kirim);
  save();

  if (jid === st.group) {
    await reply(`✅ Menfes *#${nomor}* sudah terpost.`);
  } else {
    const nama = await namaGrup(client, st.group, ctx.activeGroups);
    await reply(`✅ Menfes *#${nomor}* terkirim secara anonim ke grup *${nama || 'menfes'}*.`);
  }
  return true;
};

// Kirim menfes makan limit (anti-spam); balas & setelan gratis.
module.exports.limitedCmds = new Set(['menfess', 'mf', 'menfes', 'fess']);
