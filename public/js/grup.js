/* public/js/grup.js — Manajemen Ruang per bot (WhatsApp / Telegram / Discord, mengikuti platform bot).
 *
 * Sumber kebenaran daftar ruang = WhatsApp (bukan cache). Halaman ini:
 *  - memantau nomor & status bot (WebSocket + polling cadangan)
 *  - kalau nomor bot berganti / bot tersambung ulang -> daftar dibuang & diambil ulang dari WhatsApp
 *  - sinkron otomatis berkala, dan ruang yang sudah tidak diikuti bot langsung hilang dari daftar
 *  - 502/404/403 saat buka ruang diverifikasi ke daftar live, bukan cuma ditampilkan sebagai error
 */
(function () {
  'use strict';

  var botId = location.pathname.split('/')[2];
  var ENC = encodeURIComponent;
  var BOT_URL = '/api/bots/' + ENC(botId);
  var API = BOT_URL + '/groups';

  var POLL_BOT = 15000;      // cek status/nomor bot
  var POLL_LIST = 45000;     // sinkron daftar ruang
  var POLL_DETAIL = 30000;   // sinkron ruang yang sedang dibuka
  var MIN_GAP_LIST = 2500;   // jarak minimal antar sinkron live (anti spam ke WhatsApp)

  var S = {
    daftar: [],
    aktif: null,
    meta: null,
    setting: {},
    proteksi: null,
    requests: [],
    mute: false,
    sewa: null,
    bisaSewa: false,
    tab: 'umum',
    bot: { nomor: null, nama: null, status: '', online: false, dimuat: false },
    epoch: 0,            // naik tiap nomor bot berganti: hasil request lama dibuang
    reqDetail: 0,
    listBusy: false,
    listPromise: null,
    listAgain: false,
    listAt: 0,
    sync: null,
    gagalBerturut: 0,
    retryTimer: null,
    wsOk: false,
    antrian: {},
    simpanTimer: null,
    sedangSimpan: false,
    pertama: true,
    plat: 'whatsapp',
    cariReq: '',
    reqLimit: 50,
    bulkBusy: false
  };

  /* ---------- konfigurasi per platform ---------- */
  var PLAT = {
    whatsapp: {
      nama: 'WhatsApp', ikon: 'chat', ruang: 'grup', idBot: 'Nomor bot aktif', idBotKecil: 'nomor bot',
      subStat: 'grup yang sedang diikuti nomor bot', keluar: 'Keluar ruang', owner: 'owner',
      tambahHint: '62812xxxx (pisah koma)',
      f: { tutup: 1, tambah: 1, permintaan: 1, promote: 1, undang: 1, autoacc: 1, dokumen: 1, mute: 1, sewa: 1, proteksi: 1, premium: 1 }
    },
    telegram: {
      nama: 'Telegram', ikon: 'send', ruang: 'grup', idBot: 'Username bot', idBotKecil: 'akun bot',
      subStat: 'grup tempat bot menjadi anggota', keluar: 'Keluar grup', owner: 'creator',
      tambahHint: '',
      f: { tutup: 1, tambah: 0, permintaan: 1, promote: 1, undang: 1, autoacc: 1, dokumen: 0, mute: 0, sewa: 0 },
      noteTambah: 'Telegram tidak mengizinkan bot menambah anggota langsung. Bagikan link undangan lewat tombol di atas.'
    },
    discord: {
      nama: 'Discord', ikon: 'pad', ruang: 'server', idBot: 'Akun bot', idBotKecil: 'akun bot',
      subStat: 'server tempat bot terpasang', keluar: 'Keluarkan bot dari server', owner: 'owner',
      tambahHint: '',
      f: { tutup: 0, tambah: 0, permintaan: 0, promote: 0, undang: 1, autoacc: 0, dokumen: 0, mute: 0, sewa: 0 },
      noteTambah: 'Discord tidak mengizinkan bot menambah anggota langsung. Bagikan link undangan lewat tombol di atas.'
    }
  };
  function P() { return PLAT[S.plat] || PLAT.whatsapp; }
  function deteksiPlatform(b) {
    var p = String(b.platform || b.type || '').toLowerCase();
    if (/^(tele|tg)/.test(p)) return 'telegram';
    if (/^(disc|dc)/.test(p)) return 'discord';
    return 'whatsapp';
  }
  function identBot(b, plat) {
    var raw = b.bot_number || b.number || b.nomor || b.bot_username || b.username || b.bot_id || b.client_id;
    if (raw == null || raw === '') return null;
    return plat === 'whatsapp' ? (String(raw).replace(/\D/g, '') || null) : String(raw).replace(/^@/, '').trim().toLowerCase();
  }
  function tampilBot(n) {
    if (!n) return '—';
    if (S.plat === 'whatsapp') return fmtHp(n);
    if (S.plat === 'telegram' && !/^\d+$/.test(n)) return '@' + n;
    return n;
  }
  function idRuang(o) { return o.username ? '@' + o.username : ''; }
  function idAnggota(p) {
    if (S.plat === 'whatsapp') { var h = nomorHp(p); return h ? fmtHp(h) : 'Nomor disembunyikan'; }
    if (p.username) return (S.plat === 'telegram' && p.username.charAt(0) !== '@' ? '@' : '') + p.username;
    return '';
  }
  function idDariJid(jid) { if (S.plat !== 'whatsapp' || /@lid$/.test(jid)) return 'anggota ini'; return fmtHp(nomorDariJid(jid)); }
  function isBot(p) {
    if (p.me || p.isBot) return true;
    var id = S.bot.nomor;
    if (!id) return false;
    return String(p.phone || '').replace(/\D/g, '') === id || nomorDariJid(p.jid).toLowerCase() === id || String(p.nomor || '').toLowerCase() === id || String(p.username || '').toLowerCase() === id;
  }
  function terapkanPlatform() {
    var p = P();
    document.body.setAttribute('data-plat', S.plat);
    var ic = (typeof window.platIcon === 'function') ? window.platIcon(S.plat, 20) : svg(p.ikon, 18);
    $('plat-chip').innerHTML = ic + '<span class="rg-plat-nm">' + esc(p.nama) + '</span>';
    $('plat-chip').title = p.nama;
    $('plat-chip').setAttribute('aria-label', p.nama);
    $('st-nomor-lbl').textContent = p.idBot;
    $('st-ruang-sub').textContent = p.subStat;
    $('cari').placeholder = 'Cari nama ' + p.ruang + '…';
  }


  /* ---------- util ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function inisial(n) { var m = String(n || '').match(/[\p{L}\p{N}]/u); return m ? m[0].toUpperCase() : ''; }
  function nomorDariJid(jid) { return String(jid || '').split('@')[0].split(':')[0]; }
  function normNomor(v) { var d = String(v == null ? '' : v).replace(/\D/g, ''); return d || null; }
  function warna(jid) { var h = 0, s = String(jid); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 5; }
  function toast(pesan, err) {
    if (window.uiToast) window.uiToast(pesan, err ? 4200 : 2600);
  }
  /* Tanya durasi premium. Hasil: 0 = permanen, >0 = jumlah hari, null = batal. */
  function tanyaDurasiPremium(nama) {
    var bersih = function (v) {
      if (v === null || v === undefined) return null;
      v = String(v).trim();
      if (!v) return 0;
      var n = parseInt(v, 10);
      if (!(n >= 1 && n <= 3650)) { toast('Durasi premium 1\u20133650 hari'); return null; }
      return n;
    };
    if (!window.uiPrompt) {
      return Promise.resolve(bersih(window.prompt('Premium berapa hari untuk ' + nama + '? Kosongkan untuk permanen.', '30')));
    }
    return window.uiPrompt('Premium berapa hari untuk ' + nama + '?', {
      title: 'Jadikan premium',
      ok: 'Terapkan',
      placeholder: '30',
      hint: 'Isi 1\u20133650 hari, atau kosongkan untuk permanen.',
      min: 1,
      max: 3650
    }).then(bersih);
  }
  function tanya(pesan, opsi) {
    return window.uiConfirm ? window.uiConfirm(pesan, opsi) : Promise.resolve(window.confirm(pesan));
  }
  /* ---------- ikon (SVG, tanpa emoji) ---------- */
  var IC = {
    chat: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.7-.8L3 21l1.9-5.3A8.4 8.4 0 1 1 21 11.5z"/>',
    send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
    pad: '<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 12.5h4M9 10.5v4"/><path d="M15.5 11.5h.01M18 13.5h.01"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    server: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>'
  };
  function svg(n, s) {
    s = s || 18;
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (IC[n] || '') + '</svg>';
  }
  // Avatar: foto asli kalau ada (o.avatar), kalau gagal/kosong -> huruf pertama, kalau tidak ada huruf -> ikon.
  function avatarHTML(o, extra, anggota) {
    var ini = inisial(o.nama);
    var ukuran = extra === 'big' ? 28 : (extra === 'sm' ? 15 : 18);
    var fb = ini ? esc(ini) : svg(anggota ? 'user' : (S.plat === 'discord' ? 'server' : 'users'), ukuran);
    var img = o.avatar ? '<img class="rg-img" src="' + esc(o.avatar) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />' : '';
    return '<span class="rg-ava ' + (extra || '') + ' c' + warna(o.jid) + (img ? ' has-img' : '') + '"><span class="rg-fb">' + fb + '</span>' + img + '</span>';
  }
  document.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains('rg-img')) {
      var w = t.parentNode;
      t.remove();
      if (w && w.classList) w.classList.remove('has-img');
    }
  }, true);

  function waktuRel(t) {
    t = Number(t);
    if (!t) return '';
    if (t < 1e12) t *= 1000;
    var d = Math.round((Date.now() - t) / 1000);
    if (d < 60) return 'baru saja';
    if (d < 3600) return Math.floor(d / 60) + ' mnt lalu';
    if (d < 86400) return Math.floor(d / 3600) + ' jam lalu';
    if (d < 86400 * 30) return Math.floor(d / 86400) + ' hari lalu';
    return new Date(t).toLocaleDateString('id-ID');
  }
  function metodeLabel(m) {
    m = String(m || '').toLowerCase();
    if (/link|invite/.test(m)) return 'Lewat link';
    if (/add|tambah/.test(m)) return 'Ditambahkan anggota';
    if (/komunitas|community|linked/.test(m)) return 'Dari komunitas';
    return '';
  }

  /* ---------- nomor HP ---------- */
  function fmtHp(d) {
    d = String(d || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.indexOf('62') === 0) {
      var r = d.slice(2).replace(/^(\d{3})(\d{3,4})(\d*)$/, function (_, a, b, c) { return a + '-' + b + (c ? '-' + c : ''); });
      return '+62 ' + r;
    }
    return '+' + d;
  }
  function nomorHp(p) {
    if (p.phone) return String(p.phone).replace(/\D/g, '');
    var jid = String(p.jid || '');
    if (S.plat !== 'whatsapp' || /@lid$/.test(jid) || p.lid) return '';
    var d = nomorDariJid(jid).replace(/\D/g, '');
    return (d.length >= 8 && d.length <= 15) ? d : '';
  }

  function jam(t) { return new Date(t).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }

  function gagal(msg, status) { var e = new Error(msg); e.status = status; return e; }
  var STALE_RE = /item-not-found|not-authorized|forbidden|not.?in.?group|bukan anggota|tidak (ditemukan|tergabung|ada)|sudah keluar|removed/i;
  function isGateway(e) { return e && (e.status === 502 || e.status === 503 || e.status === 504); }
  function isStale(e) { return e && (e.status === 403 || e.status === 404 || e.status === 410 || STALE_RE.test(e.message || '')); }

  async function api(url, opsi) {
    var r = await fetch(url, Object.assign({ credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' } }, opsi || {}));
    var j = null;
    try { j = await r.json(); } catch (x) { /* bukan JSON */ }
    if (r.status === 401) { location.href = '/'; throw gagal('Sesi habis', 401); }
    if (!r.ok || (j && j.ok === false)) throw gagal((j && (j.error || j.message)) || ('HTTP ' + r.status), r.status);
    return j || {};
  }

  /* ---------- indikator live & banner ---------- */
  function setLive() {
    var s = 'wait', t = 'Menyambung';
    if (S.bot.dimuat && !S.bot.online) { s = 'off'; t = 'Bot offline'; }
    else if (S.bot.online && S.gagalBerturut === 0 && S.sync) { s = 'on'; t = S.wsOk ? 'Live' : 'Auto-sync'; }
    else if (S.gagalBerturut > 0) { s = 'off'; t = 'Terputus'; }
    document.body.setAttribute('data-live', s);
    var sub = $('st-sync-sub');
    if (sub) {
      sub.textContent = s === 'on' ? (S.wsOk ? 'live, update otomatis' : 'auto-sync tiap 45 detik')
        : (s === 'off' ? (S.bot.dimuat && !S.bot.online ? 'bot offline' : 'terputus, mencoba lagi') : 'menyambung…');
    }
  }

  function banner(tipe, teks, tombol) {
    var el = $('banner');
    if (!tipe) { el.className = 'rg-banner'; return; }
    el.className = 'rg-banner show ' + tipe;
    $('banner-ico').textContent = tipe === 'info' ? 'i' : '!';
    $('banner-txt').textContent = teks;
    $('banner-btn').style.display = tombol === false ? 'none' : '';
  }

  function relatif(t) {
    if (!t) return '—';
    var d = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (d < 5) return 'baru saja';
    if (d < 60) return d + ' dtk lalu';
    return Math.floor(d / 60) + ' mnt lalu';
  }
  function gambarStat() {
    $('st-ruang').textContent = S.daftar.length;
    $('st-nomor').textContent = tampilBot(S.bot.nomor);
    $('st-nomor-sub').textContent = !S.bot.dimuat ? 'menunggu data bot' : (S.bot.online ? 'tersambung ke ' + P().nama : 'bot sedang offline');
    $('st-sync').textContent = relatif(S.sync);
    $('jml-grup').textContent = S.daftar.length;
  }

  /* ---------- bot: nomor & status ---------- */
  function setLinkBot(b) {
    var id = ENC(botId);
    $('back-link').href = '/bot/' + id;
    $('btn-config').href = '/config/' + id;
    $('btn-stats').href = '/bot/' + id;
  }

  async function muatBot() {
    var b;
    try {
      var j = await api(BOT_URL);
      b = j.bot || j.data || j;
    } catch (e) {
      if (!S.bot.dimuat) { $('hdr-status').textContent = 'Bot ' + botId; setLinkBot(); }
      return;
    }
    var plat = deteksiPlatform(b);
    var platBerganti = !!(S.bot.dimuat && plat !== S.plat);
    S.plat = plat;
    var nomor = identBot(b, plat);
    var st = b.is_running ? 'connected' : String(b.status || b.state || '').toLowerCase();
    var online = st === 'connected' || st === 'online' || st === 'open';
    var tunggu = st === 'connecting' || st === 'qr_pending';
    var nama = b.bot_name || b.nama || ('Bot ' + botId);

    var nomorBerganti = platBerganti || !!(S.bot.dimuat && S.bot.nomor && nomor && nomor !== S.bot.nomor);
    var barusambung = !!(S.bot.dimuat && !S.bot.online && online);

    S.bot = { nomor: platBerganti ? nomor : (nomor || S.bot.nomor), nama: nama, status: st, online: online, dimuat: true };
    terapkanPlatform();

    $('hdr-status').textContent = online ? 'Online' : (tunggu ? 'Menyambung' : 'Offline');
    $('hdr-sub').textContent = nama;
    $('hdr-dot').className = 'rg-dot ' + (online ? 'on' : (tunggu ? 'wait' : ''));
    document.title = 'Ruang ' + nama + ' — BotGenk';
    setLinkBot();

    if (nomorBerganti) {
      resetRuang('Akun bot berganti ke ' + tampilBot(nomor) + '. Daftar ruang diambil ulang dari ' + P().nama + '…');
      muatDaftar({ awal: true });
    } else if (barusambung) {
      muatDaftar({ senyap: true });
    } else if (!online && S.bot.dimuat) {
      banner('warn', 'Bot sedang offline. Daftar ruang di bawah bisa sudah tidak akurat, akan diperbarui begitu bot tersambung.', false);
    } else if ($('banner').className.indexOf('warn') > -1 && S.gagalBerturut === 0) {
      banner(null);
    }
    setLive();
    gambarStat();
  }

  function resetRuang(pesan) {
    S.epoch++;
    S.daftar = [];
    S.aktif = null;
    S.meta = null;
    S.requests = [];
    S.antrian = {};
    S.gagalBerturut = 0;
    clearTimeout(S.retryTimer);
    modeDetail(false);
    placeholderDetail();
    gambarDaftar(true);
    if (pesan) toast(pesan);
  }

  /* ---------- daftar ruang ---------- */
  function norm(g) {
    return {
      jid: g.jid || g.id,
      username: g.username || null,
      avatar: g.avatar || g.foto || g.icon || null,
      nama: g.nama || g.subject || g.name || '(tanpa nama)',
      jumlah: g.jumlah != null ? g.jumlah : (g.size != null ? g.size : null)
    };
  }

  function skeleton(n) {
    var h = '';
    for (var i = 0; i < n; i++) h += '<div class="rg-skel"><i></i><span></span></div>';
    return h;
  }

  function gambarDaftar(loading) {
    var el = $('daftar');
    var q = $('cari').value.trim().toLowerCase();
    var scroll = el.scrollTop;
    el.className = 'rg-list' + (S.gagalBerturut > 0 && S.daftar.length ? ' lama' : '');
    if (loading) { el.innerHTML = skeleton(5); gambarStat(); return; }
    if (!S.daftar.length) {
      el.innerHTML = '<div class="rg-empty"><div class="rg-empty-ico">' + svg('users', 26) + '</div><h3>Belum ada ruang</h3>' +
        'Bot ini belum bergabung ke ' + P().ruang + ' mana pun. Masukkan bot ke sebuah ' + P().ruang + ', daftar akan muncul otomatis.</div>';
      gambarStat();
      return;
    }
    var isi = S.daftar.filter(function (g) { return !q || g.nama.toLowerCase().indexOf(q) > -1 || String(g.jid).indexOf(q) > -1; });
    if (!isi.length) { el.innerHTML = '<div class="rg-empty">Tidak ada ruang yang cocok.</div>'; gambarStat(); return; }
    el.innerHTML = isi.map(function (g) {
      return '<button type="button" class="rg-item' + (g.jid === S.aktif ? ' on' : '') + '" data-grup="' + esc(g.jid) + '">' +
        avatarHTML(g, '') +
        '<span class="rg-meta"><b>' + esc(g.nama) + '</b><small>' +
        (g.jumlah != null ? esc(g.jumlah) + ' anggota' : 'Ruang') + (idRuang(g) ? ' · ' + esc(idRuang(g)) : '') + '</small></span></button>';
    }).join('');
    el.scrollTop = scroll;
    gambarStat();
  }

  function ringkasPerubahan(lama, baru) {
    var ids = function (a) { return a.map(function (g) { return g.jid; }); };
    var lamaIds = ids(lama), baruIds = ids(baru);
    var masuk = baru.filter(function (g) { return lamaIds.indexOf(g.jid) < 0; });
    var keluar = lama.filter(function (g) { return baruIds.indexOf(g.jid) < 0; });
    return { masuk: masuk, keluar: keluar };
  }

  function muatDaftar(opt) {
    // Kalau sinkron lagi jalan, ikut menunggu hasilnya (jangan dianggap gagal).
    if (S.listBusy) { S.listAgain = true; return S.listPromise; }
    S.listPromise = jalankanDaftar(opt || {});
    return S.listPromise;
  }

  async function jalankanDaftar(opt) {
    var sela = Date.now() - S.listAt;
    if (opt.senyap && !opt.paksa && sela < MIN_GAP_LIST) return true;

    S.listBusy = true;
    var ep = S.epoch;
    var adaData = S.daftar.length > 0;
    if (!opt.senyap && (!adaData || opt.awal)) gambarDaftar(true);
    $('btn-refresh').disabled = true;

    var ok = false;
    try {
      var j = await api(API + '?refresh=1&_t=' + Date.now());
      if (ep !== S.epoch) return false;
      var baru = (j.groups || []).map(norm).filter(function (g) { return g.jid; });
      var lama = S.daftar;
      var diff = ringkasPerubahan(lama, baru);
      S.daftar = baru;
      S.listAt = Date.now();
      S.sync = S.listAt;
      S.gagalBerturut = 0;
      clearTimeout(S.retryTimer);
      if (S.bot.online || !S.bot.dimuat) banner(null);
      else banner('warn', 'Bot sedang offline. Daftar ruang di bawah bisa sudah tidak akurat, akan diperbarui begitu bot tersambung.', false);
      gambarDaftar();
      ok = true;

      if (!S.pertama && !opt.awal && lama.length) {
        if (diff.masuk.length || diff.keluar.length) {
          var t = [];
          if (diff.masuk.length) t.push(diff.masuk.length + ' ruang baru');
          if (diff.keluar.length) t.push(diff.keluar.length + ' ruang sudah tidak diikuti bot');
          toast('Daftar diperbarui: ' + t.join(', '));
        }
      }
      S.pertama = false;

      if (S.aktif && !baru.some(function (g) { return g.jid === S.aktif; })) {
        tutupDetail('Bot sudah tidak berada di ruang ini (akun bot berganti atau bot keluar). Daftar sudah diperbarui.');
      }
    } catch (e) {
      if (ep !== S.epoch) return false;
      S.gagalBerturut++;
      gambarDaftar();
      var gw = isGateway(e);
      banner('err', gw
        ? 'Bot belum siap menjawab (HTTP ' + e.status + '), biasanya karena akun bot baru saja diganti atau sedang tersambung ulang. Mencoba lagi otomatis…'
        : 'Gagal memuat ruang: ' + e.message + '. Mencoba lagi otomatis…');
      jadwalUlang();
    } finally {
      S.listBusy = false;
      $('btn-refresh').disabled = false;
      setLive();
      if (S.listAgain) { S.listAgain = false; setTimeout(function () { muatDaftar({ senyap: true }); }, 400); }
    }
    return ok;
  }

  function jadwalUlang() {
    clearTimeout(S.retryTimer);
    var tunda = Math.min(30000, 3000 * Math.pow(2, Math.max(0, S.gagalBerturut - 1)));
    S.retryTimer = setTimeout(function () { muatDaftar({ senyap: true, paksa: true }); }, tunda);
  }

  /* ---------- detail ---------- */
  function modeDetail(on) { $('grid').classList.toggle('mode-detail', !!on); }

  function placeholderDetail(pesan) {
    $('detail').innerHTML = '<div class="rg-empty"><div class="rg-empty-ico">' + svg('users', 26) + '</div>' +
      '<h3>' + (pesan ? 'Ruang tidak tersedia' : 'Pilih ruang') + '</h3>' +
      esc(pesan || 'Pilih salah satu ruang di sebelah kiri untuk mengatur nama, anggota, dan otomasi.') +
      (pesan ? '<button type="button" class="rg-btn rg-btn-sm rg-mback-inline" data-do="kembali">Kembali ke daftar</button>' : '') +
      '</div>';
  }

  function tutupDetail(pesan) {
    S.aktif = null;
    S.meta = null;
    S.reqDetail++;
    gambarDaftar();
    placeholderDetail(pesan);
    if (pesan) toast('Ruang tidak lagi tersedia untuk bot ini', true);
  }

  function ambilDraft() {
    var d = {};
    document.querySelectorAll('#detail .rg-in').forEach(function (el) {
      if (el.id && el.id.indexOf('in-cari-') !== 0 && el.value !== el.defaultValue) d[el.id] = el.value;
    });
    return d;
  }
  function pulihkanDraft(d) {
    Object.keys(d).forEach(function (id) { var el = $(id); if (el) el.value = d[id]; });
  }
  function sedangMengetik() {
    var a = document.activeElement;
    return !!(a && $('detail').contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.type !== 'checkbox');
  }

  async function bukaGrup(jid, opt) {
    opt = opt || {};
    var ep = S.epoch, rq = ++S.reqDetail;
    if (!opt.senyap) {
      if (S.aktif !== jid) { S.tab = 'umum'; S.cariReq = ''; S.reqLimit = 50; }
      S.aktif = jid;
      gambarDaftar();
      modeDetail(true);
      $('detail').innerHTML = '<div class="rg-empty"><div class="rg-spin"></div>Mengambil data ruang dari ' + P().nama + '…</div>';
    }
    try {
      var j = await api(API + '/' + ENC(jid) + '?_t=' + Date.now());
      if (ep !== S.epoch || rq !== S.reqDetail || S.aktif !== jid) return;
      var draft = opt.senyap ? ambilDraft() : {};
      var cari = $('in-cari-anggota') ? $('in-cari-anggota').value : '';
      S.meta = j.group || {};
      var itm = S.daftar.filter(function (g) { return g.jid === jid; })[0];
      if (itm) {
        if (!S.meta.avatar && itm.avatar) S.meta.avatar = itm.avatar;
        var tot = Array.isArray(S.meta.peserta) ? S.meta.peserta.length : 0;
        if (tot && itm.jumlah !== tot) { itm.jumlah = tot; gambarDaftar(); }
      }
      S.setting = j.setting || {};
      S.proteksi = j.proteksi || null;
      S.requests = j.requests || [];
      S.mute = j.mute === true;
      S.sewa = j.sewa || null;
      S.bisaSewa = j.bisaSewa === true;
      S.sync = Date.now();
      gambarDetail();
      pulihkanDraft(draft);
      if (cari && $('in-cari-anggota')) { $('in-cari-anggota').value = cari; isiAnggota(); }
      gambarStat();
    } catch (e) {
      if (ep !== S.epoch || rq !== S.reqDetail || S.aktif !== jid) return;
      if (isStale(e) || isGateway(e)) {
        // 502/404/403 hampir selalu = bot tidak (lagi) ada di grup ini. Cek ke daftar live dulu.
        var ok = await muatDaftar({ senyap: true, paksa: true });
        if (S.aktif !== jid) return; // sudah ditutup oleh muatDaftar karena ruang hilang
        if (opt.senyap) return;
        errorDetail(ok ? e.message : 'Bot belum tersambung ke ' + P().nama + ' (' + e.message + ').', e);
      } else if (!opt.senyap) {
        errorDetail(e.message, e);
      }
    }
  }

  function errorDetail(msg, err) {
    var asli = String(msg == null ? '' : msg);
    try {
      fetch('/api/_dbg', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ m: asli, s: err && err.stack ? String(err.stack).slice(0, 1500) : '', u: location.href }) });
    } catch (e) {}
    var ramah = asli;
    if (/is not a function|Cannot read propert|undefined \(reading/i.test(asli)) {
      ramah = 'Sistem tidak bisa membaca data ruang ini. Biasanya karena bot bukan admin di ruang tersebut — jadikan bot admin lalu coba lagi.';
    }
    $('detail').innerHTML = '<div class="rg-empty"><div class="rg-empty-ico">' + svg('alert', 26) + '</div><h3>Gagal membuka ruang</h3>' + esc(ramah) +
      (ramah !== asli ? '<div class="rg-err-raw">Detail teknis: ' + esc(asli) + '</div>' : '') +
      '<div class="rg-dact"><button type="button" class="rg-btn rg-btn-sm" data-do="coba-detail">Coba lagi</button>' +
      '<button type="button" class="rg-btn rg-btn-sm rg-btn-ghost" data-do="kembali">Kembali</button></div></div>';
  }

  function sw(kunci, judul, ket, on, extra) {
    return '<div class="rg-row"><div class="rg-lbl"><b>' + esc(judul) + '</b><small>' + esc(ket) + '</small></div>' +
      '<label class="rg-sw"><input type="checkbox" ' + (extra || ('data-set="' + kunci + '"')) + (on ? ' checked' : '') + ' /><span></span></label></div>';
  }

  // Fitur proteksi grup yang disimpan di plugins/sessions/proteksi-settings.json
  // (bukan kolom database) — dipakai daftar saklar di tab Otomasi.
  var PROT = [
    ['antibot', 'Antibot', 'Hapus pesan dari akun yang terdeteksi bot.'],
    ['antilink', 'Antilink', 'Hapus link grup/saluran WhatsApp dari member biasa.'],
    ['antilinkv2', 'Antilink v2', 'Hapus semua jenis link dari member biasa.'],
    ['antitoxic', 'Antitoxic', 'Hapus pesan berisi kata kasar.'],
    ['antidelete', 'Antidelete', 'Kirim ulang pesan yang dihapus pengirim.'],
    ['antispam', 'Antispam', 'Kick member yang mengirim terlalu banyak pesan cepat.'],
    ['antitagsw', 'Antitagsw', 'Hapus pesan hasil forward dari status WhatsApp.'],
    ['antisticker', 'Antisticker', 'Hapus stiker dari member biasa.'],
    ['autosticker', 'Autosticker', 'Gambar/video otomatis diubah jadi stiker.'],
    ['viewonce', 'Viewonce', 'Kirim ulang media sekali lihat supaya bisa dibuka lagi.']
  ];

  function gambarDetail() {
    var m = S.meta || {};
    var peserta = Array.isArray(m.peserta) ? m.peserta : [];
    var admin = peserta.filter(function (p) { return p.peran !== 'member'; });
    var biasa = peserta.filter(function (p) { return p.peran === 'member'; });
    var st = S.setting || {};
    var baca = m.batasKirim ? 'Hanya admin bisa kirim' : 'Semua anggota bisa kirim';

    var f = P().f;
    if (S.tab === 'permintaan' && !f.permintaan) S.tab = 'umum';
    if (S.tab === 'sewa' && !f.sewa) S.tab = 'umum';
    var saya = S.bot.nomor ? peserta.filter(isBot)[0] : null;
    var botAdmin = saya ? saya.peran !== 'member' : (typeof m.botAdmin === 'boolean' ? m.botAdmin : null);

    var tagBot = botAdmin === true ? '<span class="rg-tag ok">Bot: admin</span>'
      : (botAdmin === false ? '<span class="rg-tag bad">Bot: bukan admin</span>' : '');

    var h = '';
    h += '<button type="button" class="rg-btn rg-btn-sm rg-btn-ghost rg-mback" data-do="kembali">← Daftar ruang</button>';
    h += '<div class="rg-dhead">' +
      avatarHTML({ jid: m.jid || S.aktif, nama: m.nama, avatar: m.avatar }, 'big') +
      '<div class="rg-dinfo"><h2>' + esc(m.nama || '(tanpa nama)') + '</h2>' +
      '<div class="rg-dsub">' + (m.username ? '@' + esc(m.username) + ' · ' : '') + (peserta.length || m.jumlah || 0) + ' anggota · ' + esc(baca) + '</div>' +
      '<div class="rg-tags">' + tagBot +
      '<span class="rg-tag">' + admin.length + ' admin</span><span class="rg-tag">' + biasa.length + ' member</span>' +
      (m.dibuat ? '<span class="rg-tag">dibuat ' + new Date(m.dibuat * 1000).toLocaleDateString('id-ID') + '</span>' : '') +
      '</div></div>' +
      '<div class="rg-dact"><button type="button" class="rg-btn rg-btn-sm rg-btn-ghost" data-do="undang">Salin link undangan</button></div>' +
      '</div>';

    if (botAdmin === false) {
      h += '<div class="rg-warnbox">Bot bukan admin di ' + P().ruang + ' ini. Mengganti nama, menutup ruang, atau mengeluarkan anggota akan ditolak ' + P().nama + '.' + (f.permintaan ? ' Daftar permintaan gabung juga tidak bisa dibaca sistem.' : '') + '</div>';
    }

    h += '<div class="rg-tabs" role="tablist">' +
      tabBtn('umum', 'Umum') + tabBtn('otomasi', 'Otomasi') +
      tabBtn('anggota', 'Anggota', peserta.length) + (f.permintaan ? tabBtn('permintaan', 'Permintaan', S.requests.length || 0) : '') +
      (f.sewa ? tabBtn('sewa', 'Sewa', badgeSewa()) : '') +
      '</div>';

    // --- Umum
    h += '<div class="rg-pane" data-pane="umum">' +
      '<div class="rg-sect"><h3>Nama & deskripsi</h3>' +
        '<label class="rg-lbl2" for="in-subjek">Nama ' + P().ruang + '</label>' +
        '<div class="rg-inline"><input class="rg-in" id="in-subjek" maxlength="100" value="' + esc(m.nama) + '" />' +
        '<button type="button" class="rg-btn rg-btn-sm" data-do="subjek">Simpan</button></div>' +
        '<label class="rg-lbl2" for="in-desk">Deskripsi</label>' +
        '<textarea class="rg-in" id="in-desk" rows="3" maxlength="1000">' + esc(m.deskripsi) + '</textarea>' +
        '<div class="rg-foot"><button type="button" class="rg-btn rg-btn-sm" data-do="deskripsi">Simpan deskripsi</button></div>' +
      '</div>' +
      (f.tutup ? '<div class="rg-sect"><h3>Buka / tutup ruang</h3>' +
        sw('', 'Hanya admin yang bisa kirim pesan', 'Aktifkan saat ruang sedang "ditutup". ' + P().nama + ' langsung mengikuti.', !!m.batasKirim, 'data-ubah="tutup"') +
      '</div>' : '') +
      '<div class="rg-sect danger"><h3>Zona bahaya</h3>' +
        '<div class="rg-row"><div class="rg-lbl"><b>' + esc(P().keluar) + '</b><small>Setting ruang ini ikut dihapus dari panel. Bot baru bisa masuk lagi lewat link undangan.</small></div>' +
        '<button type="button" class="rg-btn rg-btn-sm rg-btn-danger" data-do="keluar">' + esc(P().keluar) + '</button></div>' +
      '</div>' +
    '</div>';

    // --- Otomasi
    h += '<div class="rg-pane" data-pane="otomasi">' +
      '<div class="rg-sect"><h3>Notifikasi otomatis</h3>' +
        sw('welcome_on', 'Pesan selamat datang', 'Dikirim ke anggota baru setelah join.', Number(st.welcome_on)) +
        '<textarea class="rg-in" id="in-welcome" rows="2" placeholder="Contoh: Selamat datang @nama di @grup">' + esc(st.welcome_msg || '') + '</textarea>' +
        '<div class="rg-sw-gap"></div>' +
        sw('bye_on', 'Pesan perpisahan', 'Dikirim saat anggota keluar atau dikeluarkan.', Number(st.bye_on)) +
        '<textarea class="rg-in" id="in-bye" rows="2" placeholder="Contoh: Sampai jumpa @nama">' + esc(st.bye_msg || '') + '</textarea>' +
        '<div class="rg-hint">Variabel: @nama (nama pengirim), @grup (nama grup), @nomor.</div>' +
      '</div>' +
      '<div class="rg-sect"><h3>Proteksi & pembatasan</h3>' +
        sw('detect', 'Deteksi kata kasar', 'Tegur otomatis saat kata terlarang muncul. Butuh daftar kata di plugin proteksi.', Number(st.detect)) +
        (f.autoacc ? sw('autoacc', 'Auto-approve join', 'Permintaan gabung disetujui otomatis (kalau grup mode persetujuan).', Number(st.autoacc)) : '') +
        (f.dokumen ? sw('document', 'Hanya dokumen', 'Batasi anggota mengirim dokumen saja.', Number(st.document)) : '') +
        '<div class="rg-row"><div class="rg-lbl"><b>Limit pesan harian</b><small>Kosongkan = tanpa batas. Isi angka 1–10000.</small></div>' +
        '<input class="rg-in rg-num" id="in-limit" inputmode="numeric" value="' + esc(st.limit_daily || '') + '" placeholder="∞" aria-label="Limit pesan harian" /></div>' +
      '</div>' +
      (f.proteksi ? '<div class="rg-sect"><h3>Antilink & proteksi grup</h3>' +
        PROT.map(function (p) {
          return sw('', p[1], p[2], !!(S.proteksi && S.proteksi[p[0]]), 'data-prot="' + p[0] + '"');
        }).join('') +
        '<div class="rg-hint">Saklar langsung tersimpan (tanpa tombol simpan) dan berlaku untuk pesan berikutnya. Setara perintah .on / .off di WhatsApp.</div>' +
      '</div>' : '') +
      (f.mute ? '<div class="rg-sect"><h3>Bot di ruang ini</h3>' +
        sw('', 'Bisukan bot', 'Bot diam di ruang ini dan tidak membalas perintah. Anggota tetap bisa chat seperti biasa.', S.mute, 'data-ubah="mute"') +
        '<div class="rg-hint">Setara perintah .mute / .unmute di WhatsApp.</div>' +
      '</div>' : '') +
      '<div class="rg-sect"><h3>Jam operasional</h3>' +
        '<div class="rg-two">' +
          '<div><label class="rg-lbl2" for="in-open">Jam buka</label><input class="rg-in" id="in-open" type="time" value="' + esc(st.open_time || '') + '" /></div>' +
          '<div><label class="rg-lbl2" for="in-close">Jam tutup</label><input class="rg-in" id="in-close" type="time" value="' + esc(st.close_time || '') + '" /></div>' +
        '</div>' +
        '<label class="rg-lbl2" for="in-openmsg">Pesan saat buka</label>' +
        '<input class="rg-in" id="in-openmsg" value="' + esc(st.open_msg || '') + '" placeholder="Ruang dibuka, silakan mulai chat." />' +
        '<label class="rg-lbl2" for="in-closemsg">Pesan saat tutup</label>' +
        '<input class="rg-in" id="in-closemsg" value="' + esc(st.close_msg || '') + '" placeholder="Ruang ditutup sampai besok." />' +
      '</div>' +
      '<div class="rg-foot"><button type="button" class="rg-btn" data-do="simpan-teks">Simpan teks & jadwal</button></div>' +
    '</div>';

    // --- Anggota
    h += '<div class="rg-pane" data-pane="anggota">' +
      (f.tambah ? '<div class="rg-sect"><h3>Tambah anggota</h3><div class="rg-inline">' +
        '<input class="rg-in" id="in-tambah" placeholder="' + esc(P().tambahHint) + '" inputmode="tel" />' +
        '<button type="button" class="rg-btn rg-btn-sm" data-do="tambah">Tambah</button></div></div>'
        : '<div class="rg-note">' + esc(P().noteTambah || '') + '</div>') +
      '<div class="rg-sect"><h3>Anggota (' + peserta.length + ')</h3>' +
        '<div class="rg-mtools"><input class="rg-in" id="in-cari-anggota" type="search" placeholder="Cari nama atau nomor…" autocomplete="off" /></div>' +
        '<div class="rg-members" id="daftar-anggota"></div>' +
      '</div>' +
    '</div>';

    // --- Permintaan
    if (f.permintaan) h += '<div class="rg-pane" data-pane="permintaan"><div class="rg-sect"><h3 id="req-judul">Permintaan gabung (' + S.requests.length + ')</h3>' +
      '<div class="rg-reqtools">' +
        '<label class="rg-search rg-search-sm">' + svg('search', 15) + '<input id="in-cari-req" class="rg-search-in" type="text" inputmode="search" placeholder="Cari nomor atau nama…" autocomplete="off" spellcheck="false" value="' + esc(S.cariReq) + '" /></label>' +
        '<div class="rg-bulk"><button type="button" class="rg-btn rg-btn-sm" id="btn-req-setuju" data-do="setujui-semua">Setujui semua</button>' +
        '<button type="button" class="rg-btn rg-btn-sm rg-btn-danger" id="btn-req-tolak" data-do="tolak-semua">Tolak semua</button></div>' +
      '</div><div class="rg-members rg-reqlist" id="daftar-req"></div></div></div>';

    // --- Sewa
    if (f.sewa) {
      // Jangan pakai nama `sw`: itu nama helper saklar di atas. `var sw` di sini
      // ter-hoist dan menutupi helper-nya -> "sw is not a function".
      var sewaAktif = S.sewa || null;
      var exp = sewaAktif && sewaAktif.expired_at ? Number(sewaAktif.expired_at) : 0;
      var sisa = exp ? Math.ceil((exp - Date.now()) / 86400000) : 0;
      var aktif = exp > Date.now();
      var tag = !exp
        ? (sewaAktif && sewaAktif.pending_ms ? '<span class="rg-tag">Menunggu bot masuk</span>' : '<span class="rg-tag">Tanpa masa sewa</span>')
        : (aktif ? '<span class="rg-tag ok">Aktif</span>' : '<span class="rg-tag bad">Sudah habis</span>');
      var ket;
      if (!exp) {
        ket = sewaAktif && sewaAktif.pending_ms
          ? 'Sewa ' + Math.round(sewaAktif.pending_ms / 86400000) + ' hari menunggu bot bergabung ke ruang ini.'
          : 'Ruang ini tidak punya batas masa sewa, jadi bot tidak akan keluar sendiri.';
      } else if (aktif) {
        ket = 'Sisa ' + sisa + ' hari. Bot keluar otomatis saat masa sewa habis.';
      } else {
        ket = 'Masa sewa sudah lewat. Perpanjang untuk mengaktifkan lagi.';
      }
      h += '<div class="rg-pane" data-pane="sewa">' +
        '<div class="rg-sect"><h3>Status sewa</h3>' +
          '<div class="rg-row"><div class="rg-lbl"><b>' + (exp ? 'Berakhir ' + esc(tglSewa(exp)) : 'Belum ada masa sewa') + '</b><small>' + esc(ket) + '</small></div>' + tag + '</div>' +
        '</div>' +
        (S.bisaSewa
          ? '<div class="rg-sect"><h3>Perpanjang sewa</h3>' +
            '<div class="rg-inline">' + [7, 15, 30, 60].map(function (n) {
              return '<button type="button" class="rg-btn rg-btn-sm rg-btn-ghost" data-do="sewa-hari" data-hari="' + n + '">' + n + ' hari</button>';
            }).join('') + '</div>' +
            '<label class="rg-lbl2" for="in-sewa-hari">Durasi (hari)</label>' +
            '<div class="rg-inline"><input class="rg-in" id="in-sewa-hari" inputmode="numeric" value="30" />' +
            '<button type="button" class="rg-btn rg-btn-sm" data-do="sewa-tambah">Tambah masa sewa</button></div>' +
            '<div class="rg-hint">Durasi ditambahkan ke sisa sewa. Kalau sudah habis atau belum pernah disewa, dihitung dari sekarang.</div>' +
          '</div>'
          : '<div class="rg-note">Masa sewa diatur admin. Hubungi admin kalau perlu diperpanjang.</div>') +
      '</div>';
    }

    $('detail').innerHTML = h;
    isiAnggota();
    isiPermintaan();
    pilihTab(S.tab);
  }

  function tglSewa(ms) {
    try { return new Date(ms).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }); }
    catch (x) { return '-'; }
  }
  function badgeSewa() {
    var sw = S.sewa;
    if (!sw || !sw.expired_at) return 0;
    var sisa = Math.ceil((Number(sw.expired_at) - Date.now()) / 86400000);
    return sisa <= 7 ? Math.max(sisa, 0) || 1 : 0;
  }
  function tabBtn(id, label, n) {
    return '<button type="button" class="rg-tab" role="tab" data-tab="' + id + '">' + label +
      (n ? '<em>' + n + '</em>' : '') + '</button>';
  }
  function pilihTab(id) {
    S.tab = id;
    document.querySelectorAll('#detail .rg-tab').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === id); });
    document.querySelectorAll('#detail .rg-pane').forEach(function (p) { p.classList.toggle('on', p.dataset.pane === id); });
  }

  function isiAnggota() {
    var box = $('daftar-anggota');
    if (!box) return;
    var q = ($('in-cari-anggota') ? $('in-cari-anggota').value : '').trim().toLowerCase();
    var peserta = (S.meta && Array.isArray(S.meta.peserta)) ? S.meta.peserta : [];
    var qd = q.replace(/^\+/, '').replace(/[\s-]/g, '');
    var cocok = function (p) {
      if (!q) return true;
      var kunci = (String(p.nama || '') + ' ' + nomorHp(p) + ' ' + String(p.username || '')).toLowerCase();
      return kunci.indexOf(qd) > -1 || kunci.indexOf(q) > -1;
    };
    var admin = peserta.filter(function (p) { return p.peran !== 'member' && cocok(p); });
    var biasa = peserta.filter(function (p) { return p.peran === 'member' && cocok(p); });
    var satu = function (p) {
      var jid = esc(p.jid);
      var hp = nomorHp(p);
      // Engine mengisi `nama` dengan nomor kalau anggota belum punya nama —
      // kalau dipakai apa adanya, nomor tampil dua kali (atas + bawah).
      var namaAsli = String(p.nama || '').trim();
      if (/^\+?[\d\s()\-]{6,}$/.test(namaAsli)) namaAsli = '';
      var userWa = p.username ? '@' + String(p.username).replace(/^@/, '') : '';
      var judul = namaAsli || (hp ? fmtHp(hp) : (userWa || idAnggota(p) || 'Anggota'));
      var bawah = [];
      if (namaAsli && hp) bawah.push(fmtHp(hp));
      if (namaAsli && userWa) bawah.push(userWa);
      if (p.premium && p.premium_expired) {
        var pMs = new Date(p.premium_expired).getTime();
        if (pMs > Date.now()) bawah.push('premium s.d. ' + tglSewa(pMs));
      }
      var admin = p.peran !== 'member';
      var label = admin ? (p.peran === 'superadmin' ? P().owner : 'admin') : (p.premium ? 'premium' : 'user');
      var kelasPill = admin ? '' : (p.premium ? ' prem' : ' user');
      return '<div class="rg-member">' +
        avatarHTML({ jid: p.jid, nama: p.nama || judul, avatar: p.avatar }, 'sm', true) +
        '<div class="rg-mn"><div class="rg-mn-top"><b>' + esc(judul) + '</b>' +
        '<span class="rg-pill' + kelasPill + '">' + esc(label) + '</span>' +
        '</div>' + (bawah.length ? '<small>' + esc(bawah.join(' · ')) + '</small>' : '') + '</div>' +
        '<div class="rg-mact">' +
          (!P().f.premium || admin ? '' : '<button type="button" class="rg-mbtn prem" data-do="premium" data-target="' + esc(hp ? hp + '@s.whatsapp.net' : p.jid) + '" data-kunci="' + jid + '" data-jadi="' + (p.premium ? '0' : '1') + '">' + (p.premium ? 'Cabut premium' : 'Jadikan premium') + '</button>') +
          (!P().f.promote ? '' : p.peran === 'member' ? '<button type="button" class="rg-mbtn" data-do="promote" data-target="' + jid + '">Jadikan admin</button>'
            : (p.peran === 'admin' ? '<button type="button" class="rg-mbtn" data-do="demote" data-target="' + jid + '">Cabut admin</button>' : '')) +
          (p.peran !== 'superadmin' ? '<button type="button" class="rg-mbtn del" data-do="kick" data-target="' + jid + '">Keluarkan</button>' : '') +
        '</div></div>';
    };
    if (!admin.length && !biasa.length) { box.innerHTML = '<div class="rg-hint">Tidak ada anggota yang cocok.</div>'; return; }
    box.innerHTML = (admin.length ? '<div class="rg-mgroup">Admin (' + admin.length + ')</div>' + admin.map(satu).join('') : '') +
      (biasa.length ? '<div class="rg-mgroup">Anggota (' + biasa.length + ')</div>' + biasa.map(satu).join('') : '');
  }

  /* ---------- permintaan gabung ---------- */
  function reqTersaring() {
    var q = String(S.cariReq || '').trim().toLowerCase().replace(/^\+/, '');
    var qd = q.replace(/[\s-]/g, '');
    var arr = S.requests.slice().sort(function (a, b) { return (Number(b.waktu) || 0) - (Number(a.waktu) || 0); });
    if (!q) return arr;
    return arr.filter(function (p) {
      var kunci = (String(p.nama || '') + ' ' + nomorHp(p) + ' ' + String(p.username || '')).toLowerCase();
      return kunci.indexOf(qd) > -1 || kunci.indexOf(q) > -1;
    });
  }
  function reqRow(p) {
    var hp = nomorHp(p);
    var judul = p.nama || (hp ? fmtHp(hp) : (p.username ? idAnggota(p) : 'Nomor disembunyikan'));
    var meta = [];
    if (p.nama) meta.push(hp ? fmtHp(hp) : (p.username ? idAnggota(p) : 'Nomor disembunyikan'));
    var mt = metodeLabel(p.metode); if (mt) meta.push(mt);
    var wk = waktuRel(p.waktu); if (wk) meta.push(wk);
    return '<div class="rg-member rg-req-row">' +
      avatarHTML({ jid: p.jid, nama: p.nama || judul, avatar: p.avatar }, 'sm', true) +
      '<div class="rg-mn"><div class="rg-mn-top"><b>' + esc(judul) + '</b></div>' + (meta.length ? '<small>' + esc(meta.join(' · ')) + '</small>' : '') + '</div>' +
      '<div class="rg-mact"><button type="button" class="rg-mbtn ok" data-do="setujui" data-target="' + esc(p.jid) + '">Setujui</button>' +
      '<button type="button" class="rg-mbtn del" data-do="tolak" data-target="' + esc(p.jid) + '">Tolak</button></div></div>';
  }
  function perbaruiBadgeReq() {
    var tb = document.querySelector('#detail .rg-tab[data-tab="permintaan"]');
    if (!tb) return;
    var em = tb.querySelector('em');
    if (S.requests.length) {
      if (!em) { em = document.createElement('em'); tb.appendChild(em); }
      em.textContent = S.requests.length;
    } else if (em) em.remove();
  }
  function isiPermintaan() {
    var box = $('daftar-req');
    if (!box) return;
    var semua = reqTersaring();
    var tampil = semua.slice(0, S.reqLimit);
    if ($('req-judul')) $('req-judul').textContent = 'Permintaan gabung (' + S.requests.length + ')';
    var bs = $('btn-req-setuju'), bt = $('btn-req-tolak');
    var filter = S.cariReq.trim() ? ' hasil' : '';
    if (bs) { bs.textContent = 'Setujui semua' + filter + ' (' + semua.length + ')'; bs.disabled = !semua.length || S.bulkBusy; bs.hidden = !S.requests.length; }
    if (bt) { bt.textContent = 'Tolak semua' + filter + ' (' + semua.length + ')'; bt.disabled = !semua.length || S.bulkBusy; bt.hidden = !S.requests.length; }
    perbaruiBadgeReq();
    if (!S.requests.length) { box.innerHTML = '<div class="rg-hint">Tidak ada permintaan gabung yang menunggu.</div>'; return; }
    if (!semua.length) { box.innerHTML = '<div class="rg-hint">Tidak ada permintaan yang cocok.</div>'; return; }
    box.innerHTML = tampil.map(reqRow).join('') +
      (semua.length > tampil.length ? '<div class="rg-foot rg-foot-c"><button type="button" class="rg-btn rg-btn-sm rg-btn-ghost" data-do="req-lagi">Muat lebih banyak (sisa ' + (semua.length - tampil.length) + ')</button></div>' : '');
  }
  function hapusReq(jids) {
    S.requests = S.requests.filter(function (r) { return jids.indexOf(r.jid) < 0; });
    isiPermintaan();
  }
  async function aksiMassal(nama, btn) {
    if (S.bulkBusy || !S.aktif) return;
    var jid = S.aktif;
    var daftar = reqTersaring().map(function (p) { return p.jid; });
    if (!daftar.length) return;
    var kata = nama === 'setujui' ? 'Setujui' : 'Tolak';
    var ket = S.cariReq.trim() ? ' (hasil pencarian)' : '';
    if (!(await tanya(kata + ' ' + daftar.length + ' permintaan gabung' + ket + '? Aksi ini tidak bisa dibatalkan.', { ok: kata + ' semua', danger: nama === 'tolak' }))) return;
    S.bulkBusy = true;
    isiPermintaan();
    var ok = 0, UKURAN = 50;
    try {
      for (var i = 0; i < daftar.length; i += UKURAN) {
        if (S.aktif !== jid) break;
        var bagian = daftar.slice(i, i + UKURAN);
        await api(API + '/' + ENC(jid) + '/aksi', { method: 'POST', body: JSON.stringify({ aksi: nama, peserta: bagian }) });
        ok += bagian.length;
        hapusReq(bagian);
        if (daftar.length > UKURAN) toast(kata + ': ' + ok + ' / ' + daftar.length);
        if (i + UKURAN < daftar.length) await new Promise(function (r) { setTimeout(r, 700); });
      }
      toast(kata + ' selesai: ' + ok + ' permintaan');
    } catch (e) {
      toast('Berhenti di ' + ok + ' / ' + daftar.length + ': ' + e.message, true);
      if (isStale(e) || isGateway(e)) muatDaftar({ senyap: true, paksa: true });
    } finally {
      S.bulkBusy = false;
      isiPermintaan();
      setTimeout(function () { if (S.aktif === jid) bukaGrup(jid, { senyap: true }); }, 900);
    }
  }

  /* ---------- aksi ---------- */
  async function aksi(payload, opts) {
    opts = opts || {};
    var tombol = opts.btn;
    var jid = S.aktif;
    if (!jid) return null;
    if (tombol) tombol.disabled = true;
    try {
      var j = await api(API + '/' + ENC(jid) + '/aksi', { method: 'POST', body: JSON.stringify(payload) });
      if (payload.aksi === 'undang' && j.link) {
        try { await navigator.clipboard.writeText(j.link); toast('Link undangan disalin'); }
        catch (x) { toast(j.link); }
      } else {
        toast(opts.sukses || 'Berhasil');
      }
      if (payload.aksi !== 'undang' && payload.aksi !== 'keluar' && !opts.tanpaRefresh) {
        setTimeout(function () { if (S.aktif === jid) bukaGrup(jid, { senyap: true }); }, 700);
      }
      return j;
    } catch (e) {
      toast(e.message, true);
      if (isStale(e) || isGateway(e)) muatDaftar({ senyap: true, paksa: true });
      return null;
    } finally {
      if (tombol) tombol.disabled = false;
    }
  }

  async function ubahMute(el) {
    var jid = S.aktif;
    if (!jid) return;
    var nyala = !!el.checked;
    el.disabled = true;
    try {
      await api(API + '/' + ENC(jid) + '/mute', { method: 'POST', body: JSON.stringify({ nyala: nyala }) });
      S.mute = nyala;
      toast(nyala ? 'Bot dibisukan di ruang ini' : 'Bot aktif lagi di ruang ini');
      setTimeout(function () { if (S.aktif === jid) bukaGrup(jid, { senyap: true }); }, 600);
    } catch (e) {
      el.checked = !nyala;
      toast(e.message, true);
    } finally { el.disabled = false; }
  }

  async function ubahProteksi(el) {
    var jid = S.aktif;
    var fitur = el.dataset.prot;
    if (!jid || !fitur) return;
    var nyala = !!el.checked;
    el.disabled = true;
    try {
      var j = await api(API + '/' + ENC(jid) + '/proteksi', { method: 'POST', body: JSON.stringify({ fitur: fitur, nyala: nyala }) });
      S.proteksi = j.proteksi || S.proteksi;
      var nama = fitur;
      for (var i = 0; i < PROT.length; i++) if (PROT[i][0] === fitur) nama = PROT[i][1];
      toast(nama + (nyala ? ' diaktifkan' : ' dimatikan'));
    } catch (e) {
      el.checked = !nyala;
      toast(e.message, true);
    } finally { el.disabled = false; }
  }

  function antre(kunci, nilai) {
    S.antrian[kunci] = nilai;
    clearTimeout(S.simpanTimer);
    S.simpanTimer = setTimeout(flush, 350);
  }
  async function flush() {
    if (S.sedangSimpan || !S.aktif || !Object.keys(S.antrian).length) return;
    S.sedangSimpan = true;
    var isi = S.antrian;
    S.antrian = {};
    try {
      await api(API + '/' + ENC(S.aktif), { method: 'PATCH', body: JSON.stringify(isi) });
      Object.assign(S.setting, isi);
      toast('Setting disimpan');
    } catch (e) {
      toast('Gagal simpan: ' + e.message, true);
      Object.keys(isi).forEach(function (k) { S.antrian[k] = isi[k]; });
    } finally {
      S.sedangSimpan = false;
      if (Object.keys(S.antrian).length) setTimeout(flush, 800);
    }
  }

  async function lakukan(nama, el) {
    var v = function (id) { return $(id) ? $(id).value : ''; };
    var jidTarget = el && el.dataset.target;
    switch (nama) {
      case 'refresh': return muatDaftar({ paksa: true });
      case 'retry': S.gagalBerturut = 0; await muatBot(); return muatDaftar({ paksa: true });
      case 'kembali': modeDetail(false); S.aktif = null; S.reqDetail++; gambarDaftar(); placeholderDetail(); return;
      case 'coba-detail': return S.aktif && bukaGrup(S.aktif);
      case 'undang': return aksi({ aksi: 'undang' }, { btn: el });
      case 'subjek':
        if (!v('in-subjek').trim()) return toast('Nama ruang tidak boleh kosong', true);
        return aksi({ aksi: 'subjek', subjek: v('in-subjek').trim() }, { btn: el, sukses: 'Nama ruang diganti' });
      case 'deskripsi': return aksi({ aksi: 'deskripsi', deskripsi: v('in-desk') }, { btn: el, sukses: 'Deskripsi diganti' });
      case 'keluar': {
        var nama = S.meta && S.meta.nama || '';
        if (!(await tanya('Bot keluar dari ' + P().ruang + ' "' + nama + '"? Setting ruang ini akan dihapus dari panel.', { ok: 'Ya, keluar', danger: true }))) return;
        var jid = S.aktif;
        var r = await aksi({ aksi: 'keluar' }, { btn: el, sukses: 'Bot keluar dari ruang' });
        if (r) {
          S.daftar = S.daftar.filter(function (g) { return g.jid !== jid; });
          S.aktif = null; S.meta = null; S.reqDetail++;
          modeDetail(false); placeholderDetail(); gambarDaftar();
          setTimeout(function () { muatDaftar({ senyap: true, paksa: true }); }, 1200);
        }
        return;
      }
      case 'tambah': {
        var nomor = v('in-tambah').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
        if (!nomor.length) return toast('Isi nomor dulu', true);
        return aksi({ aksi: 'tambah', peserta: nomor }, { btn: el, sukses: 'Permintaan tambah dikirim' });
      }
      case 'promote': return aksi({ aksi: 'promote', peserta: [jidTarget] }, { btn: el, sukses: 'Dijadikan admin' });
      case 'demote': return aksi({ aksi: 'demote', peserta: [jidTarget] }, { btn: el, sukses: 'Admin dicabut' });
      case 'premium': {
        if (!S.aktif) return;
        var pTarget = el.dataset.target;
        var pKunci = el.dataset.kunci || pTarget;
        var pJadi = el.dataset.jadi !== '0';
        var pHari = 0;
        if (pJadi) {
          pHari = await tanyaDurasiPremium(idDariJid(pTarget));
          if (pHari === null) return;
        }
        el.disabled = true;
        try {
          var pBody = { jid: pTarget, premium: pJadi };
          if (pHari > 0) pBody.hari = pHari;
          var pHasil = await api(API + '/' + ENC(S.aktif) + '/premium', { method: 'POST', body: JSON.stringify(pBody) });
          var pExp = (pHasil && pHasil.premium_expired) || null;
          var daftarP = (S.meta && S.meta.peserta) || [];
          for (var pi = 0; pi < daftarP.length; pi++) {
            if (String(daftarP[pi].jid) === pKunci) { daftarP[pi].premium = pJadi; daftarP[pi].premium_expired = pJadi ? pExp : null; }
          }
          toast(!pJadi ? 'Premium anggota dicabut' : (pHari > 0 ? 'Premium ' + pHari + ' hari aktif' : 'Premium permanen aktif'));
          isiAnggota();
        } catch (e) { toast(e.message, true); }
        finally { el.disabled = false; }
        return;
      }
      case 'kick':
        if (!(await tanya('Keluarkan ' + idDariJid(jidTarget) + ' dari ruang?', { ok: 'Keluarkan', danger: true }))) return;
        return aksi({ aksi: 'kick', peserta: [jidTarget] }, { btn: el, sukses: 'Anggota dikeluarkan' });
      case 'setujui': case 'tolak': {
        var tj = el.dataset.target;
        if (!tj || S.bulkBusy) return;
        var hs = await aksi({ aksi: nama, peserta: [tj] }, { btn: el, tanpaRefresh: true, sukses: nama === 'setujui' ? 'Permintaan disetujui' : 'Permintaan ditolak' });
        if (hs) hapusReq([tj]);
        return;
      }
      case 'req-lagi': S.reqLimit += 50; return isiPermintaan();
      case 'setujui-semua': return aksiMassal('setujui', el);
      case 'tolak-semua': return aksiMassal('tolak', el);
      case 'sewa-hari': {
        var inp = $('in-sewa-hari');
        if (inp) inp.value = el.dataset.hari || '';
        return;
      }
      case 'sewa-tambah': {
        var n = Number(($('in-sewa-hari') || {}).value);
        if (!Number.isFinite(n) || n < 1 || n > 3650) return toast('Isi durasi 1–3650 hari', true);
        var pesan = (S.sewa && S.sewa.expired_at && S.sewa.expired_at > Date.now() ? 'Sewa sekarang aktif, durasi ditambahkan ke sisa. ' : '')
          + 'Tambah ' + n + ' hari masa sewa ruang ini?';
        if (!(await tanya(pesan, { ok: 'Tambah ' + n + ' hari' }))) return;
        el.disabled = true;
        try {
          var r = await api(API + '/' + ENC(S.aktif) + '/sewa', { method: 'POST', body: JSON.stringify({ hari: n }) });
          if (r && r.expired_at) S.sewa = { expired_at: r.expired_at, pending_ms: null, nama: S.sewa && S.sewa.nama };
          toast('Sewa ditambah ' + n + ' hari');
          gambarDetail();
        } catch (e) { toast(e.message, true); }
        finally { el.disabled = false; }
        return;
      }
      case 'simpan-teks': {
        var isi = {
          welcome_msg: v('in-welcome'), bye_msg: v('in-bye'),
          open_time: v('in-open'), close_time: v('in-close'),
          open_msg: v('in-openmsg'), close_msg: v('in-closemsg'),
          limit_daily: v('in-limit')
        };
        el.disabled = true;
        try {
          await api(API + '/' + ENC(S.aktif), { method: 'PATCH', body: JSON.stringify(isi) });
          Object.assign(S.setting, isi);
          toast('Teks & jadwal disimpan');
        } catch (e) { toast('Gagal simpan: ' + e.message, true); }
        finally { el.disabled = false; }
        return;
      }
    }
  }

  /* ---------- event ---------- */
  document.addEventListener('click', function (e) {
    var g = e.target.closest('[data-grup]');
    if (g) { bukaGrup(g.dataset.grup); return; }
    var t = e.target.closest('[data-tab]');
    if (t) { pilihTab(t.dataset.tab); return; }
    var d = e.target.closest('[data-do]');
    if (d) lakukan(d.dataset.do, d);
  });

  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el.dataset && el.dataset.set) antre(el.dataset.set, el.checked ? 1 : 0);
    else if (el.dataset && el.dataset.prot) ubahProteksi(el);
    else if (el.dataset && el.dataset.ubah === 'mute') ubahMute(el);
    else if (el.dataset && el.dataset.ubah === 'tutup') {
      aksi({ aksi: el.checked ? 'close' : 'open' }, { sukses: el.checked ? 'Ruang ditutup' : 'Ruang dibuka' });
    }
  });

  document.addEventListener('input', function (e) {
    if (e.target.id === 'cari') gambarDaftar();
    else if (e.target.id === 'in-cari-anggota') isiAnggota();
    else if (e.target.id === 'in-cari-req') { S.cariReq = e.target.value; S.reqLimit = 50; isiPermintaan(); }
  });

  /* ---------- realtime ---------- */
  var debounceDaftar = null;
  function pemicuDaftar() {
    clearTimeout(debounceDaftar);
    debounceDaftar = setTimeout(function () { muatDaftar({ senyap: true }); }, 900);
  }

  var ws = null;
  function sambungWS() {
    try { if (ws) { ws.onclose = null; ws.close(); } } catch (x) { /* abaikan */ }
    try {
      var proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(proto + '://' + location.host);
    } catch (x) { setTimeout(sambungWS, 5000); return; }
    ws.onopen = function () {
      S.wsOk = true;
      ws.send(JSON.stringify({ type: 'subscribe', botId: botId }));
      setLive();
    };
    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (x) { return; }
      if (!msg || !msg.type) return;
      if (msg.type === 'status' || msg.type === 'bot' || msg.type === 'qr') muatBot();
      else if (/^group/.test(msg.type)) pemicuDaftar();
    };
    ws.onclose = function () { S.wsOk = false; setLive(); setTimeout(sambungWS, 4000); };
    ws.onerror = function () { try { ws.close(); } catch (x) { /* abaikan */ } };
  }

  function mulaiSiklus() {
    setInterval(function () { if (!document.hidden) muatBot(); }, POLL_BOT);
    setInterval(function () {
      if (!document.hidden && S.bot.online && S.gagalBerturut === 0) muatDaftar({ senyap: true });
    }, POLL_LIST);
    setInterval(function () {
      if (!document.hidden && S.aktif && S.bot.online && !sedangMengetik() && !S.bulkBusy) bukaGrup(S.aktif, { senyap: true });
    }, POLL_DETAIL);
    setInterval(gambarStat, 5000);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      muatBot();
      if (Date.now() - S.listAt > 20000) muatDaftar({ senyap: true });
    });
    window.addEventListener('online', function () { S.gagalBerturut = 0; muatBot(); muatDaftar({ paksa: true, senyap: true }); });
  }

  /* ---------- init ---------- */
  (async function init() {
    // head.js dimuat defer: kalau belum siap, pasang ulang ikon asli setelah window load
    if (typeof window.platIcon !== 'function') window.addEventListener('load', function () {
      if (typeof window.platIcon === 'function') terapkanPlatform();
    });
    setLinkBot();
    placeholderDetail();
    gambarDaftar(true);
    await muatBot();
    await muatDaftar({ awal: true });
    sambungWS();
    mulaiSiklus();
  })();
})();
