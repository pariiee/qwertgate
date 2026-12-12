'use strict';

/**
 * plugins/whatsapp/15-undercover.js — Undercover (+ role Mr. White).
 *
 * Command:
 *   .uc                            cara main
 *   .uc buka                       buka lobi (grup)
 *   .uc join / keluar              ikut / batal ikut (grup)
 *   .uc mulai                      mulai game (host atau admin grup)
 *   .uc vote <nomor>               pilih tersangka saat voting (grup)
 *   .uc status                     lihat fase, giliran + pemain
 *   .uc white on|off               nyalakan/matikan Mr. White (admin grup)
 *   .uc batal                      batalkan game (host atau admin grup)
 *   .uc stop                       hentikan paksa (owner atau admin grup)
 *   .uc kartu                      kirim ulang kartu peran (DM)
 *   .uc tebak <kata>               tebakan Mr. White (DM)
 *
 * Catatan desain:
 *  - Fase bicara bergiliran: teks bebas di grup dari pemain yang sedang
 *    dipanggil dicatat jadi petunjuknya (lihat `uc.petunjuk`). Pesan yang
 *    dipakai game mengembalikan true supaya tidak dijawab fitur lain.
 *  - Dipisah dari 00-game.js supaya teks non-perintah di grup tidak "ditelan"
 *    penebak jawaban kuis; plugin urut nama file, dan 15-* jalan setelahnya.
 *  - Suara poll dibaca dari event `message_addon` (kind poll_vote), listener
 *    dipasang di klien mentah tiap bot seperti werewolf.
 *  - Timer 10 detik memanggil `prosesTempo()`: giliran/voting yang deadline-nya
 *    lewat tetap diselesaikan walau bot baru restart.
 */

const { db } = require('../../engine/store');
const { Undercover } = require('../../engine/undercover');
const { getClient, activeBots } = require('../../engine/runtime');

const PENGAWAS_MS = 10000;
const log = (...a) => console.log('[undercover]', ...a);

const mesinPerBot = new Map();
function mesin(botId) {
  const id = Number(botId);
  let m = mesinPerBot.get(id);
  if (!m) {
    m = new Undercover({ db, botId: id, log });
    mesinPerBot.set(id, m);
  }
  return m;
}

/* ── pembaca suara poll ────────────────────────────────────────────────────── */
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
      log('tempo gagal', e?.message || e);
    }
  }
}, PENGAWAS_MS);
if (typeof pengawas.unref === 'function') pengawas.unref();

/* ── util ──────────────────────────────────────────────────────────────────── */
const angka = (v) => Number(String(v ?? '').replace(/\D/g, '')) || 0;
const digit = (j) => String(j || '').replace(/\D/g, '');
const { daftarOwner } = require('../../engine/owner');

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
  if (hasil.pesan) await ctx.reply(hasil.pesan);
  return true;
}

async function bolehAdmin(ctx, sender) {
  if (digit(sender) && daftarOwner(ctx.botData).includes(digit(sender))) return true;
  return adminGrup(ctx.client, ctx.jid, sender);
}

/* ── handler ───────────────────────────────────────────────────────────────── */
module.exports = async function undercover(ctx) {
  const botId = Number(ctx.botData?.id || 0);
  if (!botId) return false;

  const uc = mesin(botId);
  const cmd = String(ctx.command || '').toLowerCase();

  // Teks bebas di grup = calon petunjuk pemain yang sedang dipanggil bot.
  if (ctx.isGroup && !ctx.isCmd && String(ctx.body || '').trim()) {
    const hasil = await uc.petunjuk(ctx.jid, ctx.sender, ctx.body);
    if (!hasil) return false;             // bukan urusan fase bicara
    if (hasil.pesan) await ctx.reply(hasil.pesan);
    return true;                          // sudah dipakai game, jangan dijawab lagi
  }

  if (cmd !== 'uc' && cmd !== 'undercover') return false;
  if (ctx.isGroup) pasangListener(getClient(botId));

  const sub = String(ctx.args?.[0] || '').toLowerCase();
  const sender = ctx.sender;
  const jid = ctx.jid;
  const nama = String(ctx.pushName || digit(sender) || 'Pemain').slice(0, 24);

  // Fase rahasia (kartu peran, tebakan Mr. White) hanya lewat DM.
  if (sub === 'kartu') {
    if (ctx.isGroup) return balas(ctx, { pesan: '🤫 Kartu peran lewat DM ke bot ini ya.' });
    return balas(ctx, await uc.kartu(sender));
  }

  if (sub === 'tebak') {
    if (ctx.isGroup) return balas(ctx, { pesan: '🤫 Tebakan lewat DM ke bot ini ya.' });
    return balas(ctx, await uc.tebak(sender, ctx.args.slice(1).join(' ')));
  }

  switch (sub) {
    case '':
    case 'info':
    case 'help':
    case 'cara':
      return balas(ctx, { pesan: uc.info() });

    case 'buka':
    case 'open':
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Lobi cuma bisa dibuka di grup.' });
      return balas(ctx, await uc.bukaLobi(jid, sender, nama));

    case 'join':
    case 'gabung':
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Join cuma bisa di grup.' });
      return balas(ctx, await uc.gabung(jid, sender, nama));

    case 'keluar':
    case 'out':
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Keluar cuma bisa di grup.' });
      return balas(ctx, await uc.keluar(jid, sender));

    case 'mulai':
    case 'start': {
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Mulai cuma bisa di grup.' });
      return balas(ctx, await uc.mulai(jid, sender, await bolehAdmin(ctx, sender)));
    }

    case 'vote': {
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Vote cuma bisa di grup.' });
      const nomor = angka(ctx.args?.[1]);
      if (!nomor) return balas(ctx, { pesan: 'Format: .uc vote <nomor pemain>' });
      return balas(ctx, await uc.vote(jid, sender, nomor));
    }

    case 'status':
      if (!ctx.isGroup) {
        const g = await uc.gameDariPemain(sender);
        if (!g) return balas(ctx, { pesan: 'Kamu tidak sedang ikut game Undercover.' });
        return balas(ctx, await uc.status(g.group_jid));
      }
      return balas(ctx, await uc.status(jid));

    case 'white': {
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Setting Mr. White diatur dari grup.' });
      if (!(await bolehAdmin(ctx, sender))) {
        return balas(ctx, { pesan: 'Hanya admin grup yang bisa mengatur Mr. White.' });
      }
      const nilai = String(ctx.args?.[1] || '').toLowerCase();
      if (!['on', 'off', 'aktif', 'nonaktif'].includes(nilai)) {
        return balas(ctx, { pesan: 'Format: .uc white on | .uc white off' });
      }
      const aktif = nilai === 'on' || nilai === 'aktif';
      await uc.uc.setting.setWhite(botId, jid, aktif);
      return balas(ctx, {
        pesan: `🤍 Mr. White ${aktif ? 'aktif' : 'nonaktif'} untuk grup ini (masuk kalau pemain ≥ 6).`,
      });
    }

    case 'batal':
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Batal cuma bisa di grup.' });
      return balas(ctx, await uc.batal(jid, sender, await bolehAdmin(ctx, sender)));

    // Stop paksa: lewati syarat host, tapi tetap terbatas owner bot / admin grup.
    case 'stop': {
      if (!ctx.isGroup) return balas(ctx, { pesan: 'Stop cuma bisa di grup.' });
      if (!(await bolehAdmin(ctx, sender))) {
        return balas(ctx, {
          pesan: '⛔ Stop paksa cuma untuk owner bot atau admin grup. Kalau kamu host, pakai *.uc batal*.',
        });
      }
      return balas(ctx, await uc.batal(jid, sender, true, 'dihentikan paksa', true));
    }

    default:
      return balas(ctx, { pesan: 'Subcommand tidak dikenal.\n\n' + uc.info() });
  }
};
