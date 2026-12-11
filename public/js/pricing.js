// Halaman Pricing — daftar paket, klaim trial, dan 2 opsi bayar.
// Aturan main: semua keputusan (harga, slot, masa aktif) datang dari server.
// Halaman ini cuma menampilkan dan mengirim pilihan.
(function () {
  let me = null;
  let paket = [];
  let bayar = null;     // { plan, order }
  let timerCek = null;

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

  const rupiah = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');
  const tanggal = (s) => s ? new Date(s).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '';

  async function whoami() {
    const d = await api('/api/auth/me');
    if (!d?.ok) { location.href = '/'; return null; }
    me = d.user;
    const topAv = document.getElementById('top-avatar-txt');
    if (topAv) topAv.textContent = (me.username || '?')[0].toUpperCase();
    const sapaan = document.getElementById('greeting');
    if (sapaan) sapaan.textContent = 'Pricing & Paket';
    if (me.is_admin) document.getElementById('nav-admin').style.display = '';
    renderStatus();
    return me;
  }

  function renderStatus() {
    const elBadge = document.getElementById('plan-badge');
    if (elBadge) elBadge.textContent = me.plan_name ? me.plan_name : (me.slots ? me.slots + ' Slot' : 'Belum Ada Slot');
    const elUntil = document.getElementById('plan-until');
    if (elUntil) elUntil.textContent = me.plan_aktif ? 'aktif sampai ' + tanggal(me.plan_expired_at) : 'tanpa masa aktif';

    const btn = document.getElementById('btn-trial');
    const note = document.getElementById('trial-note');
    if (btn) btn.style.display = 'none';
    if (note) note.style.display = 'none';
  }

  async function loadPaket() {
    const grid = document.getElementById('plan-grid');
    if (!grid) return;
    const d = await api('/api/plans');
    if (!d?.ok) return;
    paket = d.plans || [];
    const jumlahFitur = d.fitur || 0;

    const fnDaftar = typeof window.daftarPaket === 'function' ? window.daftarPaket : (p) => ({
      baris: [(p.slots || 1) + ' Slot Bot Aktif', (p.receive_limit || 5000) + ' Kuota Respon', (p.owner_max || 1) + ' Owner Bot', 'Masa aktif ' + p.days + ' hari', 'Online 24 Jam'],
      extra: 'Custom Bot (Nama & Prefix)'
    });

    const cards = [];

    // Card 1: Free Trial (hanya jika belum pernah klaim)
    const trialUsed = Boolean(me && me.trial_used_at);
    if (!trialUsed) {
      const trialData = d.trial || { days: 7, slots: 1, owner_max: 1, receive_limit: 5000 };
      const kTrial = fnDaftar({
        name: 'Free Trial',
        slots: trialData.slots || 1,
        receive_limit: trialData.receive_limit || 5000,
        owner_max: trialData.owner_max || 1,
        days: trialData.days || 7,
      }, jumlahFitur);

      cards.push(
        '<div class="plan-card">' +
        '<div class="pc-head"><span class="pc-name">Free Trial</span>' +
        '<span class="pc-tag" style="background:rgba(16,185,129,0.15);color:#10b981;border:1px solid rgba(16,185,129,0.3)">Gratis</span></div>' +
        '<div class="pc-price">Rp 0<small> / ' + (trialData.days || 7) + ' hari</small></div>' +
        '<ul class="pc-list">' + kTrial.baris.map((t) => '<li>' + t + '</li>').join('') + '</ul>' +
        '<div class="muted small">' + kTrial.extra + '</div>' +
        '<button class="btn btn-dark" data-act="klaimTrial">Klaim Trial Gratis</button>' +
        '</div>'
      );
    }

    // Cards Paid Plans
    paket.forEach((p) => {
      const k = fnDaftar(p, jumlahFitur);
      const isMyPlan = Boolean(me && p.id === me.plan_id);
      cards.push(
        '<div class="plan-card' + (isMyPlan ? ' aktif' : '') + '">' +
        '<div class="pc-head"><span class="pc-name">' + p.name + '</span>' +
        (isMyPlan ? '<span class="pc-tag">Paket kamu</span>' : '') + '</div>' +
        '<div class="pc-price">' + rupiah(p.price) + '<small> / ' + p.days + ' hari</small></div>' +
        '<ul class="pc-list">' + k.baris.map((t) => '<li>' + t + '</li>').join('') + '</ul>' +
        '<div class="muted small">' + k.extra + '</div>' +
        '<button class="btn btn-dark" data-act="bukaBayar(\'' + p.id + '\')">Pilih Paket</button>' +
        '</div>'
      );
    });

    grid.innerHTML = cards.join('');
  }

  // ── Klaim trial ────────────────────────────────────────────────
  async function klaimTrial() {
    const d = await api('/api/billing/trial', { method: 'POST' });
    if (!d?.ok) return showToast(d?.message || 'Tidak bisa klaim trial', 'error');
    showToast(d.message || ('Trial ' + d.hari + ' hari aktif!'), 'success');
    await whoami();
    await loadPaket();
  }

  // ── Alur bayar ─────────────────────────────────────────────────
  function bukaBayar(planId) {
    const p = paket.find((x) => x.id === planId);
    if (!p) return;
    bayar = { plan: p, order: null };
    document.getElementById('bayar-judul').textContent = 'Paket ' + p.name;
    document.getElementById('bayar-harga').textContent =
      rupiah(p.price) + ' untuk ' + p.days + ' hari · ' + p.slots + ' slot';
    document.getElementById('step-metode').style.display = '';
    document.getElementById('step-bayar').style.display = 'none';
    document.getElementById('bayar-overlay').classList.add('show');
  }

  function closeBayar() {
    document.getElementById('bayar-overlay').classList.remove('show');
    clearInterval(timerCek);
    timerCek = null;
  }

  function setStatus(pesan, state) {
    const el = document.getElementById('bayar-status');
    if (!el) return;
    el.textContent = pesan;
    el.dataset.state = state || 'pending';
  }

  // Unduh QR: coba blob biar nama file rapi, kalau CORS nolak ya buka tab baru.
  async function unduhQR() {
    const qr = document.getElementById('bayar-qr');
    if (!qr || !qr.src) return showToast('Gambar QR belum tersedia', 'error');
    const nama = 'qris-' + ((bayar && bayar.order) || 'invoice') + '.png';
    try {
      const res = await fetch(qr.src, { mode: 'cors' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = nama;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      showToast('QR berhasil diunduh', 'success');
    } catch {
      window.open(qr.src, '_blank', 'noopener');
    }
  }

  async function pilihMetode(method) {
    if (!bayar) return;
    const d = await api('/api/billing/checkout', {
      method: 'POST',
      body: JSON.stringify({ plan: bayar.plan.id, method })
    });
    if (!d?.ok) return showToast(d?.message || 'Gagal membuat tagihan', 'error');

    bayar.order = d.order_id;
    const manual = method === 'manual';
    document.getElementById('step-metode').style.display = 'none';
    document.getElementById('step-bayar').style.display = '';
    document.getElementById('bayar-judul2').textContent =
      manual ? 'Bayar via QRIS Manual' : 'Bayar via QRIS Otomatis';
    document.getElementById('bayar-kode').textContent = d.order_id;
    document.getElementById('bayar-paket').textContent =
      (d.plan_name || bayar.plan.name) + ' · ' + bayar.plan.days + ' hari';
    document.getElementById('bayar-nominal').textContent = d.amount_text || rupiah(d.amount);
    document.getElementById('bayar-metode').textContent =
      manual ? 'QRIS Manual (statis)' : 'QRIS Otomatis';
    setStatus('Menunggu pembayaran', 'pending');
    document.getElementById('bayar-info').textContent = (d.instruksi || []).join(' ');

    const qr = document.getElementById('bayar-qr');
    const qrWrap = qr.parentElement;
    const qrKosong = () => {
      qr.style.display = 'none';
      if (qrWrap.querySelector('.qr-fallback')) return;
      const s = document.createElement('div');
      s.className = 'qr-fallback';
      s.textContent = 'Gambar QRIS belum tersedia. Hubungi admin untuk pembayaran.';
      qrWrap.appendChild(s);
    };
    qr.onerror = qrKosong;
    qr.onload = () => {
      const f = qrWrap.querySelector('.qr-fallback');
      if (f) f.remove();
      qr.style.display = '';
    };
    if (d.qris_image) { qr.src = d.qris_image; qr.style.display = ''; }
    else qrKosong();

    // Status dipantau otomatis tiap 3 detik untuk dua metode sekaligus.
    // Server tetap yang jaga: jalur otomatis dibatasi 20 detik per order.
    mulaiCekBerkala();
  }

  function mulaiCekBerkala() {
    clearInterval(timerCek);
    let sisa = 400; // 400 x 3 detik = 20 menit, habis itu berhenti sendiri
    timerCek = setInterval(() => {
      if (document.hidden) return;
      if (--sisa <= 0) { clearInterval(timerCek); return; }
      cekStatus(true);
    }, 3000);
  }

  async function cekStatus(senyap) {
    if (!bayar?.order) return;
    const d = await api('/api/billing/orders/' + bayar.order + '/check', { method: 'POST' });
    if (!d?.ok) return senyap ? null : showToast(d?.message || 'Gagal cek status', 'error');

    if (d.status === 'paid') {
      clearInterval(timerCek);
      setStatus('Lunas - paket aktif', 'paid');
      showToast('Pembayaran diterima! Paket aktif.', 'success');
      closeBayar();
      await whoami();
      await loadPaket();
      return;
    }
    setStatus(d.message || labelStatus(d.status), d.status);
    if (!senyap) showToast(d.message || 'Belum ada pembayaran masuk.', 'info');
  }

  (async () => {
    try { await whoami(); } catch (e) { console.warn('whoami:', e); }
    try { await loadPaket(); } catch (e) { console.error('loadPaket:', e); }
  })();

  window.klaimTrial = klaimTrial;
  window.bukaBayar = bukaBayar;
  // Tombol X = cancel: pesanan ikut dibatalkan, polling berhenti.
  async function cancelBayar() {
    const orderId = bayar && bayar.order;
    if (orderId) {
      const d = await api('/api/billing/orders/' + encodeURIComponent(orderId) + '/cancel', { method: 'POST' });
      if (d && d.status === 'paid') showToast('Pesanan sudah lunas, paket tetap aktif', 'info');
      else if (d && d.ok) showToast('Pesanan dibatalkan', 'info');
      else showToast((d && d.message) || 'Gagal membatalkan pesanan', 'error');
    }
    closeBayar();
    if (bayar) bayar.order = null;
  }

  window.cancelBayar = cancelBayar;
  window.closeBayar = closeBayar;
  window.pilihMetode = pilihMetode;
  window.cekStatus = () => cekStatus(false);
  window.unduhQR = unduhQR;

  function labelStatus(s) {
    if (s === 'expired') return 'Kedaluwarsa';
    if (s === 'cancelled' || s === 'failed') return 'Dibatalkan';
    if (s === 'paid') return 'Lunas';
    return 'Menunggu pembayaran';
  }
})();
