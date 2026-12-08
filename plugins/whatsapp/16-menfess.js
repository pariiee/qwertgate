'use strict';

/**
 * plugins/whatsapp/16-menfess.js
 * Command: menfess (mf/menfes/fess), balasmenfess (balesmenfess), setmenfesgc,
 *          unsetmenfesgc, listmenfes
 *
 * Menfes = sistem curhat anonim:
 *   1. Owner menetapkan grup tujuan: `.setmenfesgc` (dijalankan DI dalam grup itu).
 *   2. User mana pun kirim `.menfess <pesan>` → bot mempostingnya ke grup tujuan
 *      secara ANONIM dengan nomor antrean (#N).
 *   3. Member membalas secara anonim — reply langsung ke pesan menfes, atau
 *      `.balasmenfess <nomor> <pesan>` → jawaban masuk DM pengirim aslinya.
 *
 * State per-bot di data/menfess.json: grup tujuan, counter, peta nomor→pengirim
 * (untuk balasan), dan peta ID pesan WA→nomor (dukungan reply-to).
 * Peta dibatasi 300 entri (entri tertua dibuang).
 */

const fs = require('fs');
const path = require('path');
const { lidToPnAsync } = require('../../engine/jid');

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
  if (!_state[k]) _state[k] = { group: null, counter: 0, kirim: {}, ids: {} };
  return _state[k];
}

/** Simpan hanya MAX_ENTRI entri terbaru (entri tertua dibuang). */
function trimObj(obj) {
  const keys = Object.keys(obj);
  if (keys.length <= MAX_ENTRI) return;
  for (const k of keys.slice(0, keys.length - MAX_ENTRI)) delete obj[k];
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
  if (!ctx.isCmd || !COMMANDS.has(ctx.command)) return false;

  const { client, botData, jid, isGroup, sender, args, reply } = ctx;
  const st = getState(botData.id);
  const cmd = ctx.command;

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
    baris += `Total menfes terkirim: *${st.counter || 0}*`;
    await reply(baris);
    return true;
  }

  // ── .balasmenfess — jawaban anonim ke pengirim asli ──────────────────────────────
  if (cmd === 'balasmenfess' || cmd === 'balesmenfess') {
    let nomor = null;
    let sisaArgs = args;

    // Jalur 1: reply langsung ke pesan menfes di grup.
    const ci = ctx.msg?.message?.extendedTextMessage?.contextInfo
            || ctx.msg?.message?.imageMessage?.contextInfo
            || ctx.msg?.message?.videoMessage?.contextInfo;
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
    await reply('Cara pakai: *.menfess <pesan>*\nContoh: `.menfess gw suka sama admin 🙈`\n\nPesanmu akan diposting *tanpa nama* ke grup menfes.');
    return true;
  }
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
    `📮 Anonim — balas dengan reply pesan ini, atau \`.balasmenfess ${nomor} <pesan>\``;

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
