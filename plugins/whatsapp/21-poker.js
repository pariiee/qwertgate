'use strict';

/**
 * plugins/whatsapp/21-poker.js — poker 5 kartu, meja hanya boleh dibuka admin.
 *
 *   .poker buka / join / mulai / tukar 1 3 5 / simpan / kartu / status / batal
 *
 * Kartu lewat DM, showdown otomatis, hadiah dari kas bot (money + XP).
 */

const { Poker } = require('../../engine/poker');
const { getClient } = require('../../engine/runtime');

const log = (...a) => console.log('[poker]', ...a);
const mesinPerBot = new Map();

function mesin(botId) {
  const id = Number(botId);
  let m = mesinPerBot.get(id);
  if (!m) {
    let db = null;
    try { db = require('../../engine/store').db; } catch { /* tanpa db: hadiah dilewati */ }
    m = new Poker({ db, botId: id, log, client: null });
    mesinPerBot.set(id, m);
  }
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
  } catch { return false; }
}

async function kirimTeks(ctx, teks, mentions) {
  if (mentions && mentions.length) {
    const c = getClient(Number(ctx.botData?.id || 0));
    if (c) {
      try { await c.message.send(ctx.jid, { text: teks }, { mentions }); return true; }
      catch (e) { log('kirim mention gagal', e?.message || e); }
    }
  }
  await ctx.reply(teks);
  return true;
}

async function kirimHasil(ctx, hasil, m) {
  if (!hasil) return true;
  if (hasil.dmPemain && hasil.dmTeks) {
    const ok = await m.kirimDm(hasil.dmPemain, hasil.dmTeks);
    if (!ok && hasil.pesan === undefined) {
      return kirimTeks(ctx, '⚠️ Kartu gagal dikirim ke DM. Buka chat pribadi bot ini lalu ketik *.poker kartu*.', [hasil.dmPemain.jid]);
    }
  }
  if (hasil.pesan) return kirimTeks(ctx, hasil.pesan, hasil.mentions);
  return true;
}

module.exports = async function pokerHandler(ctx) {
  if (!ctx.isCmd) return false;
  if (String(ctx.command || '').toLowerCase() !== 'poker') return false;

  const botId = Number(ctx.botData?.id || 0);
  if (!botId) return false;

  const p = ctx.botData?.prefix || '.';
  const m = mesin(botId);
  const sender = ctx.sender;
  const nama = String(ctx.pushName || digit(sender) || 'Pemain').slice(0, 24);
  const sub = String(ctx.args?.[0] || '').toLowerCase();
  const jid = ctx.jid;

  // ── chat pribadi ────────────────────────────────────────────────────────
  if (!ctx.isGroup) {
    const g = m.gameDariPemain(sender);
    if (!g) {
      return kirimTeks(ctx, '🃏 Kamu nggak sedang di meja poker mana pun.\n\n' +
        `Meja dibuka admin grup: ${p}poker buka`);
    }
    if (['kartu', 'kartuku', 'hand'].includes(sub)) return kirimHasil(ctx, m.kartuSaya(g.group, sender), m);
    if (['status', 'cek'].includes(sub)) { const h = m.status(g.group); return kirimTeks(ctx, h.pesan, h.mentions); }
    return kirimHasil(ctx, m.kartuSaya(g.group, sender), m);
  }

  switch (sub) {
    case '':
    case 'info':
    case 'help':
    case 'cara':
      return kirimTeks(ctx, m.info(p));

    case 'buka':
    case 'open': {
      if (!(await adminGrup(ctx))) {
        return kirimTeks(ctx, '🔒 *Meja poker cuma bisa dibuka admin grup.*\n\nMinta admin grup buka meja, atau pakai game lain: *.uno*');
      }
      return kirimHasil(ctx, await m.bukaLobi(jid, sender, nama, ctx.groupName || ''), m);
    }

    case 'join':
    case 'gabung':
      return kirimHasil(ctx, await m.gabung(jid, sender, nama), m);

    case 'mulai':
    case 'start':
      return kirimHasil(ctx, await m.mulai(jid, sender), m);

    case 'tukar':
    case 'buang':
    case 'draw':
      return kirimHasil(ctx, await m.tukar(jid, sender, ctx.args.slice(1)), m);

    case 'simpan':
    case 'stand':
    case 'keep':
      return kirimHasil(ctx, await m.simpan(jid, sender), m);

    case 'kartu':
    case 'kartuku':
    case 'hand':
      return kirimHasil(ctx, m.kartuSaya(jid, sender), m);

    case 'status':
    case 'cek': {
      const h = m.status(jid);
      return kirimTeks(ctx, h.pesan, h.mentions);
    }

    case 'batal':
    case 'stop':
    case 'tutup':
      return kirimHasil(ctx, await m.batal(jid, sender, await adminGrup(ctx)), m);

    default:
      return kirimTeks(ctx, `Format: *${p}poker* untuk cara main.`);
  }
};
