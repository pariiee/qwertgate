'use strict';

/**
 * engine/ruangService.js — logika "Ruang" (daftar grup, detail, aksi, setting,
 * avatar) TANPA lapisan HTTP.
 *
 * Isinya sama persis dengan yang dulu ada di controllers/groupController.js.
 * Dipindah ke sini supaya semua aksi bot lewat satu pintu: BotRunner.
 * Saat MULTI_NODE=0, LocalRunner memanggil fungsi di file ini langsung di
 * proses yang sama — perilakunya identik dengan sebelumnya.
 */

const { db } = require('./store');
const directory = require('./groupDirectory');
const globalSettings = require('../config/globalSettings');
const HARI_SEWA_MAKS = 3650;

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
  const s = (await db.groupSettings.get(botId, jid)) || {};
  return {
    welcome_on: s.welcome_on === undefined ? 1 : Number(s.welcome_on),
    bye_on: s.bye_on === undefined ? 1 : Number(s.bye_on),
    detect: Number(s.detect || 0), autoacc: Number(s.autoacc || 0), document: Number(s.document || 0),
    welcome_msg: s.welcome_msg || '', bye_msg: s.bye_msg || '', open_time: s.open_time || '',
    close_time: s.close_time || '', open_msg: s.open_msg || '', close_msg: s.close_msg || '',
    limit_daily: s.limit_daily || '',
  };
}

/** Ambil baris bots kalau pemanggil cuma memberi id. */
async function barisBot(bot) {
  if (bot && typeof bot === 'object' && bot.platform) return bot;
  const id = bot && typeof bot === 'object' ? bot.id : bot;
  const baris = await db.bot.ringkas(id);
  if (!baris) {
    const e = new Error('Bot tidak ditemukan');
    e.status = 404;
    throw e;
  }
  return baris;
}

async function listGroups(bot, options = {}) {
  bot = await barisBot(bot);
  const live = await directory.refreshGroups(bot, { force: options.refresh === true });
  return { identity: live.identity, groups: live.groups };
}

async function detail(bot, jid) {
  bot = await barisBot(bot);
  const client = directory.clientFor(bot);
  await directory.requireMember(bot, jid, { client });

  let group;
  let requests = [];
  let invite = null;
  let botAdmin = null;
  if (bot.platform === 'whatsapp') {
    let meta;
    try { meta = await client.group.queryGroupMetadata(jid); }
    catch (error) {
      directory.invalidateGroups?.(bot.id, { deleteFiles: false });
      throw directory.cacheError('WhatsApp sedang tidak bisa membaca detail ruang. Coba lagi beberapa saat.', 503);
    }
    group = await ringkasMeta(meta, { client, botId: bot.id, botNumber: bot.bot_number });
    await tempelPremium(bot.id, group.peserta);
    const digitBot = String(bot.bot_number || '').replace(/\D/g, '');
    const barisSaya = (Array.isArray(meta.participants) ? meta.participants : []).find(p => {
      const pid = String(p?.jid || p?.id || '');
      const pn = String(p?.phoneNumber || '').replace(/\D/g, '');
      return !!digitBot && (pid.startsWith(digitBot) || pn === digitBot);
    });
    if (barisSaya) botAdmin = !!(barisSaya.isAdmin || barisSaya.isSuperAdmin || barisSaya.admin === 'admin' || barisSaya.admin === 'superadmin');
    group.botAdmin = botAdmin;
    // Di grup tempat bot bukan admin, sebagian query zapo-js melempar TypeError
    // (mis. "v is not a function"). Data ini pelengkap, jadi jangan sampai
    // menggagalkan seluruh halaman ruang.
    try {
      if (typeof client.group.queryMembershipApprovalRequests === 'function') {
        const rows = await client.group.queryMembershipApprovalRequests(jid).catch(() => []);
        const cached = bacaCacheRequest(bot.id, jid);
        if (cached) requests = cached;
        else {
          requests = await mapRequestListWhatsapp(bot, Array.isArray(rows) ? rows : []);
          cacheRequest(bot.id, jid, requests);
        }
      }
    } catch (e) {
      requests = [];
      console.warn('[ruang] permintaan gabung gagal dibaca', bot.id, jid, e.message);
    }
    try {
      if (typeof client.group.queryInviteCode === 'function') {
        const code = await client.group.queryInviteCode(jid).catch(() => null);
        if (code) invite = 'https://chat.whatsapp.com/' + code;
      }
    } catch (e) {
      invite = null;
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
  const sewaRow = await db.sewa.get(bot.id, jid).catch(() => null);
  const sewa = sewaRow ? {
    expired_at: sewaRow.expired_at == null ? null : Number(sewaRow.expired_at),
    pending_ms: sewaRow.pending_ms == null ? null : Number(sewaRow.pending_ms),
    nama: sewaRow.group_name || null,
  } : null;
  const mute = bot.platform === 'whatsapp' ? globalSettings.getMuteGrup(bot.id, jid) : null;
  const proteksi = bot.platform === 'whatsapp' ? bacaProteksi(jid) : null;
  return { group, setting, requests, invite, sewa, mute, proteksi, botAdmin };
}

/* ---------- proteksi grup (plugins/whatsapp/06-proteksi.js) ---------- */

// Fitur yang disimpan per grup di plugins/sessions/proteksi-settings.json.
const PROTEKSI_FITUR = [
  'antibot', 'antilink', 'antilinkv2', 'antitoxic', 'antidelete',
  'antispam', 'antitagsw', 'autosticker', 'antisticker', 'viewonce',
];

// Modul plugin dipakai langsung supaya state di memori ikut berubah (tanpa restart).
function proteksiPlugin() {
  try {
    return require('../plugins/whatsapp/06-proteksi');
  } catch {
    return null;
  }
}

function bacaProteksi(jid) {
  const mod = proteksiPlugin();
  if (!mod || typeof mod.getSetting !== 'function') return null;
  try {
    const cfg = mod.getSetting(jid) || {};
    const out = {};
    for (const k of PROTEKSI_FITUR) out[k] = !!cfg[k];
    return out;
  } catch {
    return null;
  }
}

/**
 * Nyalakan/matikan satu fitur proteksi grup dari panel.
 * Disimpan lewat modul plugin agar langsung berlaku pada pesan berikutnya.
 */
async function simpanProteksi(bot, jid, fitur, nyala) {
  bot = await barisBot(bot);
  if (bot.platform !== 'whatsapp') {
    const e = new Error('Fitur proteksi baru tersedia untuk WhatsApp');
    e.status = 400;
    throw e;
  }
  if (!PROTEKSI_FITUR.includes(fitur)) {
    const e = new Error('Fitur proteksi tidak dikenal');
    e.status = 400;
    throw e;
  }
  const mod = proteksiPlugin();
  if (!mod || typeof mod.updateSetting !== 'function') {
    const e = new Error('Modul proteksi belum termuat');
    e.status = 503;
    throw e;
  }
  await directory.requireMember(bot, jid);
  mod.updateSetting(jid, fitur, !!nyala);
  return { proteksi: bacaProteksi(jid) };
}

async function simpanSetting(bot, jid, isi) {
  bot = await barisBot(bot);
  await directory.requireMember(bot, jid);

  const fields = {};
  for (const k of KOLOM_SETTING) {
    if (!(k in (isi || {}))) continue;
    let v = isi[k];
    if (ANGKA_SETTING.has(k)) v = v ? 1 : 0;
    else {
      v = String(v == null ? '' : v).slice(0, k === 'limit_daily' ? 20 : 2000);
      if (v === '') v = null;
    }
    fields[k] = v;
  }
  if (!Object.keys(fields).length) {
    const e = new Error('Tidak ada setting yang dikirim');
    e.status = 400;
    throw e;
  }
  await db.groupSettings.pastikan(bot.id, jid);
  await db.groupSettings.set(bot.id, jid, fields);
  return { ok: true };
}

/**
 * Bisukan bot di satu ruang (state bot-level: data/bot-global-settings.json).
 * Hanya WhatsApp — engine Telegram/Discord belum membaca kunci mute ini.
 */
async function setMute(bot, jid, nyala) {
  bot = await barisBot(bot);
  if (bot.platform !== 'whatsapp') {
    const e = new Error('Fitur bisukan bot baru tersedia untuk WhatsApp');
    e.status = 400;
    throw e;
  }
  globalSettings.setMuteGrup(bot.id, jid, !!nyala);
  return { mute: !!nyala };
}

/**
 * Tambah masa sewa ruang (tabel bot_sewa) — versi panel dari `.addsewa`.
 * Kalau sewa masih aktif, durasi ditambahkan ke sisa; kalau belum/lewat,
 * dihitung dari sekarang.
 */
async function perpanjangSewa(bot, jid, hari) {
  bot = await barisBot(bot);
  if (bot.platform !== 'whatsapp') {
    const e = new Error('Masa sewa ruang hanya berlaku untuk WhatsApp');
    e.status = 400;
    throw e;
  }
  const jumlah = Number(hari);
  if (!Number.isFinite(jumlah) || jumlah < 1 || jumlah > HARI_SEWA_MAKS) {
    const e = new Error(`Durasi sewa harus 1–${HARI_SEWA_MAKS} hari`);
    e.status = 400;
    throw e;
  }
  const lama = await db.sewa.get(bot.id, jid).catch(() => null);
  const nama = (lama && lama.group_name) || String(jid).split('@')[0];
  const ms = Math.round(jumlah * 86400000);
  if (lama && lama.expired_at != null) await db.sewa.aktivasi(bot.id, jid, nama, ms);
  else await db.sewa.setExpired(bot.id, jid, nama, Date.now() + ms);
  const baris = await db.sewa.get(bot.id, jid);
  return { hari: Math.round(jumlah), expired_at: baris && baris.expired_at != null ? Number(baris.expired_at) : null };
}

const MEMBER_JID_RE = /^[0-9]{5,25}@(s\.whatsapp\.net|lid)$/;

/**
 * Tempel status premium ke daftar peserta (satu query untuk semua).
 * Dicocokkan lewat jid DAN nomor, karena engine menyimpan premium pakai JID
 * nomor hasil resolve LID.
 */
async function tempelPremium(botId, peserta) {
  if (!Array.isArray(peserta) || !peserta.length) return;
  const kunci = [];
  for (const p of peserta) {
    kunci.push(String(p.jid));
    if (p.phone) kunci.push(`${p.phone}@s.whatsapp.net`);
  }
  const peta = await db.rpg.petaPremium(botId, kunci).catch(() => new Map());
  for (const p of peserta) {
    const baris = peta.get(String(p.jid)) || (p.phone ? peta.get(`${p.phone}@s.whatsapp.net`) : null);
    const expired = baris && baris.expired ? baris.expired : null;
    p.premium = !!(baris && baris.premium && (!expired || expired > Date.now()));
    p.premium_expired = expired;
  }
}

/**
 * Jadikan/cabut premium anggota dari panel — tombol versi `.addprem`.
 * Tanpa `hari` berarti permanen (sama seperti `.addprem` tanpa angka).
 */
async function setPremium(bot, jid, body) {
  bot = await barisBot(bot);
  if (bot.platform !== 'whatsapp') {
    const e = new Error('Premium anggota hanya berlaku untuk WhatsApp');
    e.status = 400;
    throw e;
  }
  const target = pesertaWhatsapp({ peserta: body && body.jid })[0];
  if (!target || !MEMBER_JID_RE.test(target)) {
    const e = new Error('Anggota tidak valid');
    e.status = 400;
    throw e;
  }
  const jadi = !!(body && (body.premium === true || Number(body.premium) === 1));
  const hari = Math.max(0, Math.min(HARI_SEWA_MAKS, Math.floor(Number(body && body.hari) || 0)));
  const expired = jadi && hari > 0 ? new Date(Date.now() + hari * 86400000) : null;
  await db.rpg.setPremium(bot.id, target, jadi ? 1 : 0, expired);
  return { jid: target, premium: jadi, premium_expired: expired ? expired.getTime() : null };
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
      await db.groupSettings.tandaiKeluar(bot.id, jid);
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
      await db.groupSettings.tandaiKeluar(bot.id, jid);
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
      await db.groupSettings.tandaiKeluar(bot.id, jid);
      return {};
    default:
      throw directory.cacheError('Aksi tidak dikenal', 400);
  }
}

async function aksi(bot, jid, body) {
  bot = await barisBot(bot);
  const { aksi } = body || {};
  if (!SUPPORTED_ACTIONS[bot.platform]) {
    const e = new Error('Platform bot ini belum didukung');
    e.status = 400;
    throw e;
  }
  if (!SUPPORTED_ACTIONS[bot.platform].has(aksi)) {
    const nama = bot.platform === 'whatsapp' ? 'WhatsApp' : bot.platform === 'telegram' ? 'Telegram' : 'Discord';
    const e = new Error(`${nama} tidak mendukung aksi "${aksi || 'kosong'}".`);
    e.status = 400;
    throw e;
  }
  const client = directory.clientFor(bot);
  if (aksi === 'gabung') directory.assertClientReady(bot, client);
  else await directory.requireMember(bot, jid, { client });
  if (bot.platform === 'whatsapp' && (aksi === 'setujui' || aksi === 'tolak')) {
    const admin = await botAdminWhatsapp(client, jid, bot.bot_number);
    if (!admin) throw directory.cacheError('Bot bukan admin di ruang ini', 403);
  }
  let result;
  if (bot.platform === 'whatsapp') result = await aksiWhatsapp(client, bot, jid, body || {});
  else if (bot.platform === 'telegram') result = await aksiTelegram(client, bot, jid, body || {});
  else result = await aksiDiscord(client, bot, jid, body || {});
  if (aksi === 'keluar' || aksi === 'gabung') {
    await directory.invalidateGroups(bot.id, { deleteFiles: true, broadcast: true });
    directory.scheduleSync(bot, { client, delayMs: 250 });
  }
  return result;
}

const AVATAR_TTL = 6 * 3600e3;
const AVATAR_TTL_NONE = 30 * 60e3;
const avatarCache = new Map();

async function avatar(bot, jid) {
  bot = await barisBot(bot);
  const key = `${bot.id}:${jid}`;
  const hit = avatarCache.get(key);
  if (hit && Date.now() - hit.at < (hit.none ? AVATAR_TTL_NONE : AVATAR_TTL)) {
    if (hit.none) return null;
    return { buf: hit.buf, type: hit.type, cached: true };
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
    return { buf, type, cached: false };
  } catch (error) {
    avatarCache.set(key, { at: Date.now(), none: true });
    return null;
  }
}

module.exports = { listGroups, detail, simpanSetting, simpanProteksi, aksi, avatar, setMute, perpanjangSewa, setPremium };
