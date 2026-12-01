'use strict';

/**
 * controllers/groupController.js — manajemen grup WhatsApp dari panel.
 *
 * Semua aksi di sini DILAKUKAN OLEH BOT (nomor WA bot), bukan nomor pribadi
 * pengguna. Jadi kalau bot bukan admin grup, WhatsApp akan menolak aksinya dan
 * error-nya diteruskan apa adanya ke panel biar kelihatan sebabnya.
 */

const { pool } = require('../config/database');
const { activeBots, activeGroupsPerBot } = require('../engine/runtime');
const { ADMIN_ROLE } = require('../config/plan');

const GROUP_JID_RE = /^[0-9]{5,25}@g\.us$/;

function gagal(res, kode, pesan) {
  return res.status(kode).json({ ok: false, error: pesan });
}

// Panel boleh diakses admin (semua bot) atau pemilik bot itu sendiri.
async function botMilik(req, res) {
  const [rows] = await pool.execute(
    'SELECT id, user_id, platform, bot_name, bot_number, prefix FROM bots WHERE id = ? LIMIT 1',
    [req.params.id]
  );
  const bot = rows[0];
  if (!bot) {
    gagal(res, 404, 'Bot tidak ditemukan');
    return null;
  }
  const admin = req.user && req.user.role === ADMIN_ROLE;
  if (!admin && Number(bot.user_id) !== Number(req.user.id)) {
    gagal(res, 403, 'Bot ini bukan milik akun kamu');
    return null;
  }
  if (bot.platform !== 'whatsapp') {
    gagal(res, 400, 'Manajemen ruang hanya tersedia untuk bot WhatsApp');
    return null;
  }
  return bot;
}

function clientBot(bot) {
  return activeBots.get(bot.id) || null;
}

function jidGrup(raw) {
  let s = String(raw || '').trim();
  try { s = decodeURIComponent(s); } catch {}
  return GROUP_JID_RE.test(s) ? s : null;
}

function rapikanPeserta(p) {
  const jid = p.jid || p.id || '';
  const nomor = (jid.split('@')[0] || '').split(':')[0];
  let peran = 'member';
  if (p.isSuperAdmin || p.admin === 'superadmin') peran = 'superadmin';
  else if (p.isAdmin || p.admin === 'admin') peran = 'admin';
  return {
    jid,
    nomor,
    nama: p.name || p.notify || p.pushName || '',
    peran,
  };
}

function ringkasMeta(meta) {
  if (!meta) return null;
  const peserta = Array.isArray(meta.participants) ? meta.participants.map(rapikanPeserta) : [];
  return {
    jid: meta.id || meta.jid || '',
    nama: meta.subject || meta.name || '',
    deskripsi: meta.desc || '',
    deskripsiId: meta.descId || '',
    owner: meta.owner || '',
    dibuat: meta.creation || null,
    batasEdit: meta.restrict || null,
    batasKirim: meta.announce || null,
    jumlah: peserta.length,
    admin: peserta.filter((x) => x.peran !== 'member').length,
    peserta,
  };
}

function daftarDariCache(bot) {
  const map = new Map();

  // 1. Cache hidup di proses ini — paling baru, terisi dari event grup.
  const hidup = activeGroupsPerBot.get(bot.id);
  if (hidup instanceof Map) {
    for (const [jid, nama] of hidup) map.set(jid, nama);
  }

  // 2. Cache file — bertahan setelah restart, isinya objek jid -> nama.
  try {
    const fs = require('fs');
    const path = require('path');
    const f = path.join(process.cwd(), 'data', `active-groups-${bot.id}.json`);
    if (fs.existsSync(f)) {
      const isi = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (isi && typeof isi === 'object') {
        for (const [jid, nama] of Object.entries(isi)) {
          if (GROUP_JID_RE.test(jid)) map.set(jid, nama);
        }
      }
    }
  } catch { /* cache file rusak/tiada — abaikan */ }

  return map;
}

// GET /api/bots/:id/groups
async function listGroups(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;

    const map = daftarDariCache(bot);
    const [rows] = await pool.execute(
      'SELECT group_jid FROM group_settings WHERE bot_id = ?',
      [bot.id]
    );
    for (const r of rows) if (GROUP_JID_RE.test(r.group_jid)) map.set(r.group_jid, map.get(r.group_jid) || '');

    let daftar = [...map.entries()].map(([jid, nama]) => ({ jid, nama: nama || '(tanpa nama)' }));

    // Cache kosong (bot baru hidup / belum ada event grup): tanya langsung ke WA.
    if (daftar.length === 0 && req.query.refresh === '1') {
      const client = clientBot(bot);
      if (client && client.group?.queryAllGroups) {
        const semua = await client.group.queryAllGroups().catch(() => []);
        if (Array.isArray(semua)) {
          daftar = semua
            .map((g) => ({
              jid: g.id || g.jid || '',
              nama: g.subject || g.name || '(tanpa nama)',
            }))
            .filter((g) => GROUP_JID_RE.test(g.jid));
        }
      }
    }

    daftar.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
    return res.json({ ok: true, bot: { id: bot.id, nama: bot.bot_name, nomor: bot.bot_number }, groups: daftar });
  } catch (err) {
    console.error('[Grup] listGroups:', err);
    return gagal(res, 500, 'Gagal memuat daftar ruang');
  }
}

// GET /api/bots/:id/groups/:jid
async function detailGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid);
    if (!jid) return gagal(res, 400, 'JID ruang tidak valid');

    const client = clientBot(bot);
    if (!client) return gagal(res, 409, 'Bot sedang mati. Nyalakan bot dulu untuk mengelola ruang.');

    const meta = await client.group.queryGroupMetadata(jid).catch((e) => {
      console.error('[Grup] metadata:', e.message);
      return null;
    });
    if (!meta) return gagal(res, 502, 'Gagal mengambil data ruang dari WhatsApp');

    const [rows] = await pool.execute('SELECT * FROM group_settings WHERE bot_id = ? AND group_jid = ? LIMIT 1', [bot.id, jid]);
    const s = rows[0] || {};

    const setting = {
      welcome_on: s.welcome_on === undefined ? 1 : Number(s.welcome_on),
      bye_on: s.bye_on === undefined ? 1 : Number(s.bye_on),
      detect: Number(s.detect || 0),
      autoacc: Number(s.autoacc || 0),
      document: Number(s.document || 0),
      welcome_msg: s.welcome_msg || '',
      bye_msg: s.bye_msg || '',
      open_time: s.open_time || '',
      close_time: s.close_time || '',
      open_msg: s.open_msg || '',
      close_msg: s.close_msg || '',
      limit_daily: s.limit_daily || '',
    };

    let permintaan = [];
    if (client.group.queryMembershipApprovalRequests) {
      const r = await client.group.queryMembershipApprovalRequests(jid).catch(() => []);
      if (Array.isArray(r)) permintaan = r.map((x) => ({ jid: x.jid || x.id, nomor: String(x.jid || x.id || '').split('@')[0] }));
    }

    let linkUndangan = null;
    if (client.group.queryInviteCode) {
      const kode = await client.group.queryInviteCode(jid).catch(() => null);
      if (kode) linkUndangan = `https://chat.whatsapp.com/${kode}`;
    }

    return res.json({ ok: true, group: ringkasMeta(meta), setting, requests: permintaan, invite: linkUndangan });
  } catch (err) {
    console.error('[Grup] detailGroup:', err);
    return gagal(res, 500, 'Gagal memuat detail ruang');
  }
}

const KOLOM_SETTING = ['welcome_on', 'bye_on', 'detect', 'autoacc', 'document', 'welcome_msg', 'bye_msg', 'open_time', 'close_time', 'open_msg', 'close_msg', 'limit_daily'];
const ANGKA_SETTING = new Set(['welcome_on', 'bye_on', 'detect', 'autoacc', 'document']);

// PATCH /api/bots/:id/groups/:jid
async function simpanSetting(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid);
    if (!jid) return gagal(res, 400, 'JID ruang tidak valid');

    const isi = req.body || {};
    const kolom = [];
    const nilai = [];
    for (const k of KOLOM_SETTING) {
      if (!(k in isi)) continue;
      let v = isi[k];
      if (ANGKA_SETTING.has(k)) v = v ? 1 : 0;
      else {
        v = String(v == null ? '' : v).slice(0, k === 'limit_daily' ? 20 : 2000);
        if (v === '') v = null;
      }
      kolom.push(`${k} = ?`);
      nilai.push(v);
    }
    if (kolom.length === 0) return gagal(res, 400, 'Tidak ada setting yang dikirim');

    await pool.execute('INSERT IGNORE INTO group_settings (bot_id, group_jid) VALUES (?, ?)', [bot.id, jid]);
    nilai.push(bot.id, jid);
    await pool.execute(
      `UPDATE group_settings SET ${kolom.join(', ')} WHERE bot_id = ? AND group_jid = ?`,
      nilai
    );

    return res.json({ ok: true });
  } catch (err) {
    console.error('[Grup] simpanSetting:', err);
    return gagal(res, 500, 'Gagal menyimpan setting ruang');
  }
}

// POST /api/bots/:id/groups/:jid/aksi
async function aksiGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid);
    if (!jid) return gagal(res, 400, 'JID ruang tidak valid');

    const client = clientBot(bot);
    if (!client) return gagal(res, 409, 'Bot sedang mati. Nyalakan bot dulu.');

    const { aksi, nomor, peserta, subjek, deskripsi, mode, kode } = req.body || {};
    // Peserta bisa dikirim sebagai nomor polos (628xx) atau JID utuh.
    // Grup baru pakai JID @lid, jadi kalau JID utuh dikirim, jangan diubah —
    // kalau dipaksa @s.whatsapp.net WhatsApp balas 404 per peserta.
    const daftarPeserta = (Array.isArray(peserta) ? peserta : [peserta])
      .filter(Boolean)
      .map((n) => String(n).trim())
      .map((n) => (/@(s\.whatsapp\.net|lid|c\.us)$/i.test(n) ? n.toLowerCase() : n.replace(/[^0-9]/g, '')))
      .filter((n) => (n.includes('@') ? /^[0-9]{5,25}@/.test(n) : n.length >= 8 && n.length <= 20));

    const keJid = (n) => (n.includes('@') ? n : `${n}@s.whatsapp.net`);

    switch (aksi) {
      case 'tambah': {
        if (!daftarPeserta.length) return gagal(res, 400, 'Nomor peserta kosong');
        const hasil = await client.group.addParticipants(jid, daftarPeserta.map(keJid));
        return res.json({ ok: true, hasil });
      }
      case 'kick': {
        if (!daftarPeserta.length) return gagal(res, 400, 'Peserta yang dikeluarkan belum dipilih');
        const hasil = await client.group.removeParticipants(jid, daftarPeserta.map(keJid));
        return res.json({ ok: true, hasil });
      }
      case 'promote': {
        if (!daftarPeserta.length) return gagal(res, 400, 'Peserta yang dijadikan admin belum dipilih');
        const hasil = await client.group.promoteParticipants(jid, daftarPeserta.map(keJid));
        return res.json({ ok: true, hasil });
      }
      case 'demote': {
        if (!daftarPeserta.length) return gagal(res, 400, 'Peserta yang dicabut admin belum dipilih');
        const hasil = await client.group.demoteParticipants(jid, daftarPeserta.map(keJid));
        return res.json({ ok: true, hasil });
      }
      case 'setujui': {
        if (!daftarPeserta.length) return gagal(res, 400, 'Permintaan join tidak dipilih');
        const hasil = await client.group.approveMembershipRequests(jid, daftarPeserta.map(keJid));
        return res.json({ ok: true, hasil });
      }
      case 'tolak': {
        if (!daftarPeserta.length) return gagal(res, 400, 'Permintaan join tidak dipilih');
        const hasil = await client.group.rejectParticipants(jid, daftarPeserta.map(keJid));
        return res.json({ ok: true, hasil });
      }
      case 'open':
      case 'close': {
        // zapo cuma kenal 'announcement'/'restrict'/'ephemeral', bukan 'open'/'close'.
        // close = announcement ON (grup hanya admin yang bisa kirim).
        const nilai = mode === undefined ? aksi === 'close' : (mode === true || mode === 'true');
        await client.group.setSetting(jid, 'announcement', nilai);
        return res.json({ ok: true });
      }
      case 'subjek': {
        const s = String(subjek || '').trim().slice(0, 100);
        if (!s) return gagal(res, 400, 'Nama ruang kosong');
        await client.group.setSubject(jid, s);
        return res.json({ ok: true });
      }
      case 'deskripsi': {
        const d = String(deskripsi || '').trim().slice(0, 1000);
        const meta = await client.group.queryGroupMetadata(jid).catch(() => null);
        await client.group.setDescription(jid, d, meta?.descId);
        return res.json({ ok: true });
      }
      case 'undang': {
        const k = await client.group.queryInviteCode(jid);
        return res.json({ ok: true, link: `https://chat.whatsapp.com/${k}` });
      }
      case 'gabung': {
        const c = String(kode || '').trim().replace(/^.*chat\.whatsapp\.com\//, '');
        if (!c) return gagal(res, 400, 'Kode undangan kosong');
        const hasil = await client.group.joinGroupViaInvite(c);
        return res.json({ ok: true, hasil });
      }
      case 'keluar': {
        await client.group.leaveGroup(jid);
        await pool.execute('DELETE FROM group_settings WHERE bot_id = ? AND group_jid = ?', [bot.id, jid]);
        return res.json({ ok: true });
      }
      default:
        return gagal(res, 400, 'Aksi tidak dikenal');
    }
  } catch (err) {
    console.error('[Grup] aksiGroup:', err);
    return gagal(res, 502, `WhatsApp menolak aksi: ${err.message || 'tidak diketahui'}`);
  }
}

module.exports = { listGroups, detailGroup, simpanSetting, aksiGroup };
