'use strict';

/**
 * controllers/groupController.js — lapisan HTTP untuk halaman "Ruang".
 *
 * Sejak Tahap 0b semua aksi bot lewat engine/botRunner.js, bukan engine
 * langsung. File ini cuma: cek login/pemilik, validasi id ruang, panggil
 * runner, lalu kirim JSON/binari. Bentuk respons TIDAK berubah.
 */

const { pool } = require('../config/database');
const { ADMIN_ROLE, SUBADMIN_ROLE } = require('../config/plan');
const runner = require('../engine/botRunner');

const GROUP_JID_RE = /^[0-9]{5,25}@g\.us$/;
const TELEGRAM_ID_RE = /^(?:-?\d{5,20}|@[A-Za-z0-9_]{5,32})$/;
const DISCORD_ID_RE = /^\d{15,25}$/;
const PLATFORM_DIDUKUNG = new Set(['whatsapp', 'telegram', 'discord']);

function gagal(res, kode, pesan) {
  return res.status(kode).json({ ok: false, error: pesan });
}

function tanggapiError(res, err, fallback) {
  const status = Number(err?.status || err?.statusCode || err?.response?.statusCode || 0);
  if (status >= 500 || !status) console.error(`[Ruang] ${fallback}:`, err);
  if (status >= 400 && status < 600) return gagal(res, status, err.message || fallback);
  return gagal(res, 500, fallback);
}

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
  if (!PLATFORM_DIDUKUNG.has(bot.platform)) {
    gagal(res, 400, 'Platform bot ini belum didukung');
    return null;
  }
  return bot;
}

function jidGrup(raw, platform) {
  let value = String(raw || '').trim();
  try { value = decodeURIComponent(value); } catch {}
  if (platform === 'whatsapp') return GROUP_JID_RE.test(value) ? value : null;
  if (platform === 'telegram') return TELEGRAM_ID_RE.test(value) ? value : null;
  if (platform === 'discord') return DISCORD_ID_RE.test(value) ? value : null;
  return null;
}

function isStaf(user) {
  return !!(user && [ADMIN_ROLE, SUBADMIN_ROLE].includes(user.role));
}

async function listGroups(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const live = await runner.listGroups(bot, { refresh: req.query.refresh === '1' });
    return res.json({
      ok: true,
      bot: { id: bot.id, nama: bot.bot_name, nomor: bot.bot_number, platform: bot.platform },
      identity: live.identity,
      groups: live.groups,
    });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal memuat daftar ruang');
  }
}

async function detailGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    const out = await runner.groupDetail(bot, jid);
    return res.json({ ok: true, ...out, bisaSewa: isStaf(req.user) });
  } catch (err) {
    console.error('[ruang-detail]', err && err.stack ? err.stack : err);
    return tanggapiError(res, err, 'Gagal memuat detail ruang');
  }
}

async function simpanSetting(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    await runner.simpanSetting(bot, jid, req.body || {});
    return res.json({ ok: true });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal menyimpan setting ruang');
  }
}

async function aksiGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    const result = await runner.groupAksi(bot, jid, req.body || {});
    return res.json({ ok: true, ...result });
  } catch (err) {
    return tanggapiError(res, err, 'Platform menolak aksi ruang');
  }
}

async function setMuteGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    const nyala = !!(req.body || {}).nyala;
    const out = await runner.setMute(bot, jid, nyala);
    return res.json({ ok: true, ...out });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal mengubah status bisukan bot');
  }
}

async function simpanProteksiGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    const body = req.body || {};
    const out = await runner.simpanProteksi(bot, jid, String(body.fitur || ''), body.nyala === true);
    return res.json({ ok: true, ...out });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal mengubah proteksi grup');
  }
}

async function perpanjangSewaGroup(req, res) {
  try {
    if (!isStaf(req.user)) return gagal(res, 403, 'Hanya admin yang bisa mengubah masa sewa');
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    const out = await runner.perpanjangSewa(bot, jid, (req.body || {}).hari);
    return res.json({ ok: true, ...out });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal memperpanjang sewa ruang');
  }
}

async function setPremiumMember(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    const out = await runner.setMemberPremium(bot, jid, req.body || {});
    return res.json({ ok: true, ...out });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal mengubah premium anggota');
  }
}

async function avatarGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return res.status(404).end();
    const gambar = await runner.groupAvatar(bot, jid);
    if (!gambar) return res.status(404).end();
    res.set({ 'Content-Type': gambar.type, 'Cache-Control': 'private, max-age=3600' });
    return res.send(gambar.buf);
  } catch (err) {
    return res.status(404).end();
  }
}

module.exports = { listGroups, detailGroup, simpanSetting, simpanProteksiGroup, aksiGroup, avatarGroup, setMuteGroup, perpanjangSewaGroup, setPremiumMember };
