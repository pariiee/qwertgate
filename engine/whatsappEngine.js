'use strict';

/**
 * engine/whatsappEngine.js
 * Multi-session WhatsApp engine menggunakan zapo-js API yang benar.
 * Setiap bot mendapat WaClient instance tersendiri dengan SQLite store terpisah.
 */

const path = require('path');
const fs   = require('fs');
require('dotenv').config();

const { db } = require('./store');
const { jadwalkanNotifMati } = require('./watchdog');
const { activeBots, activeGroupsPerBot, activeChannelsPerBot } = require('../controllers/botController');
const { daftarOwner } = require('./owner');
const { botIdentities } = require('./runtime');
const groupDirectory = require('./groupDirectory');
const { isPendingSewa } = require('./pendingSewa');
const sekaliLihat = require('./sekaliLihat');
const antrianPrompt = require('./antrianPrompt');
const { bolehBalas, setMode } = require('./modeAkses');

// Track grup yang sudah dikirimi pesan "tidak terdaftar" agar tidak spam
// Key: `${botId}:${groupJid}` — hapus otomatis setelah 10 menit
const notifiedUnregistered = new Map();

// Bot yang sedang di-stop / clear-session — auto-reconnect harus skip
const stoppingBots = new Set();

// Bot yang sedang reconnect — cegah close event ganda memicu dua start paralel
// (dua sesi WA untuk nomor sama -> stream_error_replaced / 503 flapping).
const reconnectingBots = new Set();

// Bot yang lagi restart: stop normal nge-nol-in is_running di DB, padahal niatnya
// nyalain lagi — auto-start pas boot server bakal ninggalin bot ini.
const restartingBots = new Set();

// Kapan bot terakhir nyambung ke WA (ms epoch, 0 kalau belum pernah).
// Dipakai .uptime/.runtime/.info — umur bot, bukan umur proses Node.
const botConnectedAt = new Map();
// Bot yang sesinya sudah benar-benar terbuka. Dipakai menolak QR telat dari
// socket lama: dulu QR itu menimpa status bot yang sudah connected jadi
// qr_pending dan QR-nya berputar terus di panel.
const sesiTerhubung = new Set();

// Bot yang minta pairing code (bukan QR) — diteruskan ke start ulang.
const pairingBots = new Set();

// ─── Persist activeGroups per bot ────────────────────────────────────────────
const GROUPS_CACHE_DIR = path.join(__dirname, '../data');
if (!fs.existsSync(GROUPS_CACHE_DIR)) fs.mkdirSync(GROUPS_CACHE_DIR, { recursive: true });

function groupsCacheFile(botId) {
  return path.join(GROUPS_CACHE_DIR, `active-groups-${botId}.json`);
}

function loadGroupsCache(botId) {
  try {
    const file = groupsCacheFile(botId);
    if (!fs.existsSync(file)) return;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!activeGroupsPerBot.has(botId)) activeGroupsPerBot.set(botId, new Map());
    for (const [jid, name] of Object.entries(data)) {
      activeGroupsPerBot.get(botId).set(jid, name);
    }
  } catch { /* file corrupt / missing — skip */ }
}

function saveGroupsCache(botId) {
  try {
    const map = activeGroupsPerBot.get(botId);
    if (!map) return;
    fs.writeFileSync(groupsCacheFile(botId), JSON.stringify(Object.fromEntries(map)), 'utf8');
  } catch { /* skip */ }
}

// ─── Lazy-load zapo-js ────────────────────────────────────────────────────────
let WaClient, createStore, fetchLatestWaWebVersion;
try {
  ({ WaClient, createStore, fetchLatestWaWebVersion } = require('zapo-js'));
} catch {
  console.warn('[Engine] zapo-js tidak terinstall — WhatsApp engine disabled');
}

// Logger no-op — supaya log internal zapo-js tidak flood console server
const noopLogger = {
  level: 'silent',
  trace: () => {}, debug: () => {}, info: () => {},
  warn:  () => {}, error: () => {}, fatal: () => {},
  child: () => noopLogger,
};

let createSqliteStore;
try {
  ({ createSqliteStore } = require('@zapo-js/store-sqlite'));
} catch {
  console.warn('[Engine] @zapo-js/store-sqlite tidak terinstall');
}

const SESSIONS_DIR = path.resolve(process.env.SESSIONS_DIR || './sessions');

// Global per-bot settings (nyimak, autoread) — dikelola di config/globalSettings.js
const { getBotGlobalSetting, setBotGlobalSetting, getMuteGrup } = require('../config/globalSettings');

// ─── Owner & Developer greeting cooldown store ───────────────────────────────
// key: `${botId}:${groupJid}` → timestamp last greeting
const ownerGreetCooldown = new Map();
const devGreetCooldown   = new Map(); // key: groupJid → timestamp
// Logika LID↔PN dipusatkan di engine/jid.js supaya cache-nya SATU (dulu tiap
// file punya Map sendiri → user bisa tampil beda jid di log yang beda).
const { cacheLidFromMeta, cacheLidFromKey, isPn, bare, lidToPn: resolveLid, lidToPnAsync: resolveLidAsync } = require('./jid');
// Adapter kontrak `client.*` — plugins dari `main` nggak perlu diubah,
// semua beda antar-library mati di file itu.
const { createClient: buatAdapter } = require('./zapo/client');
const { terimaPoll } = require('./supersus');

// ─── Nomor developer — peran TERTINGGI di bot ini ─────────────────────────────
// Dev bukan pemilik bot, tapi yang ngoprek kodenya, jadi dia ADA DI ATAS owner.
// Satu daftar dipakai bareng (dulu tiap tempat nyalin logika env-nya sendiri):
// engine dev-greeting, plugins/09-jarvis.js, plugins/10-crm.js,
// plugins/02-group.js (antidelete). Terima DEVELOPER_NUMBER maupun versi jamak
// (dipisah koma) biar nggak ada nama env yang diabaikan tanpa sengaja.
const DEV_NUMBERS = new Set(
  String(process.env.DEV_NUMBERS || process.env.DEVELOPER_NUMBERS || process.env.DEVELOPER_NUMBER || '')
    .split(',').map((n) => n.replace(/\D/g, '')).filter(Boolean)
);

const BEBAS_SAAT_MUTE = new Set(['unmute', 'listmute']);

/**
 * Nomor polos pengirim, '' kalau nggak masuk akal.
 * `ctx.sender` udah di-resolve LID→PN, jadi tinggal `bare`.
 * Pembanding nomor (owner/dev) WAJIB lewat sini: tanpa gerbang ini, nomor yang
 * kosong bisa `'' === ''` dan semua orang jadi owner.
 *
 * GERBANG LID: LID itu `238000111222333@lid` — angkanya 15 digit, jadi lolos
 * `^\d{6,}$` padahal itu BUKAN nomor telepon. Kalau lolos, LID pencari bisa
 * kebetulan dibandingkan sebagai nomor dan hasilnya acak. Bentuk LID harus
 * ditolak lebih dulu, sebelum panjang digit diperiksa.
 */
const nomorPengirim = (jid) => {
  if (!isPn(jid)) return '';
  const n = bare(jid);
  return /^\d{6,}$/.test(n) ? n : '';
};


// ─── WS broadcast helper ──────────────────────────────────────────────────────
let _wsBroadcast = () => {};
/**
 * Ada game Werewolf yang sedang berjalan (bukan lobby) untuk bot ini?
 * Dipakai gerbang gconly: aksi peran (kill/cek/obat) wajib lewat DM, jadi
 * pemain non-owner harus tetap dilayani selama game jalan.
 */
async function adaWerewolfJalan(botId) {
  try {
    if (!db.werewolf) return false;
    const daftar = await db.werewolf.game.semuaAktif();
    return daftar.some((g) =>
      Number(g.bot_id) === Number(botId) && g.status !== 'lobby'
    );
  } catch {
    return false;
  }
}

/**
 * Ada game Undercover yang sedang berjalan (bukan lobby)? Dipakai gerbang
 * gconly: kartu peran dan tebakan Mr. White sengaja lewat DM.
 */
async function adaUndercoverJalan(botId) {
  try {
    if (!db.undercover) return false;
    const daftar = await db.undercover.game.semuaAktif();
    return daftar.some((g) =>
      Number(g.bot_id) === Number(botId) && g.status !== 'lobby'
    );
  } catch {
    return false;
  }
}

function setWsBroadcast(fn) { _wsBroadcast = fn; }

function broadcast(botId, type, payload) {
  _wsBroadcast({ botId, type, payload, ts: Date.now() });
}

// ─── Log helper ───────────────────────────────────────────────────────────────
async function logBot(botId, level, message) {
  broadcast(botId, 'log', { level, message });
  try {
    await db.logs.tambah(botId, level, String(message).slice(0, 2000));
  } catch { /* non-critical */ }
}

// ─── Build zapo-js store ──────────────────────────────────────────────────────
function buildStore(dbPath) {
  return createStore({
    backends: {
      sqlite: createSqliteStore({ path: dbPath }),
    },
    providers: {
      auth:         'sqlite',
      signal:       'sqlite',
      preKey:       'sqlite',
      session:      'sqlite',
      identity:     'sqlite',
      senderKey:    'sqlite',
      appState:     'sqlite',
      privacyToken: 'sqlite',
      messages:     'sqlite',
      threads:      'none',
      contacts:     'sqlite',
    },
  });
}

// ─── Load plugins ─────────────────────────────────────────────────────────────
function loadPlugins(platform = 'whatsapp') {
  const handlers = [];
  const baseDir = path.resolve(__dirname, '../plugins/whatsapp');
  const fallbackDir = path.resolve(__dirname, '../plugins');
  const mainDir = fs.existsSync(baseDir) ? baseDir : fallbackDir;

  // 1. Load semua plugin fitur lengkap (00-game, 01-info, 03-sticker, 04-tools, 05-owner, dll)
  if (fs.existsSync(mainDir)) {
    const files = fs.readdirSync(mainDir).filter(f => f.endsWith('.js') && !f.includes('button')).sort();
    // 07-button dimuat TERPISAH: handler-nya jaga klik tombol (interactiveResponse/
    // buttonsResponse/listResponse). Tanpa ini, klik tombol menu tak pernah diproses
    // (perbaikan klik-tombol-tak-respons, diexclude sejak commit 0018b94).
    files.unshift('07-button.js');
    for (const file of files) {
      try {
        const mod = require(path.join(mainDir, file));
        if (typeof mod === 'function') handlers.push(mod);
        else if (typeof mod.handler === 'function') handlers.push(mod.handler);
      } catch (e) {
        console.warn(`[Engine] Failed to load plugin ${file}:`, e.message);
      }
    }
  }

  // 2. Load plugin platform-spesifik jika ada (misal telegram/01-general.js atau discord)
  if (platform !== 'whatsapp') {
    const platDir = path.resolve(__dirname, '../plugins', platform);
    if (fs.existsSync(platDir)) {
      const files = fs.readdirSync(platDir).filter(f => f.endsWith('.js')).sort();
      for (const file of files) {
        try {
          const mod = require(path.join(platDir, file));
          if (typeof mod === 'function') handlers.unshift(mod);
          else if (typeof mod.handler === 'function') handlers.unshift(mod.handler);
        } catch {}
      }
    }
  }

  return handlers;
}

// Kumpulkan semua limitedCmds dari tiap plugin jadi satu Set
function buildLimitedCmds(platform = 'whatsapp') {
  const targetDir = path.resolve(__dirname, '../plugins/whatsapp');
  const pluginsDir = fs.existsSync(targetDir) ? targetDir : path.resolve(__dirname, '../plugins');
  const result = new Set();
  if (!fs.existsSync(pluginsDir)) return result;
  const files = fs.readdirSync(pluginsDir).filter(f => f.endsWith('.js')).sort();
  for (const file of files) {
    try {
      const mod = require(path.join(pluginsDir, file));
      if (mod.limitedCmds instanceof Set) {
        for (const cmd of mod.limitedCmds) result.add(cmd);
      }
    } catch { /* skip */ }
  }
  return result;
}

const PLUGIN_LIMITED_CMDS = buildLimitedCmds();

// ─── Build message context for plugins ────────────────────────────────────────
function buildContext(client, event, botData) {
  const { key, message, chatJid, pushName } = event;
  const jid      = chatJid || key?.remoteJid || '';
  const isGroup  = jid.endsWith('@g.us');

  // Isi peta LID<->nomor dari KEY pesan SEBELUM apa pun di-resolve.
  // Ini sumber TERMURAH dan satu-satunya yang jalan di DM: zapo menaruh nomor
  // asli di `key.participantAlt`/`key.remoteJidAlt` ("the pn when addressed by
  // lid"). Metadata grup hanya ada di chat grup — makanya tanpa jalur ini
  // pemilik bot tidak dikenali saat mengirim chat pribadi.
  cacheLidFromKey(key);

  const senderRaw = isGroup ? (key?.participant || jid) : jid;
  const sender    = resolveLid(senderRaw);

  const body =
    message?.conversation ||
    message?.extendedTextMessage?.text ||
    message?.imageMessage?.caption ||
    message?.videoMessage?.caption || '';

  const prefix = botData.prefix ?? '.';
  const isCmd  = prefix === '' ? body.length > 0 : body.startsWith(prefix);
  const [rawCmd, ...args] = body.slice(isCmd && prefix ? prefix.length : 0).trim().split(/\s+/);
  const command = rawCmd?.toLowerCase() || '';

  // Resolve mentionedJids dari LID ke phone JID
  const rawMentioned = message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
  const mentioned = rawMentioned.map(m => resolveLid(m));

  return {
    // zapo-js client instance (replaces sock)
    sock:     client,
    client,
    msg:      event,
    botData,
    jid,
    sender,
    isGroup,
    body,
    prefix,
    isCmd,
    command,
    args,
    mentioned,
    // Potongan paket fitur dari worker — `.menu` pakai ini biar user paket kecil
    // nggak lihat 400 fitur lalu ditolak satu-satu saat dipakai.
    fitur: botData?.fitur,
    activeGroups: activeGroupsPerBot.get(botData.id) || new Map(),
    pushName: pushName || 'User',
    // Helper: reply with text.
    // Sejarah singkat: dulu balasan dibungkus `interactiveMessage` + nativeFlow
    // `inapp_signup` + kuotasi palsu `groupInviteMessage` (caption
    // `www.yapari.web.id`) untuk dapat kartu pratinjau/badge. Kuotasi invite itu
    // yang bikin kartu aneh ("Group · <nama grup> / Request successful / View
    // details") nempel di setiap balasan, jadi dibuang (commit b62eaf4).
    // Versi sekarang (permintaan user 2026-11-26): balasan tampil "kaya status" —
    // kuotasi ala status (`remoteJid: 'status@broadcast'` + participant
    // `0@s.whatsapp.net`) yang isinya tulisan `botgenk.biz.id`. URL tidak lagi
    // ditaruh di badan pesan (biar tidak dobel).
    reply: async (text) => {
      const full = `${text}\n\n${botData.footer_text || ''}`.trim();
      try {
        return await client.message.send(jid, {
          extendedTextMessage: {
            text: full,
            contextInfo: {
              stanzaId: key?.id,
              participant: '0@s.whatsapp.net',
              quotedMessage: { conversation: 'botgenk.biz.id' },
              remoteJid: 'status@broadcast',
            },
          },
        });
      } catch {
        // Fallback: teks biasa kalau jalur kuotasi ditolak
        return client.message.send(jid, full);
      }
    },
    // Helper: react with emoji
    react: (emoji) =>
      client.message.send(jid, {
        type: 'reaction',
        emoji,
        target: key,
      }).catch(() => {}),
  };
}

// ─── Main start function ──────────────────────────────────────────────────────
async function startWhatsAppBot(botData, usePairingCode = false) {
  if (!WaClient) throw new Error('zapo-js tidak terinstall');
  if (!createSqliteStore) throw new Error('@zapo-js/store-sqlite tidak terinstall');

  const botId  = botData.id;
  setMode(botId, botData.mode_akses);
  // Tutup instansi lama yang masih nyangkut (reconnect dobel) supaya WA
  // tidak saling tendang stream_error_replaced / 503.
  if (activeBots.has(botId)) {
    try { await stopWhatsAppBot(botId); } catch { /* ignore */ }
  }
  const botDir = path.join(SESSIONS_DIR, `bot_${botId}`);
  fs.mkdirSync(botDir, { recursive: true });

  const dbPath = path.join(botDir, 'session.db');

  await logBot(botId, 'info', `Memulai bot "${botData.bot_name}"...`);
  // `stop_reason` dibersihkan di sini — satu-satunya titik semua jalur start
  // lewat (tombol Start, restart, auto-start boot, dan auto-start sesudah bayar).
  // Kalau tidak dibersihkan, bot yang sudah dinyalakan manual akan dinyalakan
  // LAGI setiap kali user bayar paket berikutnya.
  await db.bot.setStatus(botId, 'connecting', { hapusStopReason: true });
  broadcast(botId, 'status', { status: 'connecting' });

  const store  = buildStore(dbPath);
  const logger = noopLogger;

  // WA menolak client yang versi Web-nya ketinggalan (failure_client_too_old).
  // Versi hardcode di dalam zapo-js cepat basi, jadi ambil versi live dari
  // server WA tiap connect. Kalau fetch gagal, zapo pakai default-nya sendiri.
  const versionResolver = async () => {
    if (typeof fetchLatestWaWebVersion !== 'function') return undefined;
    try {
      const v = await fetchLatestWaWebVersion();
      return v?.version;
    } catch {
      return undefined;
    }
  };

  const client = new WaClient(
    {
      store,
      sessionId: `bot_${botId}`,
      version: versionResolver,
      recoverFromClientTooOld: true,
    },
    logger
  );

  // Adapter: yang dikasih ke plugin sebagai `ctx.sock`/`ctx.client`. Engine
  // sendiri tetap pegang `client` mentah buat siklus hidup (connect/event),
  // jadi jalur pesan-masuk yang udah kebukti jalan nggak kesentuh.
  const adapterZapo = buatAdapter({ client, botJid: null, logger });
  const api = adapterZapo.client;
  // Cache id pesan yang bot kirim sendiri - dipakai buat nolak echo di chat diri sendiri.
  const cachePesanKeluar = adapterZapo.adapter?.sentCache || null;

  // Simpan ke activeBots
  activeBots.set(botId, client);

  // Tangkap error socket agar tidak memicu unhandled exception di EventEmitter
  if (typeof client.on === 'function') {
    client.on('error', (err) => {
      console.error(`[Bot ${botId}] Socket error:`, err?.message || err);
    });
  }

  // Cache nama grup supaya tidak fetch ulang setiap pesan
  const groupNameCache = new Map();
  // Cache daftar grup aktif untuk broadcast — load dari file dulu
  if (!activeGroupsPerBot.has(botId)) activeGroupsPerBot.set(botId, new Map());
  loadGroupsCache(botId);

  const plugins = loadPlugins();

  // ── auth_qr ───────────────────────────────────────────────────────────────
  client.on('auth_qr', async ({ qr, ttlMs }) => {
    if (sesiTerhubung.has(botId)) return; // sesi sudah jalan, QR ini basi
    await logBot(botId, 'info', `QR_DATA:${qr}`);
    try {
      const QRCode = require('qrcode');
      const dirQr = path.join(__dirname, '../data/qr');
      fs.mkdirSync(dirQr, { recursive: true });
      await QRCode.toFile(path.join(dirQr, `qr_bot_${botId}.png`), qr, { width: 450, margin: 2 });
    } catch {}
    broadcast(botId, 'qr', { qr, ttlMs });
    await db.bot.setStatus(botId, 'qr_pending');
    broadcast(botId, 'status', { status: 'qr_pending' });
  });

  // ── auth_paired ───────────────────────────────────────────────────────────
  client.on('auth_paired', async ({ credentials }) => {
    await logBot(botId, 'info', `Paired sebagai: ${credentials.meJid}`);
    await logBot(botId, 'info', 'Sinkronisasi sesi... harap tunggu');
    broadcast(botId, 'status', { status: 'connecting' });
  });

  // ── connection ────────────────────────────────────────────────────────────
  let liveNumber = String(botData.bot_number || '').replace(/\D/g, '');
  client.on('connection', async (event) => {
    const { status, reason, isLogout } = event;

    if (status === 'open') {
      console.log(`[Bot ${botId}] ✅ Terhubung ke WhatsApp`);
      await logBot(botId, 'info', 'Bot terhubung ke WhatsApp');
      botConnectedAt.set(botId, Date.now());
      sesiTerhubung.add(botId);
      await db.bot.setStatus(botId, 'connected', { isRunning: 1 });
      require('./watchdog').batalkanNotifMati(botId); // nyambung lagi -> kabar matinya dibatalkan
      broadcast(botId, 'status', { status: 'connected' });
      liveNumber = String(client.getCredentials?.()?.meJid || botData.bot_number || '').split('@')[0].split(':')[0];
      botIdentities.set(botId, { id: liveNumber, username: liveNumber, platform: 'whatsapp' });
      require('./kabarOnline').kabar(botId, { platform: 'WhatsApp', identitas: liveNumber }).catch(() => {});
      groupDirectory.syncOnConnect(botData, { client }).catch(() => {});

      // ── Auto-follow developer channel ──────────────────────────────────────
      if (process.env.CH_DEV) {
        setTimeout(async () => {
          try {
            await client.newsletter.follow(process.env.CH_DEV);
            console.log(`[Bot ${botId}] 📢 Auto-follow channel: ${process.env.CH_DEV}`);
          } catch (e) {
            console.log(`[Bot ${botId}] ⚠️ Gagal follow channel: ${e.message}`);
          }
        }, 5000); // delay 5 detik setelah connect
      }

      // ── Sewa expired daemon ─────────────────────────────────────────────
      // Cek setiap 5 menit: warning 1 jam sebelum expired, leave kalau sudah expired.
      // Logika dipindah ke engine/sewaDaemon.js (Tahap 0e) agar satu tick bisa diuji.
      const sewaTimer = require('./sewaDaemon').mulai({ botId, client });
      // Stop daemon kalau bot disconnect
      client.once('connection', (ev) => {
        if (ev.status === 'close') clearInterval(sewaTimer);
      });
    }

    if (status === 'close') {
      console.log(`[Bot ${botId}] ❌ Koneksi terputus: ${reason}`);
      await logBot(botId, 'warn', `Koneksi terputus: ${reason}`);
      // is_running = NIAT user, bukan keadaan koneksi. Putus mendadak (termasuk
      // nomor keban) jangan menol-kan niat, supaya auto-reconnect & supervisor
      // masih boleh menyalakan lagi. Yang menol-kan cuma logout (sesi mati,
      // wajib scan ulang) dan tombol Stop.
      sesiTerhubung.delete(botId);
      await db.bot.setStatus(botId, 'disconnected', isLogout ? { isRunning: 0 } : {});
      broadcast(botId, 'status', { status: 'disconnected', reason });

      // Kabari pemiliknya. Ini kabar penting: tanpa ini, satu-satunya cara tahu
      // botnya mati adalah pelanggan yang mengeluh.
      //
      // SENGAJA TIDAK di-await dan cuma kalau koneksinya SEMBUH sendiri — kalau
      // tiap reconnect gagal ikut ngirim, nomornya kebanjiran pesan.
      if (!stoppingBots.has(botId)) jadwalkanNotifMati(botId).catch(() => {});

      // `stats.total_bots_online` TIDAK diurus di sini — angkanya dihitung
      // dari `bots.status` saat dibaca (lihat config/database.js getStats).
      if (activeBots.has(botId)) activeBots.delete(botId);

      if (stoppingBots.has(botId)) {
        console.log(`[Bot ${botId}] 🛑 Di-stop manual — tidak reconnect`);
        stoppingBots.delete(botId);
        return;
      }

      // Cegah close event ganda (dua socket) memicu dua reconnect paralel.
      if (reconnectingBots.has(botId)) {
        console.log(`[Bot ${botId}] ⏳ Reconnect sudah dijadwalkan — skip`);
        return;
      }

      if (isLogout) {
        console.log(`[Bot ${botId}] 🚪 Logout — hapus sesi untuk scan ulang`);
        await logBot(botId, 'warn', 'Sesi logout. Hapus sesi untuk scan ulang.');
      } else {
        console.log(`[Bot ${botId}] 🔄 Reconnect dalam 8 detik...`);
        await logBot(botId, 'info', 'Reconnect dalam 8 detik...');
        reconnectingBots.add(botId);
        setTimeout(async () => {
          try {
            // Tunggu socket lama benar-benar tutup di sisi OS sebelum start baru,
            // supaya WA tidak lihat dua sesi paralel (stream_error_replaced).
            await new Promise(r => setTimeout(r, 3000));
            const freshBotData = (await db.bot.get(botId)) || botData;
            // Bisa jadi user menekan Stop selama jeda 8 detik ini. Hormati niat
            // user: jangan hidupkan lagi kalau is_running sudah 0.
            if (!freshBotData || freshBotData.is_running === 0 || freshBotData.is_running === false) {
              console.log(`[Bot ${botId}] ⏹ Stop diminta user — reconnect dibatalkan`);
              return;
            }
            await startWhatsAppBot(freshBotData, false);
          } catch (e) {
            console.error(`[Bot ${botId}] 💥 Reconnect error: ${e.message}`);
            await logBot(botId, 'error', `Reconnect error: ${e.message}`);
          } finally {
            reconnectingBots.delete(botId);
          }
        }, 5000);
      }
    }
  });

  // Daftar Ruang mengikuti keanggotaan sesi ini. Event remove selalu disinkronkan
  // agar bot yang di-kick lewat JID LID juga terdeteksi; cooldown di directory
  // mencegah event beruntun menjadi spam query ke WhatsApp.
  client.on('group', (event) => {
    if (activeBots.get(botId) !== client) return;
    const action = String(event?.action || '');
    const participants = Array.isArray(event?.participants) ? event.participants : [];
    const own = new Set([String(botData.bot_number || '').replace(/\D/g, ''), liveNumber].filter(Boolean));
    const selfAdded = action === 'add' && (participants.length === 0 || participants.some(p => {
      const candidates = [p.jid, p.phoneJid].filter(Boolean).map(v => String(v).split('@')[0].split(':')[0]);
      return candidates.some(v => own.has(v));
    }));
    if (action === 'create' || action === 'delete' || action === 'remove' || selfAdded) {
      groupDirectory.scheduleSync(botData, { client });
    }
  });

  // Suara voting SuperSus lewat poll WhatsApp datang sebagai addon `poll_vote`.
  client.on('message_addon', (event) => {
    if (activeBots.get(botId) !== client) return;
    if (event?.kind !== 'poll_vote') return;
    terimaPoll(botId, event).catch(() => {});
  });

  // ── message ───────────────────────────────────────────────────────────────
  // Diagnosa: node mentah <message> dari socket, sebelum zapo mendekripsi.
  // Dipakai buat membuktikan apakah stanza pesan sekali-lihat benar-benar sampai,
  // bukan hilang di jalur dekripsi/penyaringan zapo.
  if (process.env.RVO_NODE_DUMP === '1') {
    client.on('debug_transport_node_in', ({ node }) => {
      try {
        const tag = node?.tag ?? node?.[0];
        if (tag !== 'message') return;
        const a = node?.attrs ?? node?.[1] ?? {};
        const anak = (node?.content ?? node?.[2] ?? []);
        const tagAnak = Array.isArray(anak)
          ? anak.map((c) => (c && (c.tag || c[0])) || '?').join(',')
          : typeof anak;
        console.log(`[rvo:node] id=${a.id} type=${a.type} t=${a.t} from=${a.from || ''} peserta=${a.participant || ''} anak=${tagAnak}`);
      } catch (e) { /* jangan pernah ganggu jalur pesan */ }
    });
  }

  // Jalur cadangan pesan sekali-lihat: sebagian kiriman tidak pernah dipancarkan
  // zapo sebagai event `message` (hanya lewat di level dekripsi), jadi media
  // diselamatkan langsung dari plaintext yang baru didekripsi.
  if (process.env.RVO_NODE_DUMP === '1') {
    client.on('debug_decrypted_payload', (p) => {
      try {
        const { proto } = require('zapo-js');
        const isi = proto.Message.decode(p.plaintext);
        const dalam = sekaliLihat.buka(isi) || {};
        const adaMedia = sekaliLihat.TIPE_MEDIA.some((t) => dalam?.[t]);
        console.log(`[rvo:plain] id=${p.stanzaId} enc=${p.encType} keys=${Object.keys(isi || {}).join(',')} media=${adaMedia}`);
        if (adaMedia) sekaliLihat.tangkapMentah(api, isi, p.stanzaId).catch(() => {});
      } catch (e) {
        console.log(`[rvo:plain] id=${p?.stanzaId} gagal-decode ${e?.message || e}`);
      }
    });
    client.on('message_unavailable', (e) => {
      console.log(`[rvo:unavail] id=${e?.stanzaId} type=${e?.stanzaType || ''} alasan=${e?.reason || ''}`);
    });
  }

  client.on('message', async (event) => {
    try {
      const { key, message } = event;
    const msgType = Object.keys(message)[0];
    const isDeleteEvent = msgType === 'protocolMessage' && message.protocolMessage?.type === 0;

    // ── Group event detector ──────────────────────────────────────────────────
    // Tangkap pesan sistem grup (ganti nama, icon, deskripsi, promote, dll)
    // Cek apakah ada setting detect di group_settings
    const stubType = event.messageStubType || event.msg?.messageStubType;
    const stubParams = event.messageStubParameters || event.msg?.messageStubParameters || [];
    const stubJid = event.chatJid || key?.remoteJid || '';
    if (stubType && stubJid.endsWith('@g.us')) {
      try {
        const { proto } = require('zapo-js');
        const ST = proto.WebMessageInfo.StubType;
        const gs = await db.groupSettings.get(botId, stubJid).catch(() => null);

        if (gs?.detect) {
          const actor = key?.participant || '';
          const edtr  = actor ? `@${actor.split('@')[0]}` : 'Seseorang';
          const mentions = actor ? [actor] : [];
          let txt = null;

          switch (stubType) {
            case ST.GROUP_CHANGE_SUBJECT:
              txt = `${edtr} mengubah nama grup menjadi:\n*${stubParams[0] || ''}*`; break;
            case ST.GROUP_CHANGE_ICON:
              txt = `${edtr} telah mengubah icon grup.`; break;
            case ST.GROUP_CHANGE_INVITE_LINK:
              txt = `${edtr} *mereset* link undangan grup!`; break;
            case ST.GROUP_CHANGE_DESCRIPTION:
              txt = `${edtr} mengubah deskripsi grup.\n\n${stubParams[0] || ''}`; break;
            case ST.GROUP_CHANGE_RESTRICT:
              txt = `${edtr} telah mengatur agar *${stubParams[0] === 'on' ? 'hanya admin' : 'semua peserta'}* yang dapat mengedit info grup.`; break;
            case ST.GROUP_CHANGE_ANNOUNCE:
              txt = `${edtr} telah *${stubParams[0] === 'on' ? 'menutup' : 'membuka'}* grup!\nSekarang ${stubParams[0] === 'on' ? 'hanya admin yang' : 'semua peserta'} dapat mengirim pesan.`; break;
            case ST.GROUP_PARTICIPANT_PROMOTE:
              txt = `${edtr} menjadikan @${(stubParams[0] || '').split('@')[0]} sebagai *admin*.`;
              if (stubParams[0]) mentions.push(stubParams[0]); break;
            case ST.GROUP_PARTICIPANT_DEMOTE:
              txt = `${edtr} memberhentikan @${(stubParams[0] || '').split('@')[0]} dari *admin*.`;
              if (stubParams[0]) mentions.push(stubParams[0]); break;
          }

          if (txt) {
            await client.message.send(stubJid, { text: txt, mentions });
          }
        }
      } catch { /* non-critical */ }
    }

    // Media pesan sekali-lihat diselamatkan di sini — SEBELUM pesan dilewati
    // (pesan fromMe) atau diteruskan ke plugin. WhatsApp menghapus blob media
    // sekali-lihat begitu pesannya dibuka, jadi kalau tidak disimpan sekarang,
    // `.rvo` tidak punya apa pun untuk diunduh. Pesan biasa langsung diabaikan
    // tanpa unduhan, jadi aman dipanggil untuk semua pesan.
    sekaliLihat.tangkap(api, event);

    // Pesan dari diri sendiri (akun bot): default diabaikan, KECUALI delete event
    // (dikirim dengan fromMe=true) dan KECUALI chat "Pesan ke diri sendiri".
    // Kasus 1 HP/1 nomor: bot memakai nomor pribadi user, jadi perintah dikirim
    // dari chat dengan diri sendiri. Balasan bot juga fromMe, makanya id pesan
    // yang kita kirim sendiri (cachePesanKeluar) dipakai untuk menolak echo -
    // tanpa itu bot bakal membalas balasannya sendiri tanpa henti.
    if (key?.fromMe && !isDeleteEvent) {
      const kred = client.getCredentials?.() || {};
      const tujuan = String(key?.remoteJid || event.chatJid || '');
      const nomorTujuan = tujuan.split('@')[0].split(':')[0].replace(/\D/g, '');
      const nomorDiri = new Set([
        String(botData?.bot_number || '').replace(/\D/g, ''),
        String(liveNumber || '').replace(/\D/g, ''),
        String(kred.meLid || '').split(':')[0].split('@')[0].replace(/\D/g, ''),
      ].filter(Boolean));
      // Chat "Pesan ke diri sendiri" kadang datang dengan remoteJid berupa LID
      // yang nggak ketemu di daftar identitas bot, jadi dikenali juga dari
      // isinya: DM fromMe yang diawali prefiks perintah = perintah buat bot.
      const teksMasuk = String(
        message?.conversation ||
        message?.extendedTextMessage?.text ||
        message?.imageMessage?.caption ||
        message?.videoMessage?.caption ||
        message?.documentMessage?.caption || ''
      ).trim();
      const prefiksBot = String(botData?.prefix || '.').replace(/\s/g, '') || '.';
      const diawaliPrefiks = teksMasuk !== '' && prefiksBot.split('').some(c => teksMasuk.startsWith(c));
      const keDiriSendiri = !tujuan.endsWith('@g.us') && (
        tujuan === String(kred.meLid || '') ||
        tujuan === String(kred.meJid || '') ||
        (nomorTujuan !== '' && nomorDiri.has(nomorTujuan)) ||
        diawaliPrefiks
      );
      if (!keDiriSendiri) return;
      if (!key?.id || cachePesanKeluar?.has?.(key.id)) return;
      if (diawaliPrefiks) console.log(`[Bot ${botId}] 🪞 self-chat: ${teksMasuk.slice(0, 60)}`);
    }

    // Skip pesan sistem (encryption handshake, dll) — bukan pesan user
    // Tapi protocolMessage type 0 (delete) tetap diteruskan untuk antidelete
    const SKIP_TYPES = ['senderKeyDistributionMessage', 'reactionMessage'];
    if (SKIP_TYPES.includes(msgType)) return;
    if (msgType === 'protocolMessage' && !isDeleteEvent) return;

    await db.stats.tambah('total_messages');

    const jid = event.chatJid || key?.remoteJid || '';

    // Label yang lebih bersih untuk log
    const typeLabel = {
      conversation:          'teks',
      extendedTextMessage:   'teks',
      imageMessage:          'gambar',
      videoMessage:          'video',
      audioMessage:          'audio',
      documentMessage:       'dokumen',
      stickerMessage:        'stiker',
      contactMessage:        'kontak',
      locationMessage:       'lokasi',
    }[msgType] || msgType;

    // `api` (adapter) bukan `client` mentah — plugin dari `main` manggil
    // `ctx.sock.message.send`, dan adapter yang nerjemahin ke zapo.
    const ctx = buildContext(api, event, botData);
    if (String(botId) === "4") console.log("[MFDBG]", msgType, JSON.stringify(Object.keys(message || {})), message?.stickerMessage?.audioMessage ? "[STIKER-AUDIO]" : "", message?.audioStickerMessage ? "[AS>" + JSON.stringify(Object.keys(message.audioStickerMessage?.message || {})) + "]" : "", message?.messageContextInfo ? "[MCI:" + JSON.stringify(Object.keys(message.messageContextInfo)) + (message.messageContextInfo.stanzaId ? "|ST=" + message.messageContextInfo.stanzaId : "") + "]" : "");

    // Resolusi nama chat — cache grup agar tidak fetch setiap pesan
    let chatName = jid.split('@')[0];
    try {
      if (ctx.isGroup) {
        if (groupNameCache.has(jid)) {
          chatName = groupNameCache.get(jid);
          activeGroupsPerBot.get(botId)?.set(jid, chatName);
        } else {
          const meta = await client.group.queryGroupMetadata(jid);
          if (meta?.subject) {
            chatName = meta.subject;
            groupNameCache.set(jid, meta.subject);
            activeGroupsPerBot.get(botId)?.set(jid, meta.subject);
            saveGroupsCache(botId); // persist setiap kali ada grup baru
          }
          // Populate LID → phone cache dari participant list
          if (meta?.participants) cacheLidFromMeta(meta.participants);
        }
      }
    } catch { /* fallback ke JID pendek */ }

    // Update ctx.sender dengan phone JID setelah LID cache ter-populate
    ctx.sender = await resolveLidAsync(client, ctx.sender);
    // DM dari LID: jid chat juga di-resolve ke PN biar reply/kirim konsisten
    if (!ctx.isGroup && String(ctx.jid).endsWith('@lid')) {
      const pn = await resolveLidAsync(client, ctx.jid);
      if (pn !== ctx.jid) ctx.jid = pn;
    }
    // Resolve mentionedJids di ctx juga setelah cache ter-populate
    if (ctx.mentioned) ctx.mentioned = ctx.mentioned.map(m => resolveLid(m));

    // Nomor asli pengirim. Di grup LID, `ctx.sender` bisa masih `...@lid` —
    // query DB & bandingin ke *_number WAJIB pakai nomor, kalau nggak
    // isPremium/isOwner/isDev meleset (dev/owner kelihatan kayak user biasa).
    // Satu sumber dipakai bareng biar nggak ada yang lupa resolve.
    const senderNum = nomorPengirim(ctx.sender);

    // Inject isPremium — query DB, cek juga premium_expired
    ctx.isPremium = false;
    try {
      const pm = await db.rpg.premium(botId, ctx.sender);
      if (pm && pm.premium) {
        const exp = pm.premium_expired;
        ctx.isPremium = !exp || new Date(exp) > new Date();
      }
    } catch { /* fallback false */ }

    // Inject isAdmin/isOwner ke ctx
    ctx.isOwner = false;
    ctx.isAdmin = false;
    try {
      const daftarNomorOwner = daftarOwner(botData);
      if (senderNum && daftarNomorOwner.includes(senderNum)) ctx.isOwner = true;
      if (ctx.isGroup) {
        const meta = await client.group.queryGroupMetadata(jid).catch(() => null);
        if (meta?.participants) {
          const p = meta.participants.find(
            p => p.jid === ctx.sender || p.lid === ctx.sender ||
                 (p.phoneNumber && p.phoneNumber.includes(senderNum))
          );
          if (p?.isAdmin || p?.isSuperAdmin) ctx.isAdmin = true;
        }
      }
    } catch { /* fallback false */ }

    // ── Inject isDev — DEVELOPER_NUMBER (boleh >1, dipisah koma) ─────────────
    // Dev itu peran TERTINGGI: bukan pemilik bot, tapi yang ngoprek kodenya.
    // Dihitung di sini juga (bukan cuma di greeting) biar role & gate bisa pakai.
    ctx.isDev = Boolean(senderNum) && DEV_NUMBERS.has(senderNum);

    // ── Role — urutan dari yang paling sakti ─────────────────────────────────
    // dev > owner > premium > user.
    // Dev di ATAS owner: owner itu pemilik bot, dev yang ngoprek kodenya.
    // Dihitung SEKALI di sini, jadi semua tampilan & gate baca sumber yang sama
    // (dulu `.limit` cuma lihat kolom `premium` di DB, jadi owner+dev pun
    // kelihatan 'User biasa').
    // Admin grup SENGAJA nggak jadi role: itu hak di dalam satu grup
    // (ctx.isAdmin, dipakai buat gate fitur grup), bukan tingkat pengguna.
    // Dipakai `.menu`, `.limit`, `.bot`, `.crm`, `.listuser`.
    ctx.role = ctx.isDev     ? 'dev'
      : ctx.isOwner          ? 'owner'
      : ctx.isPremium        ? 'premium'
      : 'user';

    // ── Mode Akses (panel: Public / Self) ────────────────────────────────────
    // Self = bot cuma balas owner, developer, dan nomor bot sendiri.
    // Orang lain: diabaikan total — tanpa balasan, tanpa lolos ke plugin.
    if (!bolehBalas(botData, { id: ctx.sender, nomor: senderNum })) {
      console.log(`[Bot ${botId}] 🔒 mode self: pesan dari ${senderNum || ctx.sender} diabaikan`);
      return;
    }

    // ── Owner greeting ────────────────────────────────────────────────────────
    // Pakai `ctx.isOwner` yang SUDAH dihitung di atas — jangan bandingkan nomor
    // sendiri di sini. Dulu blok ini punya perbandingan terpisah, jadi hasilnya
    // bisa BEDA dengan gate owner: begitu sender datang sebagai LID (umum di
    // chat pribadi) nomor tidak ke-resolve, dan owner dianggap bukan owner.
    // Satu sumber kebenaran, satu hasil.
    // Cooldown: 45 menit per grup (biar tidak spam setiap chat)
    if (ctx.isGroup && ctx.isOwner && getBotGlobalSetting(botId, 'sambutan', true)) {
      try {
        const cdKey  = `${botId}:${jid}`;
        const last   = ownerGreetCooldown.get(cdKey) || 0;
        const COOLDOWN = 45 * 60 * 1000;
        if (Date.now() - last > COOLDOWN) {
          ownerGreetCooldown.set(cdKey, Date.now());
          const ownerName = botData.owner_name || 'Owner';
          const mention   = ctx.sender.split('@')[0];
          await client.message.send(jid,
            `📣 *Perhatian semua!*\n\n@${mention} — *${ownerName}* telah hadir! Beri hormat! 🫡`,
            { mentions: [ctx.sender] }
          );
        }
      } catch { /* non-critical */ }
    }

    // ── Developer greeting ────────────────────────────────────────────────────
    // Sama seperti owner: pakai `ctx.isDev` (Set DEV_NUMBERS yang sudah dipecah
    // per koma). Dulu blok ini membaca `process.env.DEVELOPER_NUMBER` lalu
    // membuang SEMUA non-digit — dengan nomor jamak ("628a,628b") itu menyatu
    // jadi satu angka palsu yang tidak pernah cocok. Sekarang ikut Set-nya.
    if (ctx.isDev) {
      try {
        const cdKey = `dev:${botId}:${jid}`;
        const last  = devGreetCooldown.get(cdKey) || 0;
        if (Date.now() - last > 45 * 60 * 1000) { // 45 menit
          devGreetCooldown.set(cdKey, Date.now());
          await client.message.send(jid,
            `yah ada dev, bteh gweh jirrr 😭`,
            { quote: { id: ctx.msg?.key?.id, key: ctx.msg?.key, message: ctx.msg?.message } }
          );
        }
      } catch { /* non-critical */ }
    }
    const senderName     = event.pushName || jid.split('@')[0];
    const senderResolved = resolveLid(ctx.sender);
    const senderPhone = senderResolved.split('@')[0];
    // Replace LID di body untuk log yang lebih readable
    const bodyForLog = ctx.body.replace(/@(\d{15,})/g, (match, lid) => {
      const resolved = resolveLid(`${lid}@lid`);
      return resolved.endsWith('@lid') ? match : `@${resolved.split('@')[0]}`;
    });
    const preview = bodyForLog ? `: ${bodyForLog.slice(0, 80)}` : ` [${typeLabel}]`;
    // Log web terminal pakai nama, log PM2 pakai nomor
    const logLine = ctx.isGroup
      ? `${senderPhone} @ ${chatName}${preview}`
      : `${senderPhone}${preview}`;
    const logLineDisplay = ctx.isGroup
      ? `${senderName} @ ${chatName}${preview}`
      : `${senderName}${preview}`;

    broadcast(botId, 'message', {
      from:     jid,
      pushName: event.pushName,
      type:     typeLabel,
      body:     ctx.body,
    });

    try {
      require('./publicActivity').recordMessage('whatsapp', senderPhone, typeLabel || (ctx.isCmd ? ctx.command : 'teks'));
    } catch {}

    // ── Autoread — centang biru semua pesan ──────────────────────────────────
    if (getBotGlobalSetting(botId, 'autoread')) {
      client.message.read([{ remoteJid: jid, id: key?.id || '', fromMe: false }]).catch(() => {});
    }

    // ── Filter Grup Utama + Grup Sewa ─────────────────────────────────────────
    // Bot hanya respon di: grup utama (main_groups) ATAU grup sewa aktif
    // Kalau main_groups kosong = respon di semua grup (mode bebas)
    // Pesan dari DM selalu diproses
    if (ctx.isGroup && botData.main_groups) {
      try {
        const mainList = botData.main_groups.split(',').map(s => s.trim()).filter(Boolean);
        if (mainList.length > 0) {
          const isMainGroup = mainList.includes(jid);
          // Cek grup sewa aktif
          let isSewaGroup = false;
          if (!isMainGroup) {
            // Cek pending sewa (expired_at NULL, pending_ms ada) → aktifkan sekarang
            const pending = await db.sewa.pending(botId, jid);
            if (pending) {
              const expiredAt = Date.now() + Number(pending.pending_ms);
              await db.sewa.aktifkanPending(pending.id, jid.split('@')[0], expiredAt);
              // Coba update nama grup
              try {
                const meta = await client.group.queryGroupMetadata(jid);
                if (meta?.subject) await db.sewa.setNama(pending.id, meta.subject);
              } catch {}
              console.log(`[Bot ${botId}] ✅ Sewa pending diaktifkan untuk grup: ${jid}`);
              isSewaGroup = true;
            } else {
              isSewaGroup = await db.sewa.aktif(botId, jid);
            }
          }
          if (!isMainGroup && !isSewaGroup) {
            // Cek apakah grup sedang dalam proses addsewa — jangan leave dulu
            if (isPendingSewa(botId, jid)) return;

            // Throttle — kirim pesan + leave hanya sekali per 10 menit per grup
            const throttleKey = `${botId}:${jid}`;
            if (!notifiedUnregistered.has(throttleKey)) {
              notifiedUnregistered.set(throttleKey, Date.now());
              setTimeout(() => notifiedUnregistered.delete(throttleKey), 10 * 60 * 1000);

              try {
                await client.message.send(jid, `grup apa ini anj 😹\n\nBot ini tidak aktif di grup ini. Sewa dulu baru bisa dipakai!\n\nHubungi owner untuk info sewa:`);
                if (botData.owner_number && botData.owner_name) {
                  const ownerPhone = botData.owner_number.replace(/\D/g, '');
                  const vcard =
                    `BEGIN:VCARD\nVERSION:3.0\nFN:${botData.owner_name}\nTEL;type=CELL;type=VOICE;waid=${ownerPhone}:+${ownerPhone}\nEND:VCARD`;
                  await client.message.send(jid, {
                    contactMessage: {
                      displayName: botData.owner_name,
                      vcard,
                    }
                  });
                }
                // Delay lalu leave
                await new Promise(r => setTimeout(r, 3000));
                await client.group.leaveGroup([jid]).catch(() => {});
                console.log(`[Bot ${botId}] 🚪 Leave grup tidak terdaftar: ${jid}`);
              } catch { /* non-critical */ }
            }
            return;
          }
        }
      } catch { /* jika error, lanjut saja */ }
    }

    // ── Nyimak — bot diam total, skip semua command ───────────────────────────
    if (getBotGlobalSetting(botId, 'nyimak') && ctx.isCmd) {
      // log tetap jalan, tapi tidak diproses plugin
      console.log(`[Bot ${botId}] 🤫 nyimak: ${logLine}`);
      return;
    }

    // ── Gconly / Pconly — batasi bot hanya di grup atau hanya di chat pribadi ──
    // Owner dikecualikan supaya masih bisa .off kalau salah set.
    if (ctx.isCmd && !ctx.isOwner) {
      if (getBotGlobalSetting(botId, 'gconly') && !ctx.isGroup) {
        // Pengecualian sempit: Werewolf butuh aksi rahasia lewat DM (kill/cek/obat).
        // Hanya command .ww dan hanya selama ada game yang sedang berjalan.
        const cmd = String(ctx.command || '').toLowerCase();
        const wwCmd = cmd === 'ww' || cmd === 'werewolf';
        const ucCmd = cmd === 'uc' || cmd === 'undercover';
        const susCmd = cmd === 'sus' || cmd === 'supersus';
        if (wwCmd) {
          if (!(await adaWerewolfJalan(botId))) {
            // Jangan diam: pemain sering DM saat game belum jalan / ke bot lain.
            await client.message.send(ctx.jid,
              '⚠️ Tidak ada game *Werewolf* yang sedang jalan di bot ini.\n\n' +
              '• Pastikan game-nya sudah dimulai (*.ww mulai*) di grup.\n' +
              '• Kalau grup pakai bot lain, DM ke nomor bot yang dipakai grup itu.'
            ).catch(() => {});
            return;
          }
        } else if (susCmd) {
          const { adaSuperSusJalan } = require('./supersus');
          if (!adaSuperSusJalan(botId, ctx.sender)) {
            await client.message.send(ctx.jid,
              '⚠️ Tidak ada game *SuperSus* yang sedang jalan untuk kamu.\n\n' +
              '• Pastikan game sudah dimulai (*.sus mulai*) di grup.\n' +
              '• Kartu peran & tugas dikirim ke chat pribadi bot ini.'
            ).catch(() => {});
            return;
          }
        } else if (ucCmd) {
          if (!(await adaUndercoverJalan(botId))) {
            await client.message.send(ctx.jid,
              '⚠️ Tidak ada game *Undercover* yang sedang jalan di bot ini.\n\n' +
              '• Kartu peran & tebakan Mr. White baru bisa dipakai setelah game dimulai (*.uc mulai*).\n' +
              '• Kalau grup pakai bot lain, DM ke nomor bot yang dipakai grup itu.'
            ).catch(() => {});
            return;
          }
        } else {
          // Chat ke diri sendiri ("Pesan ke diri sendiri") tetap dilayani walau
          // gconly aktif: itu akun bot sendiri, bukan DM orang lain.
          const nomorSendiri = String(botData?.bot_number || '').replace(/\D/g, '');
          const dariDiriSendiri = !!nomorSendiri && nomorPengirim(ctx.sender) === nomorSendiri;
          // Premium tetap dilayani di chat pribadi walau gconly aktif.
          if (!dariDiriSendiri && !ctx.isPremium) {
            console.log(`[Bot ${botId}] 🚧 gconly: command dari chat pribadi diabaikan: ${logLine}`);
            return;
          }
        }
      }
      if (getBotGlobalSetting(botId, 'pconly') && ctx.isGroup) return;
    }

    // ── Grup dibisukan (`.mute`) — bot diam total di grup itu ──────────────────
    // Dicek SEBELUM dispatch plugin, jadi kena semua pesan (command maupun
    // obrolan) termasuk antispam/welcome yang jalan sendiri. `.unmute` dan
    // `.listmute` dikecualikan — kalau nggak, nggak ada jalan keluar buat
    // ngebalikin dan bot cuma bisa di-unmute lewat restart.
    if (ctx.jid && !BEBAS_SAAT_MUTE.has(ctx.command) && getMuteGrup(botId, ctx.jid)) {
      console.log(`[Bot ${botId}] 🔇 grup dibisukan, dilewati: ${logLine}`);
      return;
    }

    // ── Gerbang registrasi — auto-daftar user baru ──────────────────────────
    // User yang belum pernah daftar langsung di-register otomatis begitu
    // kirim command apapun. Nama = pushName WA saat itu (bisa diganti via .uptname).
    if (ctx.isCmd) {
      try {
        const regRows = await db.rpg.terdaftar(botId, ctx.sender);
        const isRegistered = regRows?.registered === 1;

        if (!isRegistered) {
          // Owner — auto-daftar pakai owner_name, tanpa interrupt apapun
          if (ctx.isOwner) {
            const baseName = (botData.owner_name || ctx.pushName || 'Owner')
              .replace(/[^a-zA-Z0-9 ]/g, '').trim().slice(0, 20);
            const namaOwner = baseName || 'Owner';
            const defaultLim = botData.daily_limit || parseInt(process.env.DEFAULT_LIMIT || '20', 10);
            await db.rpg.daftarPemilik(botId, ctx.sender, namaOwner, defaultLim);
          } else {
            // User biasa — auto-register pakai pushName WA
            const baseName = (ctx.pushName || 'User')
              .replace(/[^a-zA-Z0-9 ]/g, '').trim().slice(0, 20);
            const namaUser = baseName || 'User';
            const defaultLim = botData.daily_limit || parseInt(process.env.DEFAULT_LIMIT || '20', 10);
            await db.rpg.daftarUser(botId, ctx.sender, namaUser, defaultLim);
            // Kasih tahu sekali aja — user baru auto-register
            const notifKey = `auto:${botId}:${ctx.sender}`;
            if (!notifiedUnregistered.has(notifKey)) {
              notifiedUnregistered.set(notifKey, Date.now());
              setTimeout(() => notifiedUnregistered.delete(notifKey), 24 * 60 * 60 * 1000);
              await client.message.send(ctx.jid,
                `✨ *Kamu otomatis terdaftar!*\n\n` +
                `Halo *${namaUser}*! Akun kamu langsung aktif tanpa daftar.\n\n` +
                `👤 Nama  : *${namaUser}*\n` +
                `⭐ Level : 1\n\n` +
                `Mau ganti nama? Ketik *${botData.prefix || '.'}uptname <nama>*\n` +
                `Cek akun: *${botData.prefix || '.'}profil*`
              ).catch(() => {});
            }
          }
        }
      } catch (regErr) {
        // DB error — jangan blokir, biarkan command jalan (log saja)
        console.error(`[Bot ${botId}] Gerbang registrasi DB error:`, regErr.message);
      }
    }

    // ── Kuota pesan paket ────────────────────────────────────────────────────
    // Paket TIDAK membatasi fitur — semua command terbuka untuk semua paket.
    // Yang dijual cuma KUOTA PESAN, MASA AKTIF, dan JUMLAH OWNER NUMBER.
    // Ditaruh SESUDAH gerbang registrasi (biar member otomatis sudah ada) dan
    // SEBELUM potong limit RPG: kalau ditaruh sesudah, pesan yang seharusnya
    // ditolak kepalang motong `lim` user.
    //
    // Owner & admin selalu lolos: kuota habis = mereka terkunci dari botnya
    // sendiri, dan satu-satunya jalan keluar cuma panel web.
    if (!ctx.isOwner && !ctx.isDev) {
      const gate = require('./gatePaket');
      const habis = await gate.kuotaHabis(botId, botData);
      // Kabari pemiliknya SEBELUM pesannya ditolak — kalau tidak, satu-satunya
      // tanda kuotanya habis adalah bot yang diam. Tidak di-await: peringatan
      // itu bonus, pesannya yang utama.
      require('./kuota').peringatanKuota(botId, botData).catch(() => {});
      if (habis) {
        console.log(`[Bot ${botId}] 🚫 kuota pesan habis — dilewati: ${logLine}`);
        return;
      }
    }

    // ── Cek & potong limit per command ───────────────────────────────────────
    // Owner dan premium skip sepenuhnya — user biasa kena limit kalau command
    // ada di PLUGIN_LIMITED_CMDS (dikumpulkan dari tiap plugin saat boot)
    if (ctx.isCmd && !ctx.isOwner && !ctx.isPremium && PLUGIN_LIMITED_CMDS.has(ctx.command)) {
      try {
        const limRows = await db.rpg.limit(botId, ctx.sender);
        const curLim = limRows?.lim ?? 0;
        if (curLim <= 0) {
          await client.message.send(ctx.jid,
            `❌ *Limit habis!*\n\nLimit kamu sudah habis hari ini.\n💎 Sisa limit: *0*\n\nTunggu reset harian jam *00:00* atau hubungi owner untuk tambah limit.`
          );
          return;
        }
        // Potong 1 limit
        await db.rpg.pakaiLimit(botId, ctx.sender);
      } catch { /* non-critical, lanjut */ }
    }

    // Jalankan semua plugin
    let cmdHandled = false;
    // Cooldown terpusat: tolak SEBELUM plugin manapun jalan, supaya efek
    // samping plugin (kirim pesan, update DB) tidak terjadi pada spam.
    // Return-true = "sudah ditangani, jangan teruskan". Plugin-plugin di
    // bawah return false untuk command yang bukan urusan mereka — jadi
    // kalau cooldown TIDAK menolak, mereka semua tetap di-loop normal.
    const { cooldownGuard } = require('./cooldown');
    const cd = await cooldownGuard(ctx);
    if (!cd.ok) { cmdHandled = true; }   // pesan sudah dibalas (atau sengaja diam) di dalam cooldownGuard
    // Pertanyaan plugin yang sedang menunggu jawaban dicek SEBELUM plugin lain:
    // plugin diproses urut nama file, jadi `00-game.js` (yang menelan semua teks
    // non-perintah saat ada game aktif) bisa mencuri balasan `1`/`0` milik plugin
    // lain — lihat engine/antrianPrompt.js.
    else if (await antrianPrompt.jalankan(ctx)) { cmdHandled = true; }
    else for (const handler of plugins) {
      try {
        const handled = await handler(ctx);
        if (handled) { cmdHandled = true; break; }
      } catch (e) {
        console.error(`[Bot ${botId}] 💥 Plugin error [${ctx.command || '?'}]: ${e.message}`);
        await logBot(botId, 'cmderr', `${ctx.command || '?'}: ${e.message}`);
        cmdHandled = true;
        break;
      }
    }

    // Log warna sesuai hasil
    console.log(`[Bot ${botId}] ${logLine}`);
    if (ctx.isCmd) {
      if (!cmdHandled) console.log(`[Bot ${botId}] ❓ Command tidak dikenal: ${logLine}`);
      await logBot(botId, cmdHandled ? 'cmd' : 'cmderr', logLineDisplay);
    } else {
      await logBot(botId, 'info', logLineDisplay);
    }
  } catch (err) {
    console.error(`[Bot ${botId}] Message processing error:`, err?.message || err);
  }
  });

  // ── Welcome / Bye hook ────────────────────────────────────────────────────
  // zapo-js emits 'group_participants' when members join/leave.
  // Logika dipindah ke engine/participan.js (Tahap 0e) agar bisa diuji terpisah.
  // Adapter zapo meng-emit 'group-participants.update' (lihat
  // engine/zapo/client.js bridgeEvents). Dulu engine mendengar
  // 'group_participants' yang tidak pernah di-emit, jadi welcome/bye/autoacc
  // tidak pernah jalan. Dengar dua-duanya supaya aman lintas adapter.
  const tanganiParticipan = (event) => {
    require('./participan').tangani({ botId, client: api, event, logBot }).catch(() => {});
  };
  // Jalur ini memakai WaClient mentah dari zapo, jadi yang benar-benar datang
  // adalah event `group` ({ action, groupJid, participants: [{ jid, phoneJid }] }).
  // Nama gaya engine lama ('group-participants.update' / 'group_participants')
  // tidak pernah di-emit di sini, jadi welcome/bye/autoacc tidak jalan walaupun
  // saklarnya sudah nyala di panel. Sekarang event mentah itu diterjemahkan.
  client.on('group', (event) => {
    const aksi = String(event?.action || '');
    const action = aksi === 'add' ? 'add'
      : (aksi === 'remove' || aksi === 'leave') ? 'remove'
      : (aksi === 'request' || aksi === 'membership_request') ? 'request'
      : null;
    if (!action) return;
    const peserta = (Array.isArray(event?.participants) ? event.participants : [])
      .map((p) => (p && typeof p === 'object' ? (p.phoneJid || p.jid || p.lidJid) : p))
      .filter(Boolean);
    const groupJid = event?.groupJid || event?.chatJid;
    if (!peserta.length || !groupJid) return;
    tanganiParticipan({ jid: groupJid, action, participants: peserta });
  });
  client.on('group-participants.update', tanganiParticipan);
  client.on('group_participants', tanganiParticipan);

  // ── Pairing code mode ─────────────────────────────────────────────────────
  if (usePairingCode && botData.bot_number) {
    // Samakan dengan aturan panel: 08xx/8xx -> 628xx. WhatsApp menolak
    // nomor tanpa kode negara dan dulu errornya cuma masuk log.
    let phoneNumber = String(botData.bot_number).replace(/\D/g, '');
    if (phoneNumber.startsWith('0')) phoneNumber = '62' + phoneNumber.slice(1);
    else if (phoneNumber.startsWith('8')) phoneNumber = '62' + phoneNumber;

    // Docs zapo-js: "wait for auth_pairing_required OR any QR" — keduanya
    // menandakan server sudah siap menerima pairing code request
    const serverReadyPromise = new Promise((resolve) => {
      client.once('auth_qr', resolve);
      client.once('auth_pairing_required', resolve);
    });

    // Pasang listener SEBELUM connect()
    const connectPromise = client.connect();

    // Tunggu server siap
    serverReadyPromise.then(async () => {
      try {
        await logBot(botId, 'info', 'Server siap, meminta pairing code...');
        // zapo: requestPairingCode(phone, shouldShowPushNotification?, customCode?)
        // param ke-2 = boolean, param ke-3 = kode 8 char (uppercase A-Z/0-9).
        const code = await client.auth.requestPairingCode(phoneNumber);
        const formatted = String(code).match(/.{1,4}/g)?.join('-') || code;
        await logBot(botId, 'info', `Pairing Code: ${formatted}`);
        broadcast(botId, 'pairing_code', { code: formatted });
      } catch (e) {
        await logBot(botId, 'error', `Gagal mendapatkan pairing code: ${e.message}`);
        // Kabari panel supaya user melihat alasannya, bukan menunggu kode
        // yang tidak akan datang.
        broadcast(botId, 'pairing_error', { message: e.message || 'Gagal mendapatkan pairing code' });
      }
    });

    return connectPromise.catch(async (e) => {
      await logBot(botId, 'error', `Connect error: ${e.message}`);
    });

  } else {
    // QR mode
    return client.connect().catch(async (e) => {
      await logBot(botId, 'error', `Connect error: ${e.message}`);
    });
  }
}

// ─── Stop bot manual (dipakai clearSession/stop/delete) ─────────────────────
// Set flag stoppingBots DULUAN sebelum disconnect, biar auto-reconnect
// (5 detik di handler connection close) nggak start ulang bot yang lagi
// di-stop — kalau sampai start ulang, session.db ke-lock (EPERM di Windows)
// dan clearSession gagal hapus folder session basi.
async function stopWhatsAppBot(botId) {
  stoppingBots.add(botId);
  const inst = activeBots.get(botId);
  if (inst) {
    try {
      if (typeof inst?.disconnect === 'function') await inst.disconnect();
      else if (typeof inst?.destroy === 'function') await inst.destroy();
    } catch { /* ignore */ }
    // disconnect() kadang resolve sebelum event 'close' kebawa — kasih
    // waktu event loop buat proses close + bersihin file handle SQLite
    await new Promise(r => setTimeout(r, 1500));
    if (activeBots.has(botId)) activeBots.delete(botId);
  }
  stoppingBots.delete(botId);
  // Niat user = berhenti. Disimpan di DB supaya supervisor & auto-start boot
  // tahu bot ini memang dimatikan, bukan mati karena crash.
  if (!restartingBots.has(Number(botId))) {
    try { await db.bot.setRunning(Number(botId), 0); } catch { /* opsional */ }
  }
}

// ─── Restart satu bot (command `.restart` & HTTP /api/bots/:id/restart) ───────
// SATU jalur restart. Jangan pakai stopWhatsAppBot() sendirian: dia nge-nol-in
// is_running di DB (niat "stop"), jadi auto-start pas boot server bakal
// ninggalin bot ini. Di sini: tandai restartingBots + is_running=1 DULUAN.
async function restartWhatsAppBot(botId) {
  botId = Number(botId);
  const botData = await db.bot.get(botId);
  if (!botData) throw new Error('Bot tidak ditemukan');
  if (!activeBots.has(botId)) throw new Error('Bot tidak sedang berjalan');

  restartingBots.add(botId);
  try {
    await db.bot.setRunning(botId, 1);
    await stopWhatsAppBot(botId);
    return await startWhatsAppBot(botData, pairingBots.has(botId));
  } catch (e) {
    restartingBots.delete(botId); // gagal -> jangan tinggalin flag nyangkut
    throw e;
  }
}

// Command WA `.restart` nggak boleh nunggu handshake (~10 detik) — handler
// pesan jangan ditahan. Cukup jalanin restartWhatsAppBot() tanpa di-await.
function restartWhatsAppBotInBackground(botId) {
  return restartWhatsAppBot(botId);
}

// Kapan bot terakhir nyambung ke WA (ms epoch, 0 kalau belum pernah).
function getBotConnectedAt(botId) {
  return botConnectedAt.get(Number(botId)) || 0;
}

function botNyangkut(botId) {
  return restartingBots.has(Number(botId));
}

// Dipakai supervisor auto-reconnect. Bot yang sedang di-restart manual sengaja
// dianggap hidup supaya supervisor tidak menabraknya.
function isWhatsAppAlive(botId) {
  return activeBots.has(Number(botId)) || restartingBots.has(Number(botId));
}

module.exports = {
  startWhatsAppBot, stopWhatsAppBot,
  restartWhatsAppBot, restartWhatsAppBotInBackground, getBotConnectedAt, botNyangkut,
  isWhatsAppAlive,
  setWsBroadcast, getBotGlobalSetting, setBotGlobalSetting,
  logBot,
  loadPlugins,
};
