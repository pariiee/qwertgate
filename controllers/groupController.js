'use strict';

const { pool } = require('../config/database');
const { ADMIN_ROLE } = require('../config/plan');
const directory = require('../engine/groupDirectory');

const GROUP_JID_RE = /^[0-9]{5,25}@g\.us$/;
const TELEGRAM_ID_RE = /^(?:-?\d{5,20}|@[A-Za-z0-9_]{5,32})$/;
const DISCORD_ID_RE = /^\d{15,25}$/;
const KOLOM_SETTING = ['welcome_on', 'bye_on', 'detect', 'autoacc', 'document', 'welcome_msg', 'bye_msg', 'open_time', 'close_time', 'open_msg', 'close_msg', 'limit_daily'];
const ANGKA_SETTING = new Set(['welcome_on', 'bye_on', 'detect', 'autoacc', 'document']);
const SUPPORTED_ACTIONS = {
  whatsapp: new Set(['tambah', 'kick', 'promote', 'demote', 'setujui', 'tolak', 'open', 'close', 'subjek', 'deskripsi', 'undang', 'gabung', 'keluar']),
  telegram: new Set(['kick', 'promote', 'demote', 'setujui', 'tolak', 'open', 'close', 'subjek', 'deskripsi', 'undang', 'keluar']),
  discord: new Set(['kick', 'subjek', 'deskripsi', 'undang', 'keluar']),
};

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
  if (!SUPPORTED_ACTIONS[bot.platform]) {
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

function digitsOf(value) {
  return String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

async function rapikanPesertaWA(client, p, botDigits) {
  const id = String(p.jid || p.id || '');
  let pn = p.phoneNumber || (id.endsWith('@s.whatsapp.net') ? id : null);
  if (!pn && id.endsWith('@lid')) {
    const lookup = client?.signalRepository?.lidMapping?.getPNForLID;
    if (typeof lookup === 'function') {
      try { pn = await lookup.call(client.signalRepository.lidMapping, id); } catch {}
    }
  }
  const phone = pn ? digitsOf(pn) : null;
  const isMe = Boolean(phone && botDigits.has(phone)) || Boolean(!id.endsWith('@lid') && botDigits.has(digitsOf(id)));
  let peran = 'member';
  if (p.isSuperAdmin || p.admin === 'superadmin') peran = 'superadmin';
  else if (p.isAdmin || p.admin === 'admin') peran = 'admin';
  return {
    jid: id,
    phone: phone || null,
    lid: !phone,
    me: isMe,
    nomor: phone || null,
    nama: p.displayName || p.name || p.notify || p.pushName || p.username || (phone ? `+${phone}` : 'Anggota'),
    username: p.username || null,
    peran,
  };
}

const REQUEST_CACHE_TTL = 20_000;
const LID_PHONE_TTL = 6 * 3600e3;
const requestCache = new Map();
const lidPhoneCache = new Map();

function kunciRequest(botId, jid) { return `${botId}:${jid}`; }

function nomorDariRequest(bot, r) {
  const id = String(r?.jid || r?.id || '');
  const kandidat = r?.phone || r?.requestorPhone || r?.phone_number || r?.phoneNumber || r?.pn || '';
  let nomor = kandidat && !/@lid$/i.test(String(kandidat)) ? digitsOf(kandidat) : '';
  if (!nomor && /@s\.whatsapp\.net$/i.test(id)) nomor = digitsOf(id);
  if (nomor && /@lid$/i.test(id) && nomor === digitsOf(id)) nomor = '';
  if (nomor) lidPhoneCache.set(`${bot.id}:${id}`, { nomor, at: Date.now() });
  return nomor || null;
}

function mapRequestWhatsapp(bot, r) {
  const id = String(r?.jid || r?.id || '');
  const cache = lidPhoneCache.get(`${bot.id}:${id}`);
  const nomor = nomorDariRequest(bot, r)
    || (cache && Date.now() - cache.at < LID_PHONE_TTL ? cache.nomor : null);
  const waktuMentah = Number(r?.waktu ?? r?.requestTime ?? r?.request_time ?? 0);
  const waktu = waktuMentah > 1e12 ? Math.floor(waktuMentah / 1000) : (waktuMentah || null);
  return {
    jid: id,
    phone: nomor || null,
    lid: /@lid$/i.test(id) && !nomor,
    nama: r?.nama || r?.name || r?.notify || r?.pushName || null,
    username: r?.username || r?.requestorUsername || null,
    waktu,
    metode: r?.metode || r?.requestMethod || r?.request_method || null,
    nomor: nomor || null,
  };
}

async function mapRequestListWhatsapp(bot, rows, limit = 20) {
  const list = Array.isArray(rows) ? rows : [];
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (i < list.length) {
      const k = i++;
      out[k] = mapRequestWhatsapp(bot, list[k]);
    }
  }));
  return out.filter(item => /^\d{5,25}@(s\.whatsapp\.net|lid)$/i.test(item.jid));
}

function cacheRequest(botId, jid, items) {
  requestCache.set(kunciRequest(botId, jid), { items, at: Date.now() });
}

function bacaCacheRequest(botId, jid) {
  const hit = requestCache.get(kunciRequest(botId, jid));
  if (!hit) return null;
  if (Date.now() - hit.at >= REQUEST_CACHE_TTL) {
    requestCache.delete(kunciRequest(botId, jid));
    return null;
  }
  return hit.items;
}

function lupakanRequest(botId, jid, jids) {
  const key = kunciRequest(botId, jid);
  const hit = requestCache.get(key);
  if (!hit) return;
  const buang = new Set((Array.isArray(jids) ? jids : []).map(String));
  hit.items = hit.items.filter(item => !buang.has(String(item.jid)));
  hit.at = Date.now();
}

async function botAdminWhatsapp(client, jid, botNumber) {
  let meta;
  try { meta = await client.group.queryGroupMetadata(jid); }
  catch { throw directory.cacheError('WhatsApp sedang offline atau reconnect. Coba lagi setelah status connected.', 503); }
  const botDigit = digitsOf(botNumber);
  for (const p of Array.isArray(meta?.participants) ? meta.participants : []) {
    const id = String(p?.jid || p?.id || '');
    const phone = p?.phoneNumber ? digitsOf(p.phoneNumber) : (/@s\.whatsapp\.net$/i.test(id) ? digitsOf(id) : '');
    if (!phone || phone !== botDigit) continue;
    return Boolean(p.isSuperAdmin || p.isAdmin || ['admin', 'superadmin'].includes(String(p.admin || '').toLowerCase()));
  }
  return false;
}

async function ringkasMeta(meta, options = {}) {
  const client = options.client;
  const botDigits = new Set(String(options.botNumber || '').replace(/\D/g, '') ? [String(options.botNumber).replace(/\D/g, '')] : []);
  const rows = [];
  const seen = new Set();
  for (const p of Array.isArray(meta.participants) ? meta.participants : []) {
    const pid = String(p?.jid || p?.id || '');
    if (!/^\d{5,25}@(s\.whatsapp\.net|lid)$/.test(pid) || seen.has(pid)) continue;
    seen.add(pid);
    rows.push(p);
  }
  const peserta = await Promise.all(rows.map(p => rapikanPesertaWA(client, p, botDigits)));
  const jid = String(meta.id || meta.jid || '');
  return {
    jid,
    nama: meta.subject || meta.name || '',
    deskripsi: meta.desc || meta.description || '',
    deskripsiId: meta.descId || '',
    owner: meta.owner || '',
    dibuat: meta.creation || null,
    batasEdit: meta.restrict || null,
    batasKirim: meta.announce || null,
    jumlah: peserta.length,
    admin: peserta.filter(x => x.peran !== 'member').length,
    username: null,
    avatar: jid ? directory.avatarFor(options.botId, jid) : null,
    peserta,
  };
}

function ringkasTelegram(chat, admins, jumlah, me) {
  const peserta = (Array.isArray(admins) ? admins : []).map(row => {
    const user = row.user || {};
    return {
      jid: String(user.id || ''),
      phone: null,
      lid: false,
      me: false,
      nomor: String(user.id || ''),
      nama: [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id || ''),
      username: user.username ? String(user.username).replace(/^@/, '') : null,
      peran: row.status === 'creator' ? 'superadmin' : 'admin',
    };
  });
  if (me?.id && !peserta.some(p => p.jid === String(me.id))) {
    peserta.push({
      jid: String(me.id), phone: null, lid: false, me: true, nomor: String(me.id),
      nama: [me.first_name, me.last_name].filter(Boolean).join(' ') || me.username || String(me.id),
      username: me.username ? String(me.username).replace(/^@/, '') : null, peran: 'member',
    });
  }
  return {
    jid: String(chat.id), nama: chat.title || '(tanpa nama)', deskripsi: chat.description || '',
    jumlah: Number(jumlah || 0), peserta, batasKirim: chat.permissions ? chat.permissions.can_send_messages === false : false,
    dibuat: null, username: chat.username || null,
  };
}

function ringkasDiscord(guild, members) {
  const list = members && typeof members.values === 'function' ? [...members.values()] : [];
  const peserta = list.map(member => {
    const user = member.user || {};
    const id = String(user.id || member.id || '');
    return {
      jid: id,
      phone: null,
      lid: false,
      me: false,
      nomor: id,
      nama: member.displayName || user.globalName || user.username || id,
      username: user.username || null,
      peran: String(guild.ownerId) === id ? 'superadmin' : (member.permissions?.has?.('Administrator') ? 'admin' : 'member'),
    };
  });
  return {
    jid: String(guild.id), nama: guild.name || '(tanpa nama)', deskripsi: guild.description || '',
    jumlah: Number(guild.memberCount || peserta.length), peserta, batasKirim: false,
    dibuat: guild.createdTimestamp ? Math.floor(guild.createdTimestamp / 1000) : null,
    username: guild.vanityURLCode || null,
  };
}

async function bacaSetting(botId, jid) {
  const [rows] = await pool.execute('SELECT * FROM group_settings WHERE bot_id = ? AND group_jid = ? LIMIT 1', [botId, jid]);
  const s = rows[0] || {};
  return {
    welcome_on: s.welcome_on === undefined ? 1 : Number(s.welcome_on),
    bye_on: s.bye_on === undefined ? 1 : Number(s.bye_on),
    detect: Number(s.detect || 0), autoacc: Number(s.autoacc || 0), document: Number(s.document || 0),
    welcome_msg: s.welcome_msg || '', bye_msg: s.bye_msg || '', open_time: s.open_time || '',
    close_time: s.close_time || '', open_msg: s.open_msg || '', close_msg: s.close_msg || '',
    limit_daily: s.limit_daily || '',
  };
}

async function listGroups(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const live = await directory.refreshGroups(bot, { force: req.query.refresh === '1' });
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
    const client = directory.clientFor(bot);
    await directory.requireMember(bot, jid, { client });

    let group;
    let requests = [];
    let invite = null;
    if (bot.platform === 'whatsapp') {
      let meta;
      try { meta = await client.group.queryGroupMetadata(jid); }
      catch (error) {
        directory.invalidateGroups?.(bot.id, { deleteFiles: false });
        throw directory.cacheError('WhatsApp sedang tidak bisa membaca detail ruang. Coba lagi beberapa saat.', 503);
      }
      group = await ringkasMeta(meta, { client, botId: bot.id, botNumber: bot.bot_number });
      if (client.group.queryMembershipApprovalRequests) {
        const rows = await client.group.queryMembershipApprovalRequests(jid).catch(() => []);
        const cached = bacaCacheRequest(bot.id, jid);
        if (cached) requests = cached;
        else {
          requests = await mapRequestListWhatsapp(bot, Array.isArray(rows) ? rows : []);
          cacheRequest(bot.id, jid, requests);
        }
      }
      if (client.group.queryInviteCode) {
        const code = await client.group.queryInviteCode(jid).catch(() => null);
        if (code) invite = `https://chat.whatsapp.com/${code}`;
      }
    } else if (bot.platform === 'telegram') {
      const api = client.instance;
      const me = client.me || await api.getMe();
      const [chat, admins, jumlah] = await Promise.all([
        api.getChat(jid), api.getChatAdministrators(jid), api.getChatMemberCount(jid),
      ]);
      group = ringkasTelegram(chat, admins, jumlah, me);
      group.avatar = directory.avatarFor(bot.id, jid);
      requests = (await directory.listTelegramRequestsAsync?.(bot.id, jid))
        || directory.listTelegramRequests?.(bot.id, jid) || [];
    } else {
      const guild = client.guilds.cache.get(jid);
      if (!guild) throw directory.cacheError('bot tidak berada di ruang ini', 404);
      const members = await guild.members.fetch();
      group = ringkasDiscord(guild, members);
      group.avatar = directory.avatarFor(bot.id, jid);
    }

    const setting = await bacaSetting(bot.id, jid);
    return res.json({ ok: true, group, setting, requests, invite });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal memuat detail ruang');
  }
}

async function simpanSetting(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    await directory.requireMember(bot, jid);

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
    if (!kolom.length) return gagal(res, 400, 'Tidak ada setting yang dikirim');
    await pool.execute('INSERT IGNORE INTO group_settings (bot_id, group_jid) VALUES (?, ?)', [bot.id, jid]);
    nilai.push(bot.id, jid);
    await pool.execute(`UPDATE group_settings SET ${kolom.join(', ')} WHERE bot_id = ? AND group_jid = ?`, nilai);
    return res.json({ ok: true });
  } catch (err) {
    return tanggapiError(res, err, 'Gagal menyimpan setting ruang');
  }
}

function daftarPeserta(body) {
  const peserta = Array.isArray(body.peserta) ? body.peserta : [body.peserta];
  return peserta.filter(Boolean).map(String).map(s => s.trim()).filter(Boolean);
}

function pesertaWhatsapp(body) {
  return daftarPeserta(body)
    .map(n => (/@(s\.whatsapp\.net|lid|c\.us)$/i.test(n) ? n.toLowerCase() : n.replace(/[^0-9]/g, '')))
    .filter(n => (n.includes('@') ? /^[0-9]{5,25}@/.test(n) : n.length >= 8 && n.length <= 20))
    .map(n => n.includes('@') ? n : `${n}@s.whatsapp.net`);
}

function pesertaTelegram(body) {
  return daftarPeserta(body).map(n => n.replace(/[^0-9]/g, '')).filter(n => n.length >= 5 && n.length <= 20);
}

async function aksiWhatsapp(client, bot, jid, body) {
  const { aksi, subjek, deskripsi, mode, kode } = body;
  const peserta = pesertaWhatsapp(body);
  switch (aksi) {
    case 'tambah':
      if (!peserta.length) throw directory.cacheError('Nomor peserta kosong', 400);
      return { hasil: await client.group.addParticipants(jid, peserta) };
    case 'kick':
      if (!peserta.length) throw directory.cacheError('Peserta yang dikeluarkan belum dipilih', 400);
      return { hasil: await client.group.removeParticipants(jid, peserta) };
    case 'promote':
      if (!peserta.length) throw directory.cacheError('Peserta yang dijadikan admin belum dipilih', 400);
      return { hasil: await client.group.promoteParticipants(jid, peserta) };
    case 'demote':
      if (!peserta.length) throw directory.cacheError('Peserta yang dicabut admin belum dipilih', 400);
      return { hasil: await client.group.demoteParticipants(jid, peserta) };
    case 'setujui':
    case 'tolak': {
      if (!peserta.length) throw directory.cacheError('Permintaan join tidak dipilih', 400);
      if (peserta.length > 100) throw directory.cacheError('Maksimal 100 permintaan per request', 400);
      try {
        if (aksi === 'setujui') await client.group.approveMembershipRequests(jid, peserta);
        else await client.group.rejectMembershipRequests(jid, peserta);
      } catch (error) {
        const status = Number(error?.status || error?.statusCode || error?.response?.statusCode || 0);
        if (status >= 400 && status < 500) throw error;
        throw directory.cacheError('WhatsApp gagal memproses permintaan. Coba lagi.', 502);
      }
      lupakanRequest(bot.id, jid, peserta);
      return { jumlah: peserta.length, gagal: 0 };
    }
    case 'open':
    case 'close': {
      const nilai = mode === undefined ? aksi === 'close' : (mode === true || mode === 'true');
      await client.group.setSetting(jid, 'announcement', nilai);
      return {};
    }
    case 'subjek': {
      const value = String(subjek || '').trim().slice(0, 100);
      if (!value) throw directory.cacheError('Nama ruang kosong', 400);
      await client.group.setSubject(jid, value);
      return {};
    }
    case 'deskripsi': {
      const value = String(deskripsi || '').trim().slice(0, 1000);
      const meta = await client.group.queryGroupMetadata(jid).catch(() => null);
      await client.group.setDescription(jid, value, meta?.descId);
      return {};
    }
    case 'undang': {
      const code = await client.group.queryInviteCode(jid);
      return { link: `https://chat.whatsapp.com/${code}` };
    }
    case 'gabung': {
      const code = String(kode || '').trim().replace(/^.*chat\.whatsapp\.com\//, '');
      if (!code) throw directory.cacheError('Kode undangan kosong', 400);
      return { hasil: await client.group.joinGroupViaInvite(code) };
    }
    case 'keluar':
      await client.group.leaveGroup(jid);
      await pool.execute('DELETE FROM group_settings WHERE bot_id = ? AND group_jid = ?', [bot.id, jid]);
      return {};
    default:
      throw directory.cacheError('Aksi tidak dikenal', 400);
  }
}

async function aksiTelegram(client, bot, jid, body) {
  const api = client.instance;
  const { aksi, subjek, deskripsi, mode } = body;
  const peserta = pesertaTelegram(body);
  const satu = peserta[0];
  switch (aksi) {
    case 'kick':
      if (!satu) throw directory.cacheError('Peserta yang dikeluarkan belum dipilih', 400);
      await api.banChatMember(jid, satu);
      await api.unbanChatMember(jid, satu, { only_if_banned: true });
      return {};
    case 'promote':
      if (!satu) throw directory.cacheError('Peserta yang dijadikan admin belum dipilih', 400);
      await api.promoteChatMember(jid, satu, { can_manage_chat: true, can_delete_messages: true, can_invite_users: true, can_pin_messages: true });
      return {};
    case 'demote':
      if (!satu) throw directory.cacheError('Peserta yang dicabut admin belum dipilih', 400);
      await api.promoteChatMember(jid, satu, { can_manage_chat: false, can_delete_messages: false, can_change_info: false, can_invite_users: false, can_pin_messages: false });
      return {};
    case 'setujui':
    case 'tolak': {
      if (!peserta.length) throw directory.cacheError('Permintaan join tidak dipilih', 400);
      if (peserta.length > 100) throw directory.cacheError('Maksimal 100 permintaan per request', 400);
      const me = client.me || await api.getMe();
      const aku = await api.getChatMember(jid, me.id).catch(() => null);
      if (!aku || !['creator', 'administrator'].includes(aku.status)) {
        throw directory.cacheError('Bot bukan admin di ruang ini', 403);
      }
      let gagal = 0;
      let errorTerakhir = null;
      for (let i = 0; i < peserta.length; i++) {
        const userId = peserta[i];
        try {
          if (aksi === 'setujui') await api.approveChatJoinRequest(jid, userId);
          else await api.declineChatJoinRequest(jid, userId);
          await directory.removeTelegramRequestAsync?.(bot.id, jid, userId);
        } catch (error) {
          gagal++;
          errorTerakhir = error;
        }
        if (i + 1 < peserta.length) await new Promise(r => setTimeout(r, 50));
      }
      if (gagal === peserta.length && errorTerakhir) {
        const status = Number(errorTerakhir?.error_code || errorTerakhir?.response?.statusCode || 0);
        if (status === 403) throw directory.cacheError('Bot bukan admin di ruang ini', 403);
        throw directory.cacheError('Telegram gagal memproses permintaan. Coba lagi.', 502);
      }
      return { jumlah: peserta.length, gagal };
    }
    case 'open':
    case 'close': {
      const tutup = mode === undefined ? aksi === 'close' : (mode === true || mode === 'true');
      await api.setChatPermissions(jid, { can_send_messages: !tutup });
      return {};
    }
    case 'subjek': {
      const value = String(subjek || '').trim().slice(0, 100);
      if (!value) throw directory.cacheError('Nama ruang kosong', 400);
      await api.setChatTitle(jid, value);
      return {};
    }
    case 'deskripsi':
      await api.setChatDescription(jid, String(deskripsi || '').trim().slice(0, 1000));
      return {};
    case 'undang':
      return { link: await api.exportChatInviteLink(jid) };
    case 'keluar':
      await api.leaveChat(jid);
      await pool.execute('DELETE FROM group_settings WHERE bot_id = ? AND group_jid = ?', [bot.id, jid]);
      return {};
    default:
      throw directory.cacheError('Aksi tidak dikenal', 400);
  }
}

async function aksiDiscord(client, bot, jid, body) {
  const { aksi, subjek, deskripsi } = body;
  const guild = client.guilds.cache.get(jid);
  if (!guild) throw directory.cacheError('bot tidak berada di ruang ini', 404);
  switch (aksi) {
    case 'kick': {
      const peserta = daftarPeserta(body).filter(id => /^\d{15,25}$/.test(id));
      if (!peserta.length) throw directory.cacheError('Peserta yang dikeluarkan belum dipilih', 400);
      const hasil = [];
      for (const id of peserta) hasil.push(await guild.members.kick(id));
      return { hasil };
    }
    case 'subjek': {
      const value = String(subjek || '').trim().slice(0, 100);
      if (!value) throw directory.cacheError('Nama ruang kosong', 400);
      await guild.setName(value);
      return {};
    }
    case 'deskripsi':
      await guild.setDescription(String(deskripsi || '').trim().slice(0, 1000));
      return {};
    case 'undang': {
      const channel = guild.systemChannel || guild.rulesChannel || guild.channels?.cache?.find?.(c => c.isTextBased?.() && c.createInvite);
      if (!channel) throw directory.cacheError('Tidak ada channel teks yang bisa dipakai untuk undangan', 400);
      const invite = await channel.createInvite({ maxAge: 0, maxUses: 0 });
      return { link: invite.url || `https://discord.gg/${invite.code}` };
    }
    case 'keluar':
      await guild.leave();
      await pool.execute('DELETE FROM group_settings WHERE bot_id = ? AND group_jid = ?', [bot.id, jid]);
      return {};
    default:
      throw directory.cacheError('Aksi tidak dikenal', 400);
  }
}

async function aksiGroup(req, res) {
  try {
    const bot = await botMilik(req, res);
    if (!bot) return;
    const jid = jidGrup(req.params.jid, bot.platform);
    if (!jid) return gagal(res, 400, 'ID ruang tidak valid');
    const { aksi } = req.body || {};
    if (!SUPPORTED_ACTIONS[bot.platform].has(aksi)) {
      const nama = bot.platform === 'whatsapp' ? 'WhatsApp' : bot.platform === 'telegram' ? 'Telegram' : 'Discord';
      return gagal(res, 400, `${nama} tidak mendukung aksi "${aksi || 'kosong'}".`);
    }
    const client = directory.clientFor(bot);
    if (aksi === 'gabung') directory.assertClientReady(bot, client);
    else await directory.requireMember(bot, jid, { client });
    if (bot.platform === 'whatsapp' && (aksi === 'setujui' || aksi === 'tolak')) {
      const admin = await botAdminWhatsapp(client, jid, bot.bot_number);
      if (!admin) throw directory.cacheError('Bot bukan admin di ruang ini', 403);
    }
    let result;
    if (bot.platform === 'whatsapp') result = await aksiWhatsapp(client, bot, jid, req.body || {});
    else if (bot.platform === 'telegram') result = await aksiTelegram(client, bot, jid, req.body || {});
    else result = await aksiDiscord(client, bot, jid, req.body || {});
    if (aksi === 'keluar' || aksi === 'gabung') {
      await directory.invalidateGroups(bot.id, { deleteFiles: true, broadcast: true });
      directory.scheduleSync(bot, { client, delayMs: 250 });
    }
    return res.json({ ok: true, ...result });
  } catch (err) {
    return tanggapiError(res, err, 'Platform menolak aksi ruang');
  }
}

const AVATAR_TTL = 6 * 3600e3;
const AVATAR_TTL_NONE = 30 * 60e3;
const avatarCache = new Map();

async function avatarGroup(req, res) {
  const bot = await botMilik(req, res);
  if (!bot) return;
  const jid = jidGrup(req.params.jid, bot.platform);
  if (!jid) return res.status(404).end();
  const key = `${bot.id}:${jid}`;
  const hit = avatarCache.get(key);
  if (hit && Date.now() - hit.at < (hit.none ? AVATAR_TTL_NONE : AVATAR_TTL)) {
    if (hit.none) return res.status(404).end();
    res.set({ 'Content-Type': hit.type, 'Cache-Control': 'private, max-age=3600' });
    return res.send(hit.buf);
  }
  try {
    const client = directory.clientFor(bot);
    const url = await directory.getGroupAvatarUrl(bot, jid, client);
    if (!url) throw new Error('no-photo');
    const upstream = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!upstream.ok) throw new Error(`fetch-failed:${upstream.status}`);
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (!buf.length) throw new Error('empty-image');
    const type = upstream.headers.get('content-type') || 'image/jpeg';
    avatarCache.set(key, { buf, type, at: Date.now(), none: false });
    res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' });
    return res.send(buf);
  } catch (error) {
    avatarCache.set(key, { at: Date.now(), none: true });
    return res.status(404).end();
  }
}

module.exports = { listGroups, detailGroup, simpanSetting, aksiGroup, avatarGroup };
