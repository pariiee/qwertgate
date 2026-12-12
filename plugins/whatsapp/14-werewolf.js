'use strict';

/**
 * plugins/14-werewolf.js — Werewolf.
 *
 * Command:
 *   .ww                     cara main
 *   .ww buka                buka lobi (grup)
 *   .ww join / keluar       ikut / batal ikut (grup)
 *   .ww mulai               mulai game (pembuka lobi atau admin grup)
 *   .ww batal               batalkan game
 *   .ww status              lihat fase + pemain
 *   .ww kill/cek/obat <no>  aksi malam (lewat DM ke bot)
 *
 * Catatan desain:
 *  - Vote siang dibaca dari event `message_addon` klien zapo (kind poll_vote).
 *    Listener dipasang di klien mentah tiap bot, bukan di engine, supaya file
 *    engine tidak perlu disentuh.
 *  - Timer 10 detik memanggil `prosesTempo()`: fase yang deadline-nya lewat
 *    diselesaikan walau bot baru saja restart.
 */

const { db } = require('../../engine/store');
const { daftarOwner } = require('../../engine/owner');
const { Werewolf } = require('../../engine/werewolf');
const { getClient, activeBots } = require('../../engine/runtime');

const PENGAWAS_MS = 10000;
const log = (...a) => console.log('[werewolf]', ...a);

/** Satu mesin per bot, dibuat sekali. Klien dibaca ulang tiap kirim. */
const mesinPerBot = new Map();
function mesin(botId) {
  const id = Number(botId);
  let m = mesinPerBot.get(id);
  if (!m) {
    m = new Werewolf({ db, botId: id, log });
    mesinPerBot.set(id, m);
  }
  return m;
}

const sudahDipasang = new WeakSet();
function pasangListener(client) {
  if (!client || typeof client.on !== 'function' || sudahDipasang.has(client)) return;
  sudahDipasang.add(client);
  client.on('message_addon', async (ev) => {
    if (ev?.kind !== 'poll_vote') return;
    try {
      const botId = botIdDari(client);
      if (!botId) return;
      await mesin(botId).suaraPoll(ev);
    } catch (e) {
      log('addon gagal', e?.message || e);
    }
  });
  log('listener poll dipasang untuk bot', botIdDari(client));
}

function botIdDari(client) {
  for (const [id, c] of activeBots.entries()) if (c === client) return Number(id);
  return null;
}

/* ── pengawas waktu ────────────────────────────────────────────────────────── */
const pengawas = setInterval(async () => {
  for (const [id, client] of activeBots.entries()) {
    try {
      pasangListener(client);
      const siap = typeof client?.isConnected === 'function' ? client.isConnected() : true;
      if (!siap) continue;
      await mesin(id).sinkronKunci();
      await mesin(id).prosesTempo();
    } catch (e) {
      log('tempo gagal', e?.message || e, String(e?.stack || '').split(String.fromCharCode(10))[1]?.trim() || '');
    }
  }
}, PENGAWAS_MS);
if (typeof pengawas.unref === 'function') pengawas.unref();

/* ── util ──────────────────────────────────────────────────────────────────── */
const angka = (v) => Number(String(v ?? '').replace(/\D/g, '')) || 0;
const digit = (j) => String(j || '').replace(/\D/g, '');

async function adminGrup(client, groupJid, sender) {
  try {
    const meta = await client.group.queryGroupMetadata(groupJid);
    const nomor = digit(sender);
    return (meta?.participants || []).some((p) => {
      if (!p.isAdmin) return false;
      if (p.jid === sender) return true;
      if (p.lid && p.lid === sender) return true;
      const pn = digit(p.phoneNumber || p.jid);
      return !!pn && pn === nomor;
    });
  } catch {
    return false;
  }
}

async function balas(ctx, hasil) {
  if (!hasil) return true;
  if (hasil.sudahKirimSendiri) return true;
  if (hasil.pesan) await ctx.reply(hasil.pesan);
  return true;
}

/* ── handler ───────────────────────────────────────────────────────────────── */
module.exports = async function werewolf(ctx) {
  const cmd = String(ctx.command || '').toLowerCase();
  if (cmd !== 'ww' && cmd !== 'werewolf') return false;

  const botId = Number(ctx.botData?.id || 0);
  if (!botId) return false;

  const ww = mesin(botId);
  const sub = String(ctx.args?.[0] || '').toLowerCase();
  const sender = ctx.sender;
  const jid = ctx.jid;
  const nama = String(ctx.pushName || digit(sender) || 'Pemain').slice(0, 24);

  // Aksi malam wajib DM — poll/vote publik ada di grup, jadi aksi rahasia
  // tidak boleh lewat grup.
  // Di grup `cek` maksudnya lihat status; aksi peramal tetap lewat DM dengan nomor.
  if (sub === 'cek' && ctx.isGroup) return balas(ctx, await ww.status(jid));

  if (['kill', 'cek', 'obat'].includes(sub)) {
    if (ctx.isGroup) return balas(ctx, { pesan: '🤫 Aksi malam lewat DM ke bot ini ya, bukan di grup.' });
    return balas(ctx, await ww.aksiMalam(sender, sub, angka(ctx.args?.[1])));
  }

  if (ctx.isGroup) pasangListener(getClient(botId));

  switch (sub) {
    case '':
    case 'info':
    case 'help':
    case 'cara':
      return balas(ctx, { pesan: ww.info() });

    case 'buka':
    case 'open':
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Lobi cuma bisa dibuka di grup.' });
      return balas(ctx, await ww.bukaLobi(jid, sender, nama));

    case 'join':
    case 'gabung':
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Join cuma bisa di grup.' });
      return balas(ctx, await ww.gabung(jid, sender, nama));

    case 'keluar':
    case 'out':
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Keluar cuma bisa di grup.' });
      return balas(ctx, await ww.keluar(jid, sender));

    case 'mulai':
    case 'start': {
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Mulai cuma bisa di grup.' });
      const isAdmin = daftarOwner(ctx.botData).includes(digit(sender))
        || await adminGrup(ctx.client, jid, sender);
      return balas(ctx, await ww.mulai(jid, sender, isAdmin));
    }

    case 'batal':
    case 'stop': {
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Batal cuma bisa di grup.' });
      const isAdmin = daftarOwner(ctx.botData).includes(digit(sender))
        || await adminGrup(ctx.client, jid, sender);
      return balas(ctx, await ww.batal(jid, sender, isAdmin));
    }

    case 'status':
      if (!ctx.isGroup) {
        const gameId = await ww.gameDariPemain(sender);
        if (!gameId) return balas(ctx, { pesan: 'Kamu tidak sedang ikut game Werewolf.' });
        const g = await ww.ww.game.satu(gameId);
        return balas(ctx, await ww.status(g.group_jid));
      }
      return balas(ctx, await ww.status(jid));

    default:
      return balas(ctx, { pesan: 'Subcommand tidak dikenal.\n\n' + ww.info() });
  }
};
