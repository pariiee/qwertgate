(function () {
  let me = null;
  let botData = null;
  let isRunning = false;
  let ws = null;
  let statusPoller = null;

  const botId = botIdDariPath(location.pathname);
  if (!botId) { location.href = '/dashboard'; }

  async function api(path, opts = {}) {
    try {
      const res = await fetch(path, {
        ...opts,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
      });
      if (res.status === 401) { location.href = '/'; return null; }
      return res.json();
    } catch { return null; }
  }

  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('BotGenk_bot') : null;
  function broadcast(payload) {
    if (!bc || !botId) return;
    try { bc.postMessage({ botId: String(botId), ...payload }); } catch {}
  }
  if (bc) {
    bc.onmessage = (e) => {
      const msg = e.data;
      if (!msg || String(msg.botId) !== String(botId)) return;
      if (msg.type === 'status') {
        updateStatus(msg.status);
        isRunning = !!msg.isRunning;
        if (botData) { botData.status = msg.status; botData.is_running = isRunning ? 1 : 0; }
        syncBtns();
        if (msg.status === 'connected') dismissQr();
      } else if (msg.type === 'clear_term') {
        clearTerminal(false);
      }
    };
  }

  // ── Load bot ─────────────────────────────────────────────────────
  async function loadBot() {
    const d = await api('/api/bots/' + botId);
    if (!d?.ok) { alert('Bot tidak ditemukan'); location.href = '/dashboard'; return; }
    botData = d.bot;
    render();
    loadLogs();
    connectWS();
  }

  function render() {
    const b = botData;
    document.title = b.bot_name + ' — BotGenk';
    document.getElementById('hdr-name').textContent = b.bot_name;
    document.getElementById('hdr-icon').innerHTML = platIcon(b.platform, 18);
    const btnStats = document.getElementById('btn-stats');
    if (btnStats) btnStats.href = '/bot/' + botHref(b);
    const navRuang = document.getElementById('nav-ruang');
    if (navRuang) navRuang.href = '/ruang/' + botHref(b);
    // Helper tampil/sembunyi tombol & panel
    const toggleEl = (el, show, disp = 'inline-flex') => {
      if (!el) return;
      el.hidden = !show;
      el.style.display = show ? disp : 'none';
    };

    // 1. WhatsApp Controls & Panels
    const isWa = (b.platform === 'whatsapp');
    toggleEl(navRuang, ['whatsapp', 'telegram', 'discord'].indexOf(String(b.platform || '').toLowerCase()) > -1);
    toggleEl(document.getElementById('btn-clear-session'), isWa);

    const btnOpenWa = document.getElementById('btn-open-wa');
    const showOpenWa = isWa && Boolean(b.bot_number);
    if (btnOpenWa && showOpenWa) {
      btnOpenWa.href = 'https://wa.me/' + b.bot_number.replace(/\D/g, '');
    }
    toggleEl(btnOpenWa, showOpenWa);

    // 2. Discord Controls
    const btnInviteDc = document.getElementById('btn-invite-dc');
    const btnInviteDcAdmin = document.getElementById('btn-invite-dc-admin');
    const showDc = (b.platform === 'discord' && Boolean(b.discord_invite_url));
    if (btnInviteDc && showDc) btnInviteDc.href = b.discord_invite_url;
    toggleEl(btnInviteDc, showDc);

    const showDcAdmin = (showDc && Boolean(b.discord_invite_admin_url));
    if (btnInviteDcAdmin && showDcAdmin) btnInviteDcAdmin.href = b.discord_invite_admin_url;
    toggleEl(btnInviteDcAdmin, showDcAdmin);

    // 3. Telegram Controls
    const btnOpenTg = document.getElementById('btn-open-tg');
    const showTg = (b.platform === 'telegram' && Boolean(b.telegram_bot_url));
    if (btnOpenTg && showTg) btnOpenTg.href = b.telegram_bot_url;
    toggleEl(btnOpenTg, showTg);
    // 4. Form Fields Visibility per Platform
    const isDc = (b.platform === 'discord');
    const isTg = (b.platform === 'telegram');

    const cfgPanel = document.getElementById('cfg-panel');
    if (cfgPanel) {
      cfgPanel.classList.remove('platform-whatsapp', 'platform-discord', 'platform-telegram');
      cfgPanel.classList.add('platform-' + b.platform);
    }

    // Token Bot: hanya untuk Telegram & Discord
    toggleEl(document.getElementById('w-token'), isDc || isTg, 'flex');
    const lblToken = document.querySelector('label[for="cfg-token"]');
    if (lblToken) lblToken.textContent = isDc ? 'Token Bot Discord' : 'Token Telegram';
    const hintToken = document.getElementById('token-hint');
    if (hintToken) {
      hintToken.innerHTML = isDc
        ? 'Ambil token di <a href="https://discord.com/developers/applications" target="_blank" rel="noopener" style="color:#7A63F0;font-weight:700;text-decoration:underline">Discord Developer Portal → Bot</a>. <a href="/panduan#panduan-discord" target="_blank" style="color:#7A63F0;text-decoration:underline">Lihat Panduan</a>'
        : 'Dapatkan token dari <a href="https://t.me/BotFather" target="_blank" rel="noopener" style="color:#7A63F0;font-weight:700;text-decoration:underline">@BotFather di Telegram</a>';
    }

    // Owner ID / Nomor Owner: tampil di semua platform
    toggleEl(document.getElementById('w-owner'), true, 'flex');
    const lblOwner = document.querySelector('label[for="cfg-owner"]');
    const inpOwner = document.getElementById('cfg-owner');
    const hintOwner = document.querySelector('#w-owner .hint');
    if (isDc) {
      if (lblOwner) lblOwner.textContent = 'Owner Discord ID Utama';
      if (inpOwner) inpOwner.placeholder = 'Contoh: 123456789012345678';
      if (hintOwner) hintOwner.textContent = 'User ID akun Discord kamu untuk hak akses Owner';
    } else if (isTg) {
      if (lblOwner) lblOwner.textContent = 'Owner Telegram ID Utama';
      if (inpOwner) inpOwner.placeholder = 'Contoh: 123456789';
      if (hintOwner) hintOwner.textContent = 'Telegram user ID untuk akses command owner';
    } else {
      if (lblOwner) lblOwner.textContent = 'Nomor Owner Utama';
      if (inpOwner) inpOwner.placeholder = '628xxxxxxxxxx';
      if (hintOwner) hintOwner.textContent = 'Akses command owner-only';
    }

    // Field khusus WhatsApp
    toggleEl(document.getElementById('w-botnum'), isWa, 'flex');
    toggleEl(document.getElementById('w-ownername'), isWa, 'flex');
    toggleEl(document.getElementById('w-channel'), isWa, 'flex');
    toggleEl(document.getElementById('w-maingroups'), isWa, 'flex');

    // Field Banner & QRIS: aktif di WA & Telegram, sembunyikan di Discord
    toggleEl(document.getElementById('w-banner'), !isDc, 'flex');
    toggleEl(document.getElementById('w-qris'), !isDc, 'flex');

    updateStatus(b.is_running ? 'connected' : b.status);

    document.getElementById('cfg-name').value    = b.bot_name || '';
    document.getElementById('cfg-botnum').value  = b.bot_number || '';
    // owner_number = daftar dipisah koma; yang pertama owner utama.
    const daftarOwner = String(b.owner_number || '').split(',').map((x) => x.trim()).filter(Boolean);
    isiOwner(daftarOwner[0] || '', daftarOwner[1] || '');
    document.getElementById('cfg-ownername').value = b.owner_name || '';
    const hiddenPfx = document.getElementById('cfg-prefix');
    const chipWrap = document.getElementById('cfg-pfx-chips');
    const setPfxVal = (v) => {
      const pfxStr = String(v || '.');
      if (hiddenPfx) hiddenPfx.value = pfxStr;
      if (chipWrap) {
        const arr = pfxStr.split('');
        chipWrap.querySelectorAll('.pfx-chip').forEach(c => c.classList.toggle('active', arr.includes(c.dataset.pfx)));
      }
    };
    setPfxVal(b.prefix ?? '.');
    setMode(b.mode_akses || 'public');
    setSambutan(b.sambutan === false ? '0' : '1');
    const fFooter = document.getElementById('cfg-footer');
    if (fFooter) {
      fFooter.value = b.footer_text || '';
      const isPaid = me && (
        me.is_admin ||
        (me.plan !== 'trial' && !!me.plan_expired_at && new Date(me.plan_expired_at) > new Date())
      );
      if (!isPaid) {
        fFooter.disabled = true;
        fFooter.title = 'Custom footer hanya untuk langganan berbayar (bukan akun Trial)';
        const lbl = document.querySelector('label[for="cfg-footer"]');
        if (lbl) lbl.textContent = 'Footer Bot [Khusus Langganan Berbayar]';
      } else {
        fFooter.disabled = false;
        fFooter.title = '';
        const lbl = document.querySelector('label[for="cfg-footer"]');
        if (lbl) lbl.textContent = 'Footer Bot';
      }
    }
    document.getElementById('cfg-desc').value    = b.description || '';
    document.getElementById('cfg-token').value   = '';
    document.getElementById('cfg-channel').value = b.channel_id || '';
    document.getElementById('cfg-qris').value    = b.qris_url || '';
    document.getElementById('cfg-banner').value  = b.banner_url || '';
    document.getElementById('cfg-maingroups').value = b.main_groups ? b.main_groups.split(',').map(s => s.trim()).join('\n') : '';
    document.getElementById('cfg-daily').value   = b.daily_limit ?? 20;

    isRunning = !!b.is_running;
    syncBtns();
  }

  function updateStatus(st) {
    const dot = document.getElementById('hdr-dot');
    const txt = document.getElementById('hdr-status');
    const map = {
      connected:    { c: 'on',  l: 'Online' },
      connecting:   { c: 'wait',l: 'Connecting' },
      qr_pending:   { c: 'wait',l: 'QR Pending' },
      disconnected: { c: '',    l: 'Offline' }
    };
    const s = map[st] || map.disconnected;
    dot.className = 'dot ' + s.c;
    txt.textContent = s.l;
    if (st === 'connected') dismissQr();
  }

  // Status yang berarti bot sedang dipegang server (boleh di-Stop),
  // termasuk saat masih connecting / menunggu QR / pairing.
  const STATUS_JALAN = ['connected', 'connecting', 'qr_pending'];

  function syncBtns() {
    const starting = (botData?.status === 'qr_pending' || botData?.status === 'connecting');
    document.getElementById('btn-start').disabled = isRunning || starting;
    document.getElementById('btn-stop').disabled  = !isRunning;
  }

  // ── Logs & terminal ──────────────────────────────────────────────
  function esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }

  async function loadLogs() {
    if (ws && ws.readyState === WebSocket.OPEN) return;
    const d = await api('/api/bots/' + botId + '/logs?limit=80');
    if (!d?.ok) return;
    d.logs.forEach(l => appendLog(l.level, l.message, false, l.created_at));
    scrollTerm();
  }

  function logTime(v) {
    if (!v) return new Date().toLocaleTimeString('id-ID', { hour12: false });
    const s = /Z|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z';
    const d = new Date(s);
    return isNaN(d) ? String(v) : d.toLocaleTimeString('id-ID', { hour12: false });
  }

  function appendLog(level, message, scroll = true, when = null) {
    const t = document.getElementById('terminal');
    const el = document.createElement('p');
    const known = ['info','warn','error','debug','cmd','cmderr'];
    const lv = known.includes(level) ? level : 'info';
    el.className = 'log-line log-' + lv;
    const ts = logTime(when);
    if (String(message).startsWith('QR_DATA:')) return;
    el.textContent = '[' + ts + '] ' + message;
    t.appendChild(el);
    while (t.children.length > 300) t.removeChild(t.firstChild);
    if (scroll) scrollTerm();
  }
  function scrollTerm() { const t = document.getElementById('terminal'); t.scrollTop = t.scrollHeight; }
  async function clearTerminal(notify = true) {
    const t = document.getElementById('terminal');
    t.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'log-line term-hint';
    p.textContent = '// Terminal dibersihkan';
    t.appendChild(p);
    if (notify) {
      try { await api('/api/bots/' + botId + '/logs', { method: 'DELETE' }); } catch {}
      broadcast({ type: 'clear_term' });
      if (ws && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: 'clear_terminal', botId: botData?.id || botId })); } catch {}
      }
    }
  }

  // ── WebSocket (auth: cookie httpOnly) ────────────────────────────
  function connectWS() {
    try { if (ws) ws.close(); } catch {}
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host);
    ws.onopen = () => {
      const targetId = botData?.id || parseInt(botId, 10) || botId;
      ws.send(JSON.stringify({ type: 'subscribe', botId: targetId }));
      setWs(true);
    };
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.type === 'error') { setWs(false); return; }
        if (d.type === 'clear_terminal') { clearTerminal(false); return; }
        if (d.type === 'log') appendLog(d.payload.level, d.payload.message);
        if (d.type === 'status') {
          const s = d.payload.status;
          if (s === 'connecting') clearTerminal(false);
          updateStatus(s);
          isRunning = STATUS_JALAN.includes(s);
          if (botData) botData.status = s;
          syncBtns();
          if (s === 'connected') { dismissQr(); }
          broadcast({ type: 'status', status: s, isRunning });
        }
        if (d.type === 'qr') showQr(d.payload.qr);
        if (d.type === 'pairing_code') {
          showPairing(d.payload.code, d.payload.ttlMs);
        }
        if (d.type === 'pairing_error') {
          const w = document.getElementById('pair-wait');
          if (w) { w.style.display = ''; w.textContent = 'Gagal minta kode: ' + (d.payload.message || 'coba lagi'); }
          ctrlMsg(d.payload.message || 'Gagal minta kode pairing', 'error');
        }
      } catch {}
    };
    ws.onclose = () => {
      setWs(false);
      setTimeout(connectWS, 4000);
    };
  }
  function setWs(on) {
    document.getElementById('ws-dot').className = 'state' + (on ? ' live' : '');
    document.getElementById('ws-lbl').textContent = on ? 'Live' : 'Reconnecting...';
  }

  // ── QR / pairing Modal Popup ───────────────────────────────────────────────
  function setQrMode(pairing) {
    const mQr = document.getElementById('mode-qr');
    const mPair = document.getElementById('mode-pairing');
    if (mQr) mQr.classList.toggle('on', !pairing);
    if (mPair) mPair.classList.toggle('on', !!pairing);
  }

  // Samakan dengan server: 08xx/8xx -> 628xx, buang spasi/tanda hubung.
  function rapikanNomorWa(nilai) {
    let n = String(nilai == null ? '' : nilai).replace(/[^0-9]/g, '');
    if (!n) return '';
    if (n.startsWith('0')) n = '62' + n.slice(1);
    else if (n.startsWith('8')) n = '62' + n;
    return n;
  }
  // Mode Akses: Public / Self (chip di form Konfigurasi).
  // Dipanggil dua cara: dari chip (element) atau dari render() (string).
  function setMode(arg) {
    const mode = (arg && typeof arg === 'object')
      ? (arg.dataset ? arg.dataset.mode : '')
      : arg;
    const val = mode === 'self' ? 'self' : 'public';
    const inp = document.getElementById('cfg-mode');
    if (inp) inp.value = val;
    const wrap = document.getElementById('cfg-mode-chips');
    if (wrap) wrap.querySelectorAll('.pfx-chip').forEach(c => c.classList.toggle('active', c.dataset.mode === val));
  }
  // Sambutan Owner: On/Off (chip di form Konfigurasi).
  function setSambutan(arg) {
    const raw = (arg && typeof arg === 'object')
      ? (arg.dataset ? arg.dataset.sambutan : '')
      : arg;
    const on = String(raw) !== '0';
    const inp = document.getElementById('cfg-sambutan');
    if (inp) inp.value = on ? '1' : '0';
    const wrap = document.getElementById('cfg-sambutan-chips');
    if (wrap) wrap.querySelectorAll('.pfx-chip').forEach(c => c.classList.toggle('active', (c.dataset.sambutan === '1') === on));
  }
  let latestQr = '';
  let mintaPairing = false; // true = user pilih Pairing Code, jangan dibajak event QR
  // true = user sendiri yang menekan Start di halaman ini. Kalau bot putus
  // mendadak (nomor keban) server tetap kirim QR — tapi pop-up TIDAK boleh
  // muncul sendiri; user harus menekan Start lagi.
  let userMinta = false;

  function showQr(qr) {
    latestQr = qr || '';
    const btnDl = document.getElementById('btn-dl-qr');
    if (btnDl) btnDl.disabled = !latestQr;

    const canvas = document.getElementById('qr-canvas');
    if (canvas && latestQr) gambarQr(latestQr, canvas);

    // Kalau user sudah pilih Pairing Code, jangan alihkan ke tampilan QR.
    if (mintaPairing) return;
    // Bot putus di luar kehendak user (mis. nomor keban): jangan buka pop-up
    // sendiri. QR-nya tetap disimpan, user tekan Start kalau mau scan ulang.
    if (!userMinta) return;

    const ov = document.getElementById('qr-overlay');
    if (ov) { ov.style.display = 'flex'; ov.classList.add('show'); }
    setQrMode(false);
  }

  // QR digambar sendiri pakai qrcode-generator yang di-host lokal,
  // supaya tidak bergantung CDN (CDN diblokir/galat = QR kosong).
  function gambarQr(teks, canvas) {
    try {
      if (typeof qrcode !== 'function') return false;
      const qr = qrcode(0, 'M');
      qr.addData(String(teks));
      qr.make();
      const img = new Image();
      img.onload = () => {
        try {
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const b = document.getElementById('btn-dl-qr');
          if (b) b.disabled = false;
        } catch (e) {}
      };
      img.onerror = () => { const b = document.getElementById('btn-dl-qr'); if (b) b.disabled = true; };
      img.src = qr.createDataURL(8, 4);
      return true;
    } catch (e) {
      const b = document.getElementById('btn-dl-qr');
      if (b) b.disabled = true;
      return false;
    }
  }

  // Kode 8 karakter ditampilkan 4-4 biar gampang dibaca; yang disalin tetap utuh.
  function rapikanKode(kode) {
    const bersih = String(kode || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
    return bersih.length === 8 ? bersih.slice(0, 4) + '-' + bersih.slice(4) : bersih;
  }

  function showPairing(code, ttlMs) {
    mintaPairing = true;
    if (!userMinta) return; // sama: jangan muncul sendiri tanpa user minta
    const ov = document.getElementById('qr-overlay');
    if (ov) { ov.style.display = 'flex'; ov.classList.add('show'); }
    setQrMode(true);

    const waitEl = document.getElementById('pair-wait');
    const boxEl = document.getElementById('pair-box');
    const codeEl = document.getElementById('pair-code');
    if (waitEl) waitEl.style.display = 'none';
    if (boxEl) boxEl.classList.add('on');
    if (codeEl) codeEl.textContent = rapikanKode(code);
    startPairCountdown(ttlMs || 60000);
  }

  function startPairCountdown(ttlMs) {
    const el = document.getElementById('pair-timer');
    clearInterval(startPairCountdown._t);
    let left = Math.ceil(ttlMs / 1000);
    const tick = () => {
      if (left <= 0) {
        clearInterval(startPairCountdown._t);
        const codeEl = document.getElementById('pair-code');
        if (codeEl) codeEl.textContent = '——————';
        if (el) el.textContent = 'Kode kadaluarsa — klik Mulai lalu Pairing Code lagi.';
        return;
      }
      if (el) el.textContent = 'Kode berlaku ' + left + ' detik lagi';
      left--;
    };
    tick();
    startPairCountdown._t = setInterval(tick, 1000);
  }

  function dismissQr() {
    mintaPairing = false;
    userMinta = false;
    clearInterval(startPairCountdown._t);
    const ov = document.getElementById('qr-overlay');
    if (ov) { ov.style.display = 'none'; ov.classList.remove('show'); }
    // Overlay pemilih metode juga harus ikut tertutup saat tombol X ditekan.
    const pemilih = document.getElementById('start-overlay');
    if (pemilih) pemilih.classList.remove('show');
    setQrMode(false);
    const boxEl = document.getElementById('pair-box');
    const waitEl = document.getElementById('pair-wait');
    if (boxEl) boxEl.classList.remove('on');
    if (waitEl) waitEl.style.display = '';
  }

  // ── Controls ─────────────────────────────────────────────────────
  function ctrlMsg(msg, type) {
    const el = document.getElementById('ctrl-msg');
    el.textContent = msg;
    el.className = 'ctrl-msg show' + (type === 'error' ? ' err' : '');
    clearTimeout(ctrlMsg._t);
    ctrlMsg._t = setTimeout(() => { el.classList.remove('show'); }, 4000);
  }

  // Start WA: buka pop-up pilih metode (QR / Pairing Code). TG & DC langsung nyala.
  function startBot() {
    if (botData?.platform === 'telegram' || botData?.platform === 'discord') { confirmStart(false); return; }
    const ovPilih = document.getElementById('start-overlay');
    if (ovPilih) ovPilih.classList.add('show');
  }
  async function confirmStart(usePairing) {
    if (botData?.platform === 'telegram' || botData?.platform === 'discord') {
      ctrlMsg('Menyalakan bot...');
      const d = await api('/api/bots/' + botId + '/start', { method: 'POST', body: JSON.stringify({ pairing: false }) });
      if (!d?.ok) ctrlMsg(d?.message || 'Gagal menyalakan bot', 'error');
      return;
    }
    if (usePairing) {
      const nomor = rapikanNomorWa(botData?.bot_number);
      if (!nomor) {
        ctrlMsg('Isi Nomor Bot WA dulu di form Konfigurasi sebelum pakai Pairing Code.', 'error');
        return;
      }
      if (!/^[1-9]\d{8,14}$/.test(nomor)) {
        ctrlMsg('Nomor Bot WA tidak valid. Pakai format 628xxxxxxxxxx lalu simpan Konfigurasi.', 'error');
        return;
      }
    }
    mintaPairing = !!usePairing;
    userMinta = true;
    const ovPilih = document.getElementById('start-overlay');
    if (ovPilih) ovPilih.classList.remove('show');
    const ov = document.getElementById('qr-overlay');
    if (ov) { ov.style.display = 'flex'; ov.classList.add('show'); }

    setQrMode(usePairing);
    if (usePairing) {
      const waitEl = document.getElementById('pair-wait');
      const boxEl = document.getElementById('pair-box');
      const timerEl = document.getElementById('pair-timer');
      if (waitEl) waitEl.style.display = '';
      if (boxEl) boxEl.classList.remove('on');
      if (timerEl) timerEl.textContent = '';
    }
    clearTimeout(confirmStart._t);
    if (usePairing) {
      confirmStart._t = setTimeout(() => {
        const w = document.getElementById('pair-wait');
        if (mintaPairing && w && w.style.display !== 'none') {
          w.textContent = 'Masih menunggu kode dari server... kalau kelamaan, tutup lalu pilih Pairing Code lagi.';
        }
      }, 20000);
    }
    ctrlMsg(usePairing ? ('Meminta pairing code untuk ' + botData.bot_number + '...') : 'Memulai bot dengan QR...');
    const d = await api('/api/bots/' + botId + '/start', { method: 'POST', body: JSON.stringify({ use_pairing_code: usePairing }) });
    if (!d) return;
    if (d.ok) { ctrlMsg(d.message); startPolling(); }
    else { ctrlMsg(d.message, 'error'); dismissQr(); }
  }
  async function stopBot() {
    const d = await api('/api/bots/' + botId + '/stop', { method: 'POST' });
    if (!d) return;
    if (d.ok) {
      isRunning = false; syncBtns(); updateStatus('disconnected'); ctrlMsg('Bot dihentikan');
      broadcast({ type: 'status', status: 'disconnected', isRunning: false });
    }
    else ctrlMsg(d.message, 'error');
  }
  async function restartBot() {
    ctrlMsg('Merestart bot...');
    const d = await api('/api/bots/' + botId + '/restart', { method: 'POST' });
    if (!d) return;
    if (d.ok) {
      ctrlMsg('Bot di-restart');
      broadcast({ type: 'status', status: 'connecting', isRunning: false });
    }
    else ctrlMsg(d.message, 'error');
  }
  async function clearSession() {
    if (!(await uiConfirm('Hapus sesi? Bot perlu scan QR ulang setelah ini.',
      { ok: 'Ya, hapus sesi', danger: true }))) return;
    const d = await api('/api/bots/' + botId + '/clear-session', { method: 'POST' });
    if (!d) return;
    if (d.ok) {
      dismissQr(); clearTerminal(); updateStatus('disconnected'); isRunning = false; syncBtns(); ctrlMsg(d.message);
      broadcast({ type: 'status', status: 'disconnected', isRunning: false });
    }
    else ctrlMsg(d.message, 'error');
  }
  function startPolling() {
    if (statusPoller) return;
    statusPoller = setInterval(async () => {
      if (document.hidden) return; // Jeda polling jika tab browser tidak aktif / di-minimize
      const d = await api('/api/bots/' + botId);
      if (!d?.ok) return;
      const st = d.bot.status;
      // Hanya anggap connected kalau status beneran 'connected' —
      // jangan dismiss QR pas masih qr_pending/connecting.
      if (st === 'connected') {
        const was = isRunning;
        isRunning = true; updateStatus('connected'); syncBtns();
        broadcast({ type: 'status', status: 'connected', isRunning: true });
        if (!was) { dismissQr(); ctrlMsg('Bot berhasil terhubung!'); stopPolling(); }
      } else if (STATUS_JALAN.includes(st)) {
        // Masih connecting / nunggu QR: bot tetap dipegang server, jadi
        // tombol Stop harus hidup walau belum connected.
        isRunning = true; syncBtns();
      } else if (st === 'disconnected') {
        isRunning = false; syncBtns();
        broadcast({ type: 'status', status: 'disconnected', isRunning: false });
      }
    }, 2000);
  }
  function stopPolling() { if (statusPoller) { clearInterval(statusPoller); statusPoller = null; } }

  function saveConfig() { document.getElementById('cfg-form').requestSubmit(); }

  function tokenBaru() {
    const v = document.getElementById('cfg-token').value.trim();
    return v && !v.includes('•') ? v : undefined;
  }

  async function doImport(file) {
    const el = document.getElementById('imp-msg');
    const imp = (m, t) => { el.textContent = m; el.className = 'ctrl-msg show' + (t === 'err' ? ' err' : ''); };
    try {
      const j = JSON.parse(await file.text());
      if (j.v !== 1 || !j.bot) return imp('Bukan file config BotGenk (versi tidak didukung).', 'err');
      const b = j.bot;
      const put = (id, v) => { const n = document.getElementById(id); if (n) n.value = (v === null || v === undefined) ? '' : v; };
      put('cfg-name', b.bot_name);      put('cfg-botnum', b.bot_number);
      put('cfg-owner', b.owner_number); put('cfg-ownername', b.owner_name);
      put('cfg-prefix', b.prefix);      put('cfg-footer', b.footer_text);
      put('cfg-desc', b.description);   put('cfg-channel', b.channel_id);
      put('cfg-qris', b.qris_url);      put('cfg-banner', b.banner_url);
      put('cfg-daily', b.daily_limit);
      put('cfg-maingroups', b.main_groups ? String(b.main_groups).split(',').map(s => s.trim()).join('\n') : '');
      imp('Config kebaca. Cek dulu isinya, lalu klik "Simpan Perubahan".');
    } catch (e) { imp('File tidak bisa dibaca: ' + e.message, 'err'); }
  }

  document.getElementById('cfg-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('cfg-err');
    err.classList.remove('show');
    // Cuma ID grup (JID) yang diterima — link undangan ditolak, bukan di-resolve.
    const mgList = document.getElementById('cfg-maingroups').value
      .split('\n').map(s => s.trim()).filter(Boolean);
    const bad = mgList.find(s => !/^\d+@g\.us$/.test(s));
    if (bad) {
      err.textContent = '"' + bad + '" bukan ID grup. Formatnya 120363xxxxxxxxxx@g.us — atau ketik .gcutama di grupnya biar ID-nya keisi sendiri.';
      err.classList.add('show');
      return;
    }
    const owner2El = document.getElementById('cfg-owner2');
    const ownerVal = [
      document.getElementById('cfg-owner').value.trim(),
      (owner2El ? owner2El.value.trim() : '')
    ].filter(Boolean).join(',');
    if (!ownerVal) {
      const isDc = botData?.platform === 'discord';
      const isTg = botData?.platform === 'telegram';
      const lblOwner = isDc ? 'Owner Discord ID' : (isTg ? 'Owner Telegram ID' : 'Nomor owner');
      err.textContent = lblOwner + ' wajib diisi.';
      err.classList.add('show');
      return;
    }
    const elNomor = document.getElementById('cfg-botnum');
    if (elNomor && botData?.platform === 'whatsapp') {
      const rapi = rapikanNomorWa(elNomor.value);
      if (rapi) elNomor.value = rapi;
    }
    const body = {
      bot_name: document.getElementById('cfg-name').value.trim(),
      bot_number: (botData?.platform === 'whatsapp'
        ? rapikanNomorWa(document.getElementById('cfg-botnum').value)
        : document.getElementById('cfg-botnum').value.trim()) || undefined,
      owner_number: ownerVal,
      owner_name: document.getElementById('cfg-ownername').value.trim() || undefined,
      prefix: document.getElementById('cfg-prefix').value.trim(),
      footer_text: document.getElementById('cfg-footer').value.trim(),
      description: document.getElementById('cfg-desc').value.trim(),
      telegram_token: botData?.platform === 'telegram' ? (tokenBaru() || undefined) : undefined,
      discord_token: botData?.platform === 'discord' ? (tokenBaru() || undefined) : undefined,
      channel_id: document.getElementById('cfg-channel').value.trim() || null,
      qris_url: document.getElementById('cfg-qris').value.trim() || null,
      banner_url: document.getElementById('cfg-banner').value.trim() || null,
      main_groups: mgList.length ? mgList.join(',') : null,
      mode_akses: (document.getElementById('cfg-mode') || {}).value === 'self' ? 'self' : 'public',
      sambutan: (document.getElementById('cfg-sambutan') || {}).value !== '0',
      daily_limit: parseInt(document.getElementById('cfg-daily').value, 10) || 20
    };
    const d = await api('/api/bots/' + botId, { method: 'PATCH', body: JSON.stringify(body) });
    if (!d) return;
    if (d.ok) {
      document.getElementById('hdr-name').textContent = body.bot_name;
      err.classList.remove('show');
      botData = { ...botData, ...body };
      if (isRunning) { ctrlMsg('Konfigurasi disimpan — merestart bot...'); await api('/api/bots/' + botId + '/restart', { method: 'POST' }); }
      else ctrlMsg('Perubahan disimpan');
    } else { err.textContent = d.message; err.classList.add('show'); }
  });

  function toggleToken() {
    const inp = document.getElementById('cfg-token');
    const btn = document.getElementById('token-toggle');
    if (!inp || !btn) return;
    const isPw = (inp.type === 'password');
    inp.type = isPw ? 'text' : 'password';
    btn.setAttribute('title', isPw ? 'Sembunyikan token' : 'Lihat token');
    btn.setAttribute('aria-label', isPw ? 'Sembunyikan token' : 'Lihat token');
    btn.innerHTML = isPw
      ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
      : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  }

  // ── Delete ───────────────────────────────────────────────────────
  function confirmDelete() { document.getElementById('del-overlay').classList.add('show'); }
  function closeDel() { document.getElementById('del-overlay').classList.remove('show'); }
  async function doDelete() {
    const d = await api('/api/bots/' + botId, { method: 'DELETE' });
    if (!d) return;
    if (d.ok) location.href = '/dashboard';
    else alert(d.message);
  }

  const btnDlQr = document.getElementById('btn-dl-qr');
  if (btnDlQr) btnDlQr.onclick = () => {
    const canvas = document.getElementById('qr-canvas');
    if (!latestQr || !canvas) { ctrlMsg('QR belum siap', 'error'); return; }
    canvas.toBlob((blob) => {
      if (!blob) { ctrlMsg('Gagal membuat gambar QR', 'error'); return; }
      const nama = String((botData && (botData.name || botData.bot_number)) || 'bot').replace(/[^a-zA-Z0-9_-]+/g, '-');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'qr-' + nama + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }, 'image/png');
  };

  const btnCopyPair = document.getElementById('btn-copy-pair');
  if (btnCopyPair) btnCopyPair.onclick = async () => {
    const codeEl = document.getElementById('pair-code');
    const kode = ((codeEl && codeEl.textContent) || '').replace(/[^0-9A-Za-z]/g, '');
    if (!kode || /^[—-]+$/.test(kode)) { ctrlMsg('Kode belum tersedia', 'error'); return; }
    try {
      await navigator.clipboard.writeText(kode);
      const lama = btnCopyPair.innerHTML;
      btnCopyPair.textContent = 'Tersalin!';
      setTimeout(() => { btnCopyPair.innerHTML = lama; }, 1500);
    } catch (e) {
      ctrlMsg('Gagal menyalin. Salin manual: ' + kode, 'error');
    }
  };
  document.getElementById('del-overlay').addEventListener('click', e => { if (e.target === e.currentTarget) closeDel(); });
  const ovStart = document.getElementById('start-overlay');
  if (ovStart) ovStart.addEventListener('click', e => { if (e.target === e.currentTarget) ovStart.classList.remove('show'); });

  // Export: atribut `download` bawaan browser — nggak perlu JS ngunduh manual.
  const btnExport = document.getElementById('btn-export');
  if (btnExport) btnExport.href = '/api/bots/' + botId + '/config';
  document.getElementById('btn-export2').onclick = () => { location.href = '/api/bots/' + botId + '/config'; };
  document.getElementById('cfg-file').onchange = (e) => {
    const f = e.target.files[0];
    const btnTxt = document.getElementById('cfg-file-btn-txt');
    if (f) {
      if (btnTxt) btnTxt.textContent = f.name.length > 18 ? f.name.slice(0, 15) + '...' : f.name;
      doImport(f);
    } else if (btnTxt) {
      btnTxt.textContent = 'Import (.json)';
    }
  };
  document.getElementById('btn-del').onclick = confirmDelete;
  // Pemilih bot: id-nya ada di URL, jadi pindah bot = pindah URL (reload).
  // Nol state baru, nol risiko "setengah ter-render".
  (async () => {
    const d = await api('/api/bots');
    if (!d?.ok) return;
    const sel = document.getElementById('bot-pick');
    if (!sel) return;
    const list = d.bots || [];
    sel.innerHTML = list.map(x => '<option value="' + botHref(x) + '">' + esc(x.bot_name) + '</option>').join('');
    const cur = list.find(x => String(x.id) === String(botId) || x.slug === botId);
    if (cur) sel.value = botHref(cur);
    sel.onchange = (e) => { location.href = '/config/' + e.target.value; };   // value = slug
  })();

  async function whoami() {
    const d = await api('/api/auth/me');
    if (d?.ok) me = d.user;
  }

  (async () => { await whoami(); await loadBot(); })();
  // ── Owner kedua (opsional) ────────────────────────────────────────────────
  // Owner pertama selalu jadi owner utama; owner kedua cuma tambahan.
  function isiOwner(utama, kedua) {
    const elU = document.getElementById('cfg-owner');
    const elK = document.getElementById('cfg-owner2');
    const wrap2 = document.getElementById('w-owner2');
    const btn = document.getElementById('btn-add-owner');
    if (elU) elU.value = utama || '';
    if (elK) elK.value = kedua || '';
    const ada = !!String(kedua || '').trim();
    if (wrap2) wrap2.style.display = ada ? 'flex' : 'none';
    if (btn) btn.style.display = ada ? 'none' : 'inline-block';
  }

  function bukaOwner2() {
    const wrap2 = document.getElementById('w-owner2');
    const btn = document.getElementById('btn-add-owner');
    if (wrap2) wrap2.style.display = 'flex';
    if (btn) btn.style.display = 'none';
    const elK = document.getElementById('cfg-owner2');
    if (elK) elK.focus();
  }

  function tutupOwner2() {
    const elK = document.getElementById('cfg-owner2');
    const wrap2 = document.getElementById('w-owner2');
    const btn = document.getElementById('btn-add-owner');
    if (elK) elK.value = '';
    if (wrap2) wrap2.style.display = 'none';
    if (btn) btn.style.display = 'inline-block';
  }

  document.getElementById('btn-add-owner')?.addEventListener('click', bukaOwner2);
  document.getElementById('btn-hapus-owner2')?.addEventListener('click', tutupOwner2);

window.startBot = startBot; window.stopBot = stopBot; window.confirmStart = confirmStart;
window.setMode = setMode; window.setSambutan = setSambutan;
window.restartBot = restartBot; window.clearSession = clearSession; window.dismissQr = dismissQr;
window.clearTerminal = clearTerminal; window.toggleToken = toggleToken;
window.confirmDelete = confirmDelete; window.closeDel = closeDel; window.doDelete = doDelete;

})();
