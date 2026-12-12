'use strict';

/**
 * plugins/whatsapp/19-uno.js — game kartu UNO (m/k/h/b, putar, block, tarik 2).
 *
 * Perintah:
 *   .uno buka / join / mulai / ambil / lewati / kartu / status / batal
 *   .uno m5  (pasang kartu — kode warna + nilai)
 *
 * Kartu dikirim lewat DM bot. Kalau DM gagal, pemain buka chat pribadi bot lalu
 * ketik .uno kartu.
 */

const { Uno } = require('../../engine/uno');
const { getClient } = require('../../engine/runtime');

const log = (...a) => console.log('[uno]', ...a);
const mesinPerBot = new Map();

function mesin(botId) {
  const id = Number(botId);
  let m = mesinPerBot.get(id);
  if (!m) {
    let db = null;
    try { db = require('../../engine/store').db; } catch { /* tanpa db: hadiah dilewati */ }
    m = new Uno({ db, botId: id, log, client: null });
    mesinPerBot.set(id, m);
  }
  try { getClient(id); } catch { /* klien mungkin belum siap */ }
  return m;
}

const digit = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');

async function adminGrup(ctx) {
  if (ctx.isAdmin || ctx.isOwner) return true;
  try {
    const c = getClient(Number(ctx.botData?.id || 0));
    const meta = await c?.group?.queryGroupMetadata(ctx.jid);
    const nomor = digit(ctx.sender);
    return (meta?.participants || []).some((p) => {
      if (!p.isAdmin && !p.isSuperAdmin) return false;
      if (p.jid === ctx.sender) return true;
      if (p.lid && p.lid === ctx.sender) return true;
      const pn = digit(p.phoneNumber || p.jid);
      return !!pn && pn === nomor;
    });
  } catch {
    return false;
  }
}

/** Kirim hasil aksi: DM pemain (kalau ada) + pesan grup (dengan mention). */
async function kirimHasil(ctx, hasil, m) {
  if (!hasil) return true;
  if (hasil.dmPemain && hasil.dmTeks) {
    const ok = await m.kirimDm(hasil.dmPemain, hasil.dmTeks);
    if (!ok && hasil.pesan === undefined) {
      return kirimTeks(ctx, '⚠️ Kartu gagal dikirim ke DM. Buka chat pribadi bot ini lalu ketik *.uno kartu*.', [hasil.dmPemain.jid]);
    }
  }
  if (hasil.pesan) return kirimTeks(ctx, hasil.pesan, hasil.mentions);
  return true;
}

async function kirimTeks(ctx, teks, mentions) {
  if (mentions && mentions.length) {
    const c = getClient(Number(ctx.botData?.id || 0));
    if (c) {
      try {
        await c.message.send(ctx.jid, { text: teks }, { mentions });
        return true;
      } catch (e) {
        log('kirim mention gagal', e?.message || e);
      }
    }
  }
  await ctx.reply(teks);
  return true;
}

module.exports = async function unoHandler(ctx) {
  if (!ctx.isCmd) return false;

  const botId = Number(ctx.botData?.id || 0);
  if (!botId) return false;

  const cmd = String(ctx.command || '').toLowerCase();
  if (cmd !== 'uno') return false;

  const p = ctx.botData?.prefix || '.';
  const m = mesin(botId);
  const sender = ctx.sender;
  const nama = String(ctx.pushName || digit(sender) || 'Pemain').slice(0, 24);
  const sub = String(ctx.args?.[0] || '').toLowerCase();
  const jid = ctx.jid;

  // ── di chat pribadi: cuma butuh kartu/status ─────────────────────────────
  if (!ctx.isGroup) {
    const g = m.gameDariPemain(sender);
    if (!g) {
      return kirimHasil(ctx, {
        pesan: '🎴 Kamu nggak sedang main UNO di grup mana pun.\n\n' +
          `Main di grup: ${p}uno buka, lalu ${p}uno join, lalu ${p}uno mulai.`,
      }, m);
    }
    if (['kartu', 'kartuku', 'kartuaku', 'hand'].includes(sub)) {
      return kirimHasil(ctx, m.kartuSaya(g.group, sender), m);
    }
    if (['status', 'cek', 'info'].includes(sub)) {
      const hasil = m.status(g.group);
      return kirimTeks(ctx, hasil.pesan, hasil.mentions);
    }
    return kirimHasil(ctx, m.kartuSaya(g.group, sender), m);
  }

  switch (sub) {
    case '':
    case 'info':
    case 'help':
    case 'cara':
      return kirimTeks(ctx, m.info(p));

    case 'buka':
    case 'open':
      return kirimHasil(ctx, await m.bukaLobi(jid, sender, nama, ctx.groupName || ctx.namaGrup || ''), m);

    case 'join':
    case 'gabung':
      return kirimHasil(ctx, await m.gabung(jid, sender, nama), m);

    case 'mulai':
    case 'start':
      return kirimHasil(ctx, await m.mulai(jid, sender), m);

    case 'kartu':
    case 'kartuku':
    case 'kartuaku':
    case 'hand': {
      const hasil = m.kartuSaya(jid, sender);
      return kirimHasil(ctx, hasil, m);
    }

    case 'ambil':
    case 'draw':
      return kirimHasil(ctx, await m.ambilKartu(jid, sender), m);

    case 'lewati':
    case 'pass':
    case 'skip':
      return kirimHasil(ctx, await m.lewati(jid, sender), m);

    case 'status':
    case 'cek': {
      const hasil = m.status(jid);
      return kirimTeks(ctx, hasil.pesan, hasil.mentions);
    }

    case 'batal':
    case 'stop':
    case 'hentikan':
      return kirimHasil(ctx, await m.batal(jid, sender, await adminGrup(ctx)), m);

    default:
      // Selain sub di atas dianggap kode kartu: .uno m5 / .uno hr / .uno b+
      return kirimHasil(ctx, await m.mainkan(jid, sender, sub), m);
  }
};
