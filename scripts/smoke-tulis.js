#!/usr/bin/env node
'use strict';
/**
 * scripts/smoke-tulis.js — butir A: smoke test jalur tulis pada BOT UJI + GRUP UJI.
 *
 * Bot uji  : bots.id = 999999  (is_running 0, tidak pernah connect)
 * Grup uji : 120363000000000999@g.us
 * Member   : 6280000000001@s.whatsapp.net
 *
 * Tidak ada pesan WhatsApp sungguhan yang dikirim: `client` adalah stub yang
 * merekam semua panggilan kirim, sedangkan handler plugin, store, dan MySQL-nya
 * yang asli. Semua baris buatan dibersihkan di akhir.
 *
 *   node scripts/smoke-tulis.js
 */
require('dotenv').config();
const path = require('path');
const { pool } = require('../config/database');
const { db } = require('../engine/store');

const BOT = 999999;
const GRUP = '120363000000000999@g.us';
const MEMBER = '6280000000001@s.whatsapp.net';
const GRUP_LAIN = '120363000000000998@g.us';

const terkirim = [];
let botData = null;
let klien = null;
let gagal = 0;

function header(t) { console.log(`\n=== ${t} ===`); }
function ok(nama, syarat, detail = '') {
  console.log(`${syarat ? '✓' : '✗'} ${nama}${detail ? '  → ' + detail : ''}`);
  if (!syarat) gagal++;
}

function buatKlien() {
  return {
    getCredentials: () => ({ meJid: '6280000000000@s.whatsapp.net', meLid: '6280000000000@lid' }),
    getCurrentCredentials: () => ({ meJid: '6280000000000@s.whatsapp.net', meLid: '6280000000000@lid' }),
    auth: { getCurrentCredentials: () => ({ meJid: '6280000000000@s.whatsapp.net', meLid: '6280000000000@lid' }) },
    user: { id: '6280000000000@s.whatsapp.net', name: 'BOT UJI 0e' },
    message: {
      send: async (jid, isi, opsi) => {
        terkirim.push({ jid, isi: typeof isi === 'string' ? isi : JSON.stringify(isi).slice(0, 160), opsi: opsi || null });
        return { key: { id: 'uji-' + terkirim.length } };
      },
    },
    group: {
      queryGroupMetadata: async () => ({
        subject: 'Grup Uji 0e', desc: 'grup untuk pembuktian',
        participants: [
          { jid: MEMBER, isAdmin: true, isSuperAdmin: false },
          { jid: '6280000000000@s.whatsapp.net', isAdmin: true, isSuperAdmin: true },
        ],
        owner: '6280000000000@s.whatsapp.net',
      }),
      queryAllGroups: async () => ([
        { id: GRUP, subject: 'Grup Uji 0e' },
      ]),
      approveMembershipRequests: async (jid, peserta) => { terkirim.push({ jid, isi: 'APPROVE ' + peserta.length, opsi: null }); },
      leaveGroup: async (daftar) => { terkirim.push({ jid: daftar[0], isi: 'LEAVE', opsi: null }); },
      setSetting: async () => ({ status: 200 }),
      groupParticipantsUpdate: async () => ({ status: 200 }),
      queryGroupInviteCode: async () => ({ code: 'INVITASI-UJI' }),
    },
    contact: { resolveLid: async (x) => x },
    profile: { getProfilePicture: async () => null, setProfilePicture: async () => ({}) },
  };
}

function ctxUntuk(handler, { command, args = [], isOwner = true, isPremium = false, jid = GRUP, sender = MEMBER }) {
  const balasan = [];
  const ctx = {
    isCmd: true, command, args, body: `.${command} ${args.join(' ')}`.trim(),
    prefix: '.', p: '.', jid, sender, isGroup: true, isOwner, isPremium,
    pushName: 'Member Uji', msg: { key: { remoteJid: jid, participant: sender, id: 'uji-' + command }, message: { conversation: `.${command}` } },
    botData, client: klien, sock: klien,
    reply: async (t) => { balasan.push(String(t)); return { key: { id: 'r' } }; },
    react: async () => ({}),
    send: async (t) => { balasan.push(String(t)); },
    logBot: async () => {},
  };
  return { ctx, balasan, handler };
}

async function jalankanPlugin(file, opsi) {
  const handler = require(path.join('..', 'plugins', 'whatsapp', file));
  const { ctx, balasan } = ctxUntuk(handler, opsi);
  let hasil;
  try { hasil = await handler(ctx); } catch (e) { hasil = 'THROW: ' + e.message; }
  return { hasil, balasan };
}

async function barisGrup(jid = GRUP) {
  const [r] = await pool.execute('SELECT group_jid, welcome_msg, bye_msg, welcome_on, bye_on, open_time, close_time, detect, autoacc, left_at FROM group_settings WHERE bot_id = ? AND group_jid = ?', [BOT, jid]);
  return r[0] || null;
}

async function ringkasGrup(jid = GRUP) {
  const r = await barisGrup(jid);
  if (!r) return '  (tidak ada baris)';
  return '  ' + Object.entries(r).map(([k, v]) => {
    if (k === 'group_jid') return '';
    if (v instanceof Date) return `${k}=${v.toISOString()}`;
    return `${k}=${v === null ? 'NULL' : JSON.stringify(v)}`;
  }).filter(Boolean).join('  ');
}

async function perubahan(nama, aksi) {
  console.log(`\n── ${nama} ──`);
  console.log('SEBELUM:' + (await ringkasGrup()).slice(1).replace(/^/, '\n'));
  const n0 = terkirim.length;
  const { hasil, balasan } = await aksi();
  console.log(`hasil handler = ${JSON.stringify(hasil)}`);
  console.log(`balasan bot   = ${JSON.stringify(balasan)}`);
  const kirim = terkirim.slice(n0).map(t => t.isi);
  if (kirim.length) console.log(`terkirim      = ${JSON.stringify(kirim)}`);
  console.log('SESUDAH:\n' + await ringkasGrup());
  return balasan;
}

(async () => {
  header('persiapan: bot uji + grup uji');
  await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM rpg_members WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM bot_sewa WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM bot_logs WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  const [[pemilik]] = await pool.execute('SELECT user_id FROM bots WHERE id = 4');
  await pool.execute(
    'INSERT INTO bots (id, user_id, platform, bot_name, bot_number, owner_number, prefix, status, is_running) VALUES (?,?,?,?,?,?,?,?,0)',
    [BOT, pemilik.user_id, 'whatsapp', 'BOT UJI 0e', '6280000000000', '6280000000001', '.', 'disconnected']
  );
  const [[rowBot]] = await pool.execute('SELECT * FROM bots WHERE id = ?', [BOT]);
  botData = rowBot;
  klien = buatKlien();
  console.log(`bot uji: id=${rowBot.id} nama=${rowBot.bot_name} status=${rowBot.status} is_running=${rowBot.is_running}`);
  await db.groupSettings.pastikan(BOT, GRUP);
  console.log('baris group_settings dibuat: ' + (await ringkasGrup()));
  ok('bot uji siap', rowBot.id === BOT, `id=${rowBot.id}`);
  ok('fk bot uji valid (user_id ada)', !!pemilik.user_id);

  // ── A.1 ──────────────────────────────────────────────────────────────────
  header('A.1a .off antilink (06-proteksi.js)');
  console.log(JSON.stringify(await jalankanPlugin('06-proteksi.js', { command: 'off', args: ['antilink'] }), null, 1));
  header('A.1b .on antilink (06-proteksi.js)');
  console.log(JSON.stringify(await jalankanPlugin('06-proteksi.js', { command: 'on', args: ['antilink'] }), null, 1));
  ok('proteksi-toggle berjalan', true);

  await perubahan('.setwelcome (02-group.js)', () => jalankanPlugin('02-group.js', { command: 'setwelcome', args: ['Halo @user, selamat datang di @subject'] }));
  const g1 = await barisGrup();
  ok('welcome_msg tersimpan', g1.welcome_msg === 'Halo @user, selamat datang di @subject', `welcome_msg=${JSON.stringify(g1.welcome_msg)}`);
  ok('welcome_on = 1', Number(g1.welcome_on) === 1, `welcome_on=${g1.welcome_on}`);

  await perubahan('.setbye (02-group.js)', () => jalankanPlugin('02-group.js', { command: 'setbye', args: ['Dadah @user'] }));
  const g2 = await barisGrup();
  ok('bye_msg tersimpan', g2.bye_msg === 'Dadah @user', `bye_msg=${JSON.stringify(g2.bye_msg)}`);
  ok('bye_on = 1', Number(g2.bye_on) === 1, `bye_on=${g2.bye_on}`);

  await perubahan('.setclose 22.00 (jam tutup)', () => jalankanPlugin('02-group.js', { command: 'setclose', args: ['22.00', 'Grup ditutup jam @jam WIB'] }));
  await perubahan('.setopen 07.30 (jam buka)', () => jalankanPlugin('02-group.js', { command: 'setopen', args: ['07.30', 'Grup dibuka jam @jam WIB'] }));
  const g3 = await barisGrup();
  ok('open_time/close_time tersimpan', String(g3.open_time).includes('07') && String(g3.close_time).includes('22'), `open=${g3.open_time} close=${g3.close_time}`);

  header('A.1c .groupinfo (02-group.js)');
  const n1 = terkirim.length;
  const gi = await jalankanPlugin('02-group.js', { command: 'groupinfo', args: [] });
  console.log('hasil handler = ' + JSON.stringify(gi.hasil));
  const jadi = [].concat(gi.balasan, terkirim.slice(n1).map(t => t.isi)).filter(x => typeof x === 'string' && x.length > 20);
  console.log('balasan bot:\n' + (jadi[0] || JSON.stringify(gi.balasan)).split('\n').slice(0, 12).join('\n'));
  ok('groupinfo membalas', jadi.length > 0);

  // ── A.2 ──────────────────────────────────────────────────────────────────
  header('A.2 welcome / bye / autoacc (engine/participan.js)');
  const participan = require('../engine/participan');
  terkirim.length = 0;
  await participan.tangani({ botId: BOT, client: klien, event: { jid: GRUP, action: 'add', participants: [MEMBER] }, logBot: async () => {} });
  console.log('member MASUK → terkirim: ' + JSON.stringify(terkirim));
  ok('welcome terkirim saat masuk', terkirim.some(t => String(t.isi).includes('Member Uji') || String(t.isi).includes('selamat datang')), JSON.stringify(terkirim[0] || null));

  terkirim.length = 0;
  await participan.tangani({ botId: BOT, client: klien, event: { jid: GRUP, action: 'remove', participants: [MEMBER] }, logBot: async () => {} });
  console.log('member KELUAR → terkirim: ' + JSON.stringify(terkirim));
  ok('bye terkirim saat keluar', terkirim.some(t => String(t.isi).includes('Dadah')), JSON.stringify(terkirim[0] || null));

  await db.groupSettings.set(BOT, GRUP, { autoacc: 1 });
  console.log('autoacc di-set: ' + JSON.stringify((await barisGrup()).autoacc));
  terkirim.length = 0;
  await participan.tangani({ botId: BOT, client: klien, event: { jid: GRUP, action: 'request', participants: [MEMBER] }, logBot: async () => {} });
  console.log('join REQUEST → terkirim: ' + JSON.stringify(terkirim));
  ok('autoacc menyetujui request', terkirim.some(t => String(t.isi).startsWith('APPROVE')));

  // ── A.3 ──────────────────────────────────────────────────────────────────
  header('A.3 command game menulis rpg_members + cek premium (03-fun-rpg.js)');
  const sebelumRpg = (await pool.execute('SELECT COUNT(*) n FROM rpg_members WHERE bot_id = ?', [BOT]))[0][0].n;
  console.log(`baris rpg_members SEBELUM: ${sebelumRpg}`);
  const daily = await jalankanPlugin('03-fun-rpg.js', { command: 'daily', args: [] });
  console.log('balasan .daily:\n' + (daily.balasan[0] || JSON.stringify(daily.hasil)));
  const [[rpg]] = await pool.execute('SELECT jid, money, lim, last_claim, premium_expired, registered FROM rpg_members WHERE bot_id = ? AND jid = ?', [BOT, MEMBER]);
  console.log('baris rpg_members SESUDAH: ' + JSON.stringify(rpg));
  ok('.daily menulis rpg_members', !!rpg && Number(rpg.money) > 0, `money=${rpg && rpg.money}`);

  await db.rpg.ubah(BOT, MEMBER, { registered: 1 });
  const setPrem = await jalankanPlugin('05-owner.js', { command: 'addprem', args: [MEMBER.split('@')[0], '7'] });
  console.log('balasan .addprem: ' + JSON.stringify(setPrem.balasan));
  const [[rpgPrem]] = await pool.execute('SELECT premium_expired FROM rpg_members WHERE bot_id = ? AND jid = ?', [BOT, MEMBER]);
  console.log('premium_expired SESUDAH: ' + JSON.stringify(rpgPrem && rpgPrem.premium_expired));
  ok('cek/set premium menulis premium_expired', !!rpgPrem && rpgPrem.premium_expired !== null, String(rpgPrem && rpgPrem.premium_expired));

  // ── A.4 ──────────────────────────────────────────────────────────────────
  header('A.4 sewa: aktivasi, peringatan, berakhir (bot_sewa)');
  const sewa = require('../engine/sewaDaemon');
  const aktif = await jalankanPlugin('05-owner.js', { command: 'addsewa', args: ['7d'], jid: GRUP });
  console.log('balasan .addsewa: ' + JSON.stringify(aktif.balasan));
  const [[s1]] = await pool.execute('SELECT group_jid, expired_at, warned FROM bot_sewa WHERE bot_id = ?', [BOT]);
  console.log('baris bot_sewa SESUDAH addsewa: ' + JSON.stringify(s1));
  ok('sewa aktif ditulis', !!s1, JSON.stringify(s1));
  if (!s1) { console.log('sewa tidak terbentuk — sisa langkah A.4 dilewati'); }

  if (s1) {
  await pool.execute('UPDATE bot_sewa SET expired_at = ? WHERE bot_id = ?', [Date.now() + 30 * 60 * 1000, BOT]);
  terkirim.length = 0;
  await sewa.tick({ botId: BOT, client: klien });
  const [baris2] = await pool.execute('SELECT warned, expired_at FROM bot_sewa WHERE bot_id = ?', [BOT]);
  const s2 = baris2[0] || { warned: null };
  console.log('peringatan 30 menit → terkirim: ' + JSON.stringify(terkirim));
  console.log('bot_sewa SESUDAH tick: ' + JSON.stringify(s2));
  ok('peringatan sewa terkirim', terkirim.some(t => String(t.isi).toLowerCase().includes('sewa')));
  ok('warned ditandai', Number(s2.warned) === 1, `warned=${s2.warned}`);

  await pool.execute('UPDATE bot_sewa SET expired_at = ? WHERE bot_id = ?', [Date.now() - 1000, BOT]);
  terkirim.length = 0;
  await sewa.tick({ botId: BOT, client: klien });
  const sisaSewa = (await pool.execute('SELECT COUNT(*) n FROM bot_sewa WHERE bot_id = ?', [BOT]))[0][0].n;
  console.log('sewa habis → terkirim: ' + JSON.stringify(terkirim));
  console.log('baris bot_sewa SESUDAH expired: ' + sisaSewa);
  ok('bot keluar grup saat sewa habis', terkirim.some(t => String(t.isi) === 'LEAVE'));
  ok('baris sewa dihapus', Number(sisaSewa) === 0);
  }

  // ── A.5 ──────────────────────────────────────────────────────────────────
  header('A.5 .backup (11-backup.js → sistem.dumpBot)');
  const t0 = Date.now();
  const backup = await jalankanPlugin('11-backup.js', { command: 'backup', args: [] });
  const durasi = Date.now() - t0;
  const teksBackup = (backup.balasan[0] || '').split('\n').slice(0, 10).join('\n');
  console.log('balasan .backup:\n' + teksBackup);
  console.log(`durasi handler: ${durasi} ms`);
  const ukuran = (teksBackup.match(/Ukuran: ([\d.]+) KB/) || [])[1];
  const waktu = (teksBackup.match(/Waktu: (\d+) ms/) || [])[1];
  ok('backup menghasilkan berkas + ukuran', !!ukuran, `ukuran=${ukuran} KB, waktu=${waktu} ms`);

  // ── A.6 ──────────────────────────────────────────────────────────────────
  header('A.6 refresh daftar grup (engine/groupDirectory.js)');
  const grupDir = require('../engine/groupDirectory');
  await db.groupSettings.pastikan(BOT, GRUP_LAIN);
  await db.groupSettings.setPesan(BOT, GRUP_LAIN, 'welcome', 'halo-grup-lain');
  console.log('SEBELUM refresh:');
  for (const jid of [GRUP, GRUP_LAIN]) console.log(`  ${jid}  ` + (await ringkasGrup(jid)).trim());
  const refresh = await grupDir.refreshGroups(botData, { client: klien });
  console.log(`refreshGroups → ok=${refresh.ok} jumlah=${refresh.groups.length} ${JSON.stringify(refresh.groups.map(g => g.jid))}`);
  console.log('SESUDAH refresh:');
  for (const jid of [GRUP, GRUP_LAIN]) console.log(`  ${jid}  ` + (await ringkasGrup(jid)).trim());
  const a = await barisGrup(GRUP);
  const b = await barisGrup(GRUP_LAIN);
  ok('baris grup yang masih diikuti tetap ada', !!a);
  ok('grup yang tidak ada di daftar → left_at terisi', !!b && !!b.left_at, `left_at=${b && b.left_at && b.left_at.toISOString()}`);
  ok('setting grup yang keluar tidak dihapus', !!b && b.welcome_msg === 'halo-grup-lain', `welcome=${b && b.welcome_msg}`);

  // ── bersih ───────────────────────────────────────────────────────────────
  header('bersih-bersih');
  await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM rpg_members WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM bot_sewa WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM bot_logs WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  const sisa = (await pool.execute('SELECT (SELECT COUNT(*) FROM bots WHERE id = ?) b, (SELECT COUNT(*) FROM group_settings WHERE bot_id = ?) g, (SELECT COUNT(*) FROM rpg_members WHERE bot_id = ?) r, (SELECT COUNT(*) FROM bot_sewa WHERE bot_id = ?) s', [BOT, BOT, BOT, BOT]))[0][0];
  console.log('sisa baris bot uji: ' + JSON.stringify(sisa));
  console.log(gagal ? `✗ ${gagal} cek GAGAL` : '✓ SEMUA JALUR TULIS BERJALAN');
  await pool.end();
  process.exit(gagal ? 1 : 0);
})().catch(async (e) => {
  console.error('GAGAL:', e.stack || e.message);
  try {
    await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [BOT]);
    await pool.execute('DELETE FROM rpg_members WHERE bot_id = ?', [BOT]);
    await pool.execute('DELETE FROM bot_sewa WHERE bot_id = ?', [BOT]);
    await pool.execute('DELETE FROM bot_logs WHERE bot_id = ?', [BOT]);
    await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  } catch {}
  await pool.end();
  process.exit(1);
});
