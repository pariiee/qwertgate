'use strict';

const fs = require('fs');
const path = require('path');
const { pool } = require('../config/database');
const { activeBots, activeGroupsPerBot } = require('./runtime');

const CACHE_DIR = path.resolve(process.env.GROUP_CACHE_DIR || path.join(process.cwd(), 'data'));
const COOLDOWN_MS = 5000;
const inflight = new Map();
const latest = new Map();
const epochs = new Map();
const telegramRequests = new Map();
const syncTimers = new Map();
const replacementChains = new Map();
const pendingInvalidations = new Map();
let wsBroadcast = () => {};

function setWsBroadcast(fn) { wsBroadcast = typeof fn === 'function' ? fn : () => {}; }
function broadcast(botId, type, payload) {
  wsBroadcast({ botId, type, payload, ts: Date.now() });
}

function cacheError(message, status = 503) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function identityFor(bot, client) {
  if (bot.platform === 'discord') {
    return String(client?.user?.id || bot.bot_username || bot.bot_number || '').trim();
  }
  if (bot.platform === 'telegram') {
    return String(client?.me?.username || bot.bot_number || bot.bot_username || client?.me?.id || '').replace(/^@/, '').trim();
  }
  return String(client?.getCredentials?.()?.meJid || bot.bot_number || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function clientFor(bot, supplied) {
  if (supplied) return supplied;
  if (bot.platform === 'discord') return require('./discordEngine').activeDiscordBots.get(bot.id) || null;
  return activeBots.get(bot.id) || null;
}

function assertClientReady(bot, client) {
  if (bot.platform === 'whatsapp') {
    if (!client || typeof client.group?.queryAllGroups !== 'function') throw cacheError('Bot WhatsApp sedang offline atau reconnect. Coba lagi setelah status connected.', 503);
    return;
  }
  if (bot.platform === 'telegram') {
    if (!client?.instance || typeof client.instance.getChatMember !== 'function') throw cacheError('Bot Telegram sedang offline atau reconnect. Coba lagi setelah status connected.', 503);
    return;
  }
  if (bot.platform === 'discord') {
    const notReady = !client?.user || !client?.guilds?.cache || client.ws?.destroyed ||
      (typeof client.isReady === 'function' && !client.isReady());
    if (notReady) throw cacheError('Bot Discord sedang offline atau reconnect. Coba lagi setelah status connected.', 503);
  }
}

function cacheFile(botId) {
  return path.join(CACHE_DIR, `live-groups-${botId}.json`);
}

function legacyCacheFile(botId) {
  return path.join(CACHE_DIR, `active-groups-${botId}.json`);
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
  fs.renameSync(tmp, file);
}

function withReplacementLock(botId, fn) {
  const previous = replacementChains.get(botId) || Promise.resolve();
  const run = previous.catch(() => {}).then(fn);
  replacementChains.set(botId, run);
  return run.finally(() => {
    if (replacementChains.get(botId) === run) replacementChains.delete(botId);
  });
}

function assertEpoch(botId, epoch) {
  if ((epochs.get(botId) || 0) !== epoch) throw cacheError('Daftar ruang berubah saat sinkronisasi. Coba lagi.', 409);
}

async function replaceCache(bot, identity, groups, epoch) {
  return withReplacementLock(bot.id, async () => {
    assertEpoch(bot.id, epoch);
    activeGroupsPerBot.set(bot.id, new Map(groups.map(group => [group.jid, group.nama])));
    writeJson(legacyCacheFile(bot.id), Object.fromEntries(groups.map(group => [group.jid, group.nama])));
    writeJson(cacheFile(bot.id), {
      botId: bot.id,
      platform: bot.platform,
      identity,
      updatedAt: Date.now(),
      groups,
    });

    assertEpoch(bot.id, epoch);
    const settingKeys = [...new Set(groups.flatMap(group => [
      group.jid,
      group.username || null,
      group.username ? `@${String(group.username).replace(/^@/, '')}` : null,
    ].filter(Boolean)))];
    if (settingKeys.length) {
      const placeholders = settingKeys.map(() => '?').join(',');
      await pool.execute(
        `DELETE FROM group_settings WHERE bot_id = ? AND group_jid NOT IN (${placeholders})`,
        [bot.id, ...settingKeys]
      );
    } else {
      await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [bot.id]);
    }
    assertEpoch(bot.id, epoch);
  });
}

function avatarFor(botId, jid) {
  return `/api/bots/${botId}/groups/${encodeURIComponent(jid)}/avatar?v=1`;
}

async function fetchWhatsapp(bot, client) {
  if (!client || typeof client.group?.queryAllGroups !== 'function') {
    throw cacheError('Bot WhatsApp sedang offline atau reconnect. Coba lagi setelah status connected.');
  }
  let rows;
  try { rows = await client.group.queryAllGroups(); }
  catch (error) {
    throw cacheError(`WhatsApp sedang offline atau reconnect. Coba lagi setelah status connected.`, 503);
  }
  return rows
    .map(group => {
      const jid = String(group.id || group.jid || '');
      const ids = new Set();
      for (const p of Array.isArray(group.participants) ? group.participants : []) {
        const pid = String(p?.jid || p?.id || '');
        if (/^\d{5,25}@(s\.whatsapp\.net|lid)$/.test(pid)) ids.add(pid);
      }
      return {
        jid,
        nama: group.subject || group.name || '(tanpa nama)',
        jumlah: ids.size,
        username: null,
        avatar: avatarFor(bot.id, jid),
      };
    })
    .filter(group => /^[0-9]{5,25}@g\.us$/.test(group.jid));
}

function telegramMissing(error) {
  const status = Number(error?.response?.statusCode || error?.statusCode || error?.status || 0);
  return status === 403 || status === 404 || /chat not found|bot was kicked|bot is not a member|user not found/i.test(String(error?.message || ''));
}

async function telegramCandidates(botId) {
  const ids = new Set();
  const { tgActiveGroups } = require('./telegramEngine');
  for (const id of tgActiveGroups.get(botId) || []) ids.add(String(id));
  for (const id of activeGroupsPerBot.get(botId)?.keys() || []) ids.add(String(id));
  try {
    const file = legacyCacheFile(botId);
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const id of Object.keys(saved || {})) ids.add(String(id));
    }
  } catch {}
  for (const table of ['group_settings', 'bot_sewa']) {
    const [rows] = await pool.execute(`SELECT DISTINCT group_jid FROM ${table} WHERE bot_id = ?`, [botId]);
    for (const row of rows) ids.add(String(row.group_jid));
  }
  return [...ids].filter(id => /^-?\d{5,20}$/.test(id) || /^@[A-Za-z0-9_]{5,32}$/.test(id));
}

async function fetchTelegram(bot, client) {
  const api = client?.instance;
  if (!api || typeof api.getChat !== 'function' || typeof api.getChatMember !== 'function') {
    throw cacheError('Bot Telegram sedang offline atau reconnect. Coba lagi setelah status connected.');
  }
  const me = client.me || (typeof api.getMe === 'function' ? await api.getMe() : null);
  if (!me?.id) throw cacheError('Identitas akun Telegram belum siap. Coba lagi setelah reconnect.');
  const groups = new Map();
  for (const id of await telegramCandidates(bot.id)) {
    try {
      const chat = await api.getChat(id);
      if (!['group', 'supergroup'].includes(chat.type)) continue;
      const membership = await api.getChatMember(id, me.id);
      const status = membership.status;
      const member = ['creator', 'administrator', 'member'].includes(status) || (status === 'restricted' && membership.is_member === true);
      if (!member) continue;
      const jumlah = await api.getChatMemberCount(id);
      const gid = String(chat.id || id);
      groups.set(gid, {
        jid: gid,
        nama: chat.title || '(tanpa nama)',
        jumlah: Number(jumlah || 0),
        username: chat.username || null,
        avatar: avatarFor(bot.id, gid),
      });
    } catch (error) {
      if (telegramMissing(error)) continue;
      throw cacheError(`Telegram sedang tidak bisa memverifikasi ruang: ${error.message || 'gangguan jaringan'}`);
    }
  }
  return [...groups.values()];
}

function fetchDiscord(bot, client) {
  if (!client?.guilds?.cache || typeof client.guilds.cache.values !== 'function') {
    throw cacheError('Bot Discord sedang offline atau reconnect. Coba lagi setelah status connected.');
  }
  return [...client.guilds.cache.values()].map(guild => {
    const jid = String(guild.id);
    return {
      jid,
      nama: guild.name || '(tanpa nama)',
      jumlah: Number(guild.memberCount || 0),
      username: guild.vanityURLCode || null,
      avatar: avatarFor(bot.id, jid),
    };
  });
}

async function getGroupAvatarUrl(bot, jid, client) {
  if (!client) return null;
  if (bot.platform === 'whatsapp') {
    const prof = client.profile;
    if (!prof || typeof prof.getProfilePicture !== 'function') return null;
    const pic = await prof.getProfilePicture(jid, 'image');
    return pic && pic.url ? String(pic.url) : null;
  }
  if (bot.platform === 'telegram') {
    const api = client.instance;
    if (!api || typeof api.getChat !== 'function' || typeof api.getFileLink !== 'function') return null;
    const chat = await api.getChat(jid);
    const fileId = chat?.photo?.big_file_id || chat?.photo?.small_file_id;
    return fileId ? await api.getFileLink(fileId) : null;
  }
  if (bot.platform === 'discord') {
    const guild = client.guilds?.cache?.get?.(jid);
    return guild && typeof guild.iconURL === 'function'
      ? guild.iconURL({ size: 128, extension: 'png' })
      : null;
  }
  return null;
}

async function refreshGroups(bot, options = {}) {
  const pending = pendingInvalidations.get(bot.id);
  if (pending) await pending.catch(() => {});
  const client = clientFor(bot, options.client);
  assertClientReady(bot, client);
  const identity = identityFor(bot, client);
  if (!identity) throw cacheError('Identitas akun bot belum tersedia.', 409);
  const key = `${bot.id}:${bot.platform}:${identity}`;
  if (inflight.has(key)) return inflight.get(key);
  const cached = latest.get(key);
  if (cached && Date.now() - cached.cachedAt < COOLDOWN_MS) return cached;
  const epoch = epochs.get(bot.id) || 0;

  const promise = (async () => {
    let groups;
    if (bot.platform === 'whatsapp') groups = await fetchWhatsapp(bot, client);
    else if (bot.platform === 'telegram') groups = await fetchTelegram(bot, client);
    else if (bot.platform === 'discord') groups = await fetchDiscord(bot, client);
    else throw cacheError('Platform ini belum didukung.', 400);
    assertEpoch(bot.id, epoch);
    groups.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
    await replaceCache(bot, identity, groups, epoch);
    const result = { ok: true, identity, groups, cachedAt: Date.now(), cooldownMs: COOLDOWN_MS };
    latest.set(key, result);
    broadcast(bot.id, 'groups', { identity, groups, cachedAt: result.cachedAt });
    return result;
  })();
  inflight.set(key, promise);
  try { return await promise; }
  finally { if (inflight.get(key) === promise) inflight.delete(key); }
}

async function invalidateGroups(botId, options = {}) {
  epochs.set(botId, (epochs.get(botId) || 0) + 1);
  clearTimeout(syncTimers.get(botId));
  syncTimers.delete(botId);
  for (const key of latest.keys()) if (key.startsWith(`${botId}:`)) latest.delete(key);
  for (const key of inflight.keys()) if (key.startsWith(`${botId}:`)) inflight.delete(key);

  const run = withReplacementLock(botId, async () => {
    activeGroupsPerBot.set(botId, new Map());
    if (options.deleteFiles) {
      for (const file of [cacheFile(botId), legacyCacheFile(botId)]) {
        try { fs.rmSync(file, { force: true }); } catch {}
      }
    }
    if (options.clearObserved) {
      try { require('./telegramEngine').tgActiveGroups.get(botId)?.clear(); } catch {}
    }
    if (options.deleteSettings) await pool.execute('DELETE FROM group_settings WHERE bot_id = ?', [botId]);
    if (options.status) broadcast(botId, 'status', options.status);
    if (options.broadcast) broadcast(botId, 'groups', { groups: [], cleared: true });
  });
  pendingInvalidations.set(botId, run);
  try { await run; }
  finally { if (pendingInvalidations.get(botId) === run) pendingInvalidations.delete(botId); }
}

function requestKey(botId, jid) { return `${botId}:${jid}`; }

let tabelTelegramSiap = null;
function pastikanTabelTelegram() {
  if (!tabelTelegramSiap) {
    tabelTelegramSiap = pool.execute(`
      CREATE TABLE IF NOT EXISTS telegram_join_requests (
        bot_id INT NOT NULL,
        chat_id VARCHAR(32) NOT NULL,
        user_id VARCHAR(32) NOT NULL,
        username VARCHAR(255) DEFAULT NULL,
        nama VARCHAR(255) DEFAULT NULL,
        waktu BIGINT DEFAULT NULL,
        PRIMARY KEY (bot_id, chat_id, user_id),
        KEY idx_waktu (bot_id, chat_id, waktu)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((error) => {
      tabelTelegramSiap = null;
      console.error('[telegram] gagal menyiapkan tabel join request:', error.message);
    });
  }
  return tabelTelegramSiap;
}

function simpanTelegramRequest(botId, jid, data) {
  pastikanTabelTelegram().then(() => pool.execute(
    `INSERT INTO telegram_join_requests (bot_id, chat_id, user_id, username, nama, waktu)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE username=VALUES(username), nama=VALUES(nama), waktu=VALUES(waktu)`,
    [botId, String(jid), data.jid, data.username, data.nama, data.waktu]
  )).catch((error) => console.error('[telegram] gagal menyimpan join request:', error.message));
}

function recordTelegramRequest(botId, jid, request) {
  const user = request?.user || request?.from || request || {};
  if (!user.id) return;
  const nama = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id);
  const waktuMentah = Number(request?.date || request?.waktu || 0);
  const waktu = waktuMentah > 1e12 ? Math.floor(waktuMentah / 1000) : (waktuMentah || Math.floor(Date.now() / 1000));
  const data = {
    jid: String(user.id), phone: null, lid: false, nomor: null,
    nama, username: user.username || null, waktu, metode: 'join_request',
  };
  const key = requestKey(botId, jid);
  if (!telegramRequests.has(key)) telegramRequests.set(key, new Map());
  telegramRequests.get(key).set(data.jid, data);
  simpanTelegramRequest(botId, jid, data);
}

function listTelegramRequests(botId, jid) {
  return [...(telegramRequests.get(requestKey(botId, jid))?.values() || [])];
}

async function listTelegramRequestsAsync(botId, jid) {
  const hasil = new Map();
  try {
    await pastikanTabelTelegram();
    const [rows] = await pool.execute(
      `SELECT user_id, username, nama, waktu FROM telegram_join_requests
       WHERE bot_id=? AND chat_id=? ORDER BY waktu DESC`,
      [botId, String(jid)]
    );
    for (const row of rows) {
      hasil.set(String(row.user_id), {
        jid: String(row.user_id), phone: null, lid: false, nomor: null,
        nama: row.nama || row.username || String(row.user_id),
        username: row.username || null,
        waktu: row.waktu ? Number(row.waktu) : null,
        metode: 'join_request',
      });
    }
  } catch (error) {
    console.error('[telegram] gagal membaca join request:', error.message);
  }
  for (const item of listTelegramRequests(botId, jid)) hasil.set(String(item.jid), item);
  return [...hasil.values()];
}

function hapusDariMemori(botId, jid, userId) {
  const key = requestKey(botId, jid);
  telegramRequests.get(key)?.delete(String(userId));
  if (telegramRequests.get(key)?.size === 0) telegramRequests.delete(key);
}

function removeTelegramRequest(botId, jid, userId) {
  hapusDariMemori(botId, jid, userId);
  removeTelegramRequestAsync(botId, jid, userId).catch(() => {});
}

async function removeTelegramRequestAsync(botId, jid, userId) {
  hapusDariMemori(botId, jid, userId);
  await pastikanTabelTelegram();
  await pool.execute(
    'DELETE FROM telegram_join_requests WHERE bot_id=? AND chat_id=? AND user_id=?',
    [botId, String(jid), String(userId)]
  );
}

async function hydrateTelegramRequests() {
  try {
    await pastikanTabelTelegram();
    const [rows] = await pool.execute('SELECT bot_id, chat_id, user_id, username, nama, waktu FROM telegram_join_requests');
    for (const row of rows) {
      const key = requestKey(row.bot_id, row.chat_id);
      if (!telegramRequests.has(key)) telegramRequests.set(key, new Map());
      telegramRequests.get(key).set(String(row.user_id), {
        jid: String(row.user_id), phone: null, lid: false, nomor: null,
        nama: row.nama || row.username || String(row.user_id),
        username: row.username || null,
        waktu: row.waktu ? Number(row.waktu) : null,
        metode: 'join_request',
      });
    }
  } catch (error) {
    console.error('[telegram] gagal memuat join request:', error.message);
  }
}

async function syncOnConnect(bot, options = {}) {
  await invalidateGroups(bot.id, { deleteFiles: true, broadcast: true });
  try {
    return await refreshGroups(bot, options);
  } catch (error) {
    broadcast(bot.id, 'groups_error', { error: error.message || 'Gagal mengambil daftar ruang live' });
    return { ok: false, error: error.message, status: error.status || 503, groups: [] };
  }
}

function scheduleSync(bot, options = {}) {
  clearTimeout(syncTimers.get(bot.id));
  const timer = setTimeout(() => {
    syncTimers.delete(bot.id);
    refreshGroups(bot, options).catch(error => {
      broadcast(bot.id, 'groups_error', { error: error.message || 'Gagal mengambil daftar ruang live' });
    });
  }, Math.max(0, Number(options.delayMs || 750)));
  if (typeof timer.unref === 'function') timer.unref();
  syncTimers.set(bot.id, timer);
}

async function requireMember(bot, jid, options = {}) {
  const live = await refreshGroups(bot, options);
  const wanted = String(jid);
  const group = live.groups.find(item => {
    if (item.jid === wanted) return true;
    if (bot.platform !== 'telegram') return false;
    const alias = wanted.replace(/^@/, '').toLowerCase();
    return String(item.username || '').replace(/^@/, '').toLowerCase() === alias;
  });
  if (!group) throw cacheError('bot tidak berada di ruang ini', 404);
  return { ...live, group };
}

module.exports = {
  refreshGroups, requireMember, invalidateGroups, syncOnConnect, scheduleSync,
  recordTelegramRequest, listTelegramRequests, listTelegramRequestsAsync,
  removeTelegramRequest, removeTelegramRequestAsync, hydrateTelegramRequests,
  setWsBroadcast, identityFor, clientFor, assertClientReady, cacheError, CACHE_DIR, COOLDOWN_MS,
  avatarFor, getGroupAvatarUrl,
};

pastikanTabelTelegram().then(hydrateTelegramRequests).catch(() => {});
