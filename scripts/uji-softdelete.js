#!/usr/bin/env node
'use strict';
/**
 * scripts/uji-softdelete.js — butir C: verifikasi soft delete group_settings.
 *
 * Memakai bot uji 999999 + JID grup uji; semua baris dihapus di akhir.
 * Tidak menyentuh setting grup pelanggan (WHERE selalu bot_id = 999999,
 * kecuali purge global yang memang lintas bot).
 *
 *   node scripts/uji-softdelete.js
 */
require('dotenv').config();
const { execFileSync } = require('child_process');
const { db } = require('../engine/store');
const { pool } = require('../config/database');

const BOT = 999999;
const AKTIF = '120363000000000901@g.us';
const KELUAR8 = '120363000000000902@g.us';
const KELUAR6 = '120363000000000903@g.us';
const KELUAR9 = '120363000000000904@g.us';
const KELUAR5 = '120363000000000905@g.us';
const REJOIN = '120363000000000906@g.us';

let gagal = 0;
function cek(nama, syarat, detail = '') {
  console.log(`${syarat ? '✓' : '✗'} ${nama}${detail ? '  → ' + detail : ''}`);
  if (!syarat) gagal++;
}

async function baris(jid) {
  const [rows] = await pool.execute(
    'SELECT group_jid, welcome_msg, bye_msg, left_at FROM group_settings WHERE bot_id = ? AND group_jid = ?',
    [BOT, jid]
  );
  return rows[0] || null;
}

async function siapkan() {
  // group_settings punya FK ke bots.id → baris bot uji sementara (dihapus di akhir).
  const [[pemilik]] = await pool.execute('SELECT user_id FROM bots WHERE id = 4');
  await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  await pool.execute(
    'INSERT INTO bots (id, user_id, platform, bot_name, status, is_running) VALUES (?,?,?,?,?,0)',
    [BOT, pemilik.user_id, 'whatsapp', 'BOT UJI softdelete', 'disconnected']
  );
  await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [BOT]);
  for (const jid of [AKTIF, KELUAR8, KELUAR6, KELUAR9, KELUAR5, REJOIN]) {
    await db.groupSettings.pastikan(BOT, jid);
    await db.groupSettings.setPesan(BOT, jid, 'welcome', `halo-${jid.slice(13, 16)}`);
    await db.groupSettings.setPesan(BOT, jid, 'bye', `bye-${jid.slice(13, 16)}`);
  }
  for (const [jid, hari] of [[KELUAR8, 8], [KELUAR9, 9], [KELUAR5, 5]]) {
    await pool.execute(
      'UPDATE group_settings SET left_at = DATE_SUB(NOW(), INTERVAL ? DAY) WHERE bot_id = ? AND group_jid = ?',
      [hari, BOT, jid]
    );
  }
  await db.groupSettings.tandaiKeluar(BOT, KELUAR6);
}

(async () => {
  await siapkan();
  console.log('— baris awal (bot uji) —');
  for (const jid of [AKTIF, KELUAR8, KELUAR6, KELUAR9, KELUAR5, REJOIN]) {
    const r = await baris(jid);
    console.log(`  ${jid}  welcome=${r.welcome_msg}  left_at=${r.left_at ? r.left_at.toISOString() : 'NULL'}`);
  }

  console.log('\nC1) get() tidak mengembalikan baris ber-left_at');
  const gAktif = await db.groupSettings.get(BOT, AKTIF);
  const gKeluar = await db.groupSettings.get(BOT, KELUAR8);
  const gKeluarKhusus = await db.groupSettings.get(BOT, KELUAR8, { termasukKeluar: true });
  cek('get(aktif) mengembalikan baris', !!gAktif, `welcome=${gAktif && gAktif.welcome_msg}`);
  cek('get(keluar) = undefined', gKeluar === undefined);
  cek('get(keluar,{termasukKeluar}) mengembalikan baris', !!gKeluarKhusus, `left_at=${gKeluarKhusus && gKeluarKhusus.left_at && gKeluarKhusus.left_at.toISOString()}`);

  console.log('\nC2) bot masuk lagi → left_at dikosongkan, setting lama kembali');
  await pool.execute('UPDATE group_settings SET left_at = NOW() WHERE bot_id = ? AND group_jid = ?', [BOT, REJOIN]);
  const sebelumRejoin = await baris(REJOIN);
  await db.groupSettings.setPesan(BOT, REJOIN, 'bye', 'bye-baru');
  const sesudahRejoin = await baris(REJOIN);
  cek('sebelum rejoin left_at terisi', !!sebelumRejoin.left_at);
  cek('sesudah setPesan left_at = NULL', sesudahRejoin.left_at === null, `left_at=${sesudahRejoin.left_at}`);
  cek('welcome lama tetap ada', sesudahRejoin.welcome_msg === sebelumRejoin.welcome_msg, `welcome=${sesudahRejoin.welcome_msg}`);
  cek('bye baru tersimpan', sesudahRejoin.bye_msg === 'bye-baru', `bye=${sesudahRejoin.bye_msg}`);

  console.log('\nC3) purge 7 hari: hanya baris > 7 hari');
  await db.groupSettings.bersihkanKeluar();
  const p9 = await baris(KELUAR9);
  const p8 = await baris(KELUAR8);
  const p5 = await baris(KELUAR5);
  const pAktif = await baris(AKTIF);
  cek('baris left_at 9 hari dihapus', p9 === null);
  cek('baris left_at 5 hari tetap', !!p5, `left_at=${p5 && p5.left_at && p5.left_at.toISOString()}`);
  cek('baris aktif tetap', !!pAktif);
  console.log(`  (catatan: 8 hari ikut terhapus? ${p8 === null ? 'ya' : 'tidak'})`);

  console.log('\nC3b) purge hanya di proses panel');
  const anak = (env) => execFileSync(process.execPath, ['-e',
    "const m=require('./config/multiNode');console.log(`peran=${m.peran} panel=${m.panel}`);"],
    { cwd: process.cwd(), env: { ...process.env, MULTI_NODE: '1', ...env }, encoding: 'utf8' }).trim();
  const sebagaiNode = anak({ PERAN: 'node', NODE_ID: 'node-uji' });
  const sebagaiPanel = anak({ PERAN: '', NODE_ID: '' });
  console.log(`  MULTI_NODE=1 PERAN=node   → ${sebagaiNode}`);
  console.log(`  MULTI_NODE=1 (tanpa PERAN) → ${sebagaiPanel}`);
  cek('node tidak menjalankan purge', sebagaiNode.includes('panel=false'));
  cek('panel menjalankan purge', sebagaiPanel.includes('panel=true'));

  console.log('\nC4) daftar grup kosong / error tidak menandai apa pun');
  const grupDir = require('../engine/groupDirectory');
  const botUji = { id: BOT, platform: 'whatsapp', bot_number: '6280000000000' };
  const klienKosong = {
    getCredentials: () => ({ meJid: '6280000000000@s.whatsapp.net' }),
    group: { queryAllGroups: async () => [] },
  };
  const klienError = {
    getCredentials: () => ({ meJid: '6280000009999@s.whatsapp.net' }),
    group: { queryAllGroups: async () => { throw new Error('platform mati'); } },
  };
  const hitungKeluar = async () => Number(
    (await pool.execute('SELECT COUNT(*) n FROM group_settings WHERE bot_id = ? AND left_at IS NOT NULL', [BOT]))[0][0].n
  );
  const awalKeluar = await hitungKeluar();
  await db.groupSettings.tandaiKeluarKecuali(BOT, []); // daftar kosong langsung
  const semuaKosong = await hitungKeluar();
  cek('tandaiKeluarKecuali([]) tidak menandai', semuaKosong === awalKeluar, `sebelum=${awalKeluar} sesudah=${semuaKosong}`);

  let errDaftar = null;
  try { await grupDir.refreshGroups(botUji, { client: klienError }); } catch (e) { errDaftar = e.message; }
  const setelahError = await hitungKeluar();
  cek('refresh dengan platform error melempar error', !!errDaftar, errDaftar || 'tidak melempar');
  cek('error tidak menandai baris baru', setelahError === awalKeluar, `sebelum=${awalKeluar} sesudah=${setelahError}`);

  const hasilKosong = await grupDir.refreshGroups(botUji, { client: klienKosong });
  const setelahKosong = await hitungKeluar();
  cek('refresh daftar kosong tidak melempar', hasilKosong.ok === true, `groups=${hasilKosong.groups.length}`);
  cek('daftar kosong tidak menandai baris', setelahKosong === awalKeluar, `sebelum=${awalKeluar} sesudah=${setelahKosong}`);

  await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [BOT]);
  await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  const sisa = (await pool.execute('SELECT COUNT(*) n FROM group_settings WHERE bot_id = ?', [BOT]))[0][0].n;
  console.log(`\nbersih: baris bot uji tersisa = ${sisa}`);
  console.log(gagal ? `✗ ${gagal} cek GAGAL` : '✓ SEMUA CEK SOFT DELETE LOLOS');
  await pool.end();
  process.exit(gagal ? 1 : 0);
})().catch(async (e) => {
  console.error('GAGAL:', e.stack || e.message);
  try {
    await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [BOT]);
    await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  } catch {}
  process.exit(1);
});
