/* public/js/grup.js — halaman manajemen ruang (grup WhatsApp) per bot. */
(function () {
  'use strict';

  const botId = location.pathname.split('/')[2];
  const API = '/api/bots/' + encodeURIComponent(botId) + '/groups';

  let daftar = [];
  let aktif = null;      // jid grup yang sedang dibuka
  let meta = null;
  let setting = {};
  let simpanTimer = null;
  let antrianSimpan = {};
  let sedangSimpan = false;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inisial = (nama) => (String(nama || '?').trim()[0] || '?').toUpperCase();

  function toast(pesan, err) {
    const t = $('toast');
    t.textContent = pesan;
    t.className = 'toast show' + (err ? ' err' : '');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => { t.className = 'toast'; }, 3200);
  }

  async function api(url, opsi) {
    const r = await fetch(url, Object.assign({ credentials: 'include', headers: { 'Content-Type': 'application/json' } }, opsi || {}));
    let j = null;
    try { j = await r.json(); } catch {}
    if (!r.ok || (j && j.ok === false)) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j || {};
  }

  /* ---------- header bot ---------- */
  async function muatBot() {
    try {
      const j = await api('/api/bots/' + encodeURIComponent(botId));
      const b = j.bot || j.data || j;
      const nama = b.bot_name || b.nama || ('Bot ' + botId);
      $('hdr-status').textContent = nama + (b.bot_number ? ' · ' + b.bot_number : '');
      const hidup = String(b.status || b.state || '').toLowerCase();
      $('hdr-dot').style.background = (hidup.indexOf('connect') >= 0 || hidup === 'online') ? '#22c55e' : '#f59e0b';
      $('hdr-dot').style.boxShadow = '0 0 0 3px rgba(34,197,94,.15)';
      document.title = 'Ruang ' + nama + ' — qwertygate';
      $('back-link').href = '/bot/' + encodeURIComponent(botId);
      $('btn-config').href = '/config/' + encodeURIComponent(botId);
    } catch {
      $('hdr-status').textContent = 'Bot ' + botId;
      $('back-link').href = '/bot/' + encodeURIComponent(botId);
      $('btn-config').href = '/config/' + encodeURIComponent(botId);
    }
  }

  /* ---------- daftar grup ---------- */
  function gambarDaftar() {
    const q = $('cari').value.trim().toLowerCase();
    const isi = daftar.filter((g) => !q || g.nama.toLowerCase().includes(q) || g.jid.includes(q));
    $('jml-grup').textContent = '(' + daftar.length + ')';
    if (!daftar.length) {
      $('daftar').innerHTML = '<div class="kosong">Belum ada ruang terdeteksi.<br>Kirim satu pesan di grup mana pun, lalu tekan ↻.</div>';
      return;
    }
    if (!isi.length) {
      $('daftar').innerHTML = '<div class="kosong">Tidak ada ruang yang cocok.</div>';
      return;
    }
    $('daftar').innerHTML = isi.map((g) =>
      '<div class="gitem' + (g.jid === aktif ? ' on' : '') + '" data-jid="' + esc(g.jid) + '">' +
        '<div class="gava">' + esc(inisial(g.nama)) + '</div>' +
        '<div class="gmeta"><b>' + esc(g.nama) + '</b><small>' + esc(g.jid.split('@')[0]) + '</small></div>' +
      '</div>'
    ).join('');
    $('daftar').querySelectorAll('.gitem').forEach((el) => {
      el.onclick = () => bukaGrup(el.dataset.jid);
    });
  }

  async function muatDaftar(refresh) {
    $('daftar').innerHTML = '<div class="loader">Memuat ruang…</div>';
    try {
      const j = await api(API + (refresh ? '?refresh=1' : ''));
      daftar = j.groups || [];
      gambarDaftar();
    } catch (e) {
      $('daftar').innerHTML = '<div class="kosong">Gagal memuat: ' + esc(e.message) + '</div>';
    }
  }

  /* ---------- detail grup ---------- */
  async function bukaGrup(jid) {
    aktif = jid;
    gambarDaftar();
    $('detail').innerHTML = '<div class="loader">Mengambil data ruang dari WhatsApp…</div>';
    try {
      const j = await api(API + '/' + encodeURIComponent(jid));
      meta = j.group;
      setting = j.setting || {};
      gambarDetail(j.requests || [], j.invite || null);
    } catch (e) {
      $('detail').innerHTML =
        '<div class="gcard-body"><div class="kosong">Gagal membuka ruang.<br>' + esc(e.message) +
        '<br><br><button class="btn btn-outline" onclick="location.reload()">Coba lagi</button></div></div>';
    }
  }

  function pilihan(nilai, opsi, terpilih) {
    return opsi.map((o) => '<option value="' + esc(o) + '"' + (String(nilai) === String(o) ? ' selected' : '') + '>' + esc(o) + '</option>').join('');
  }

  function gambarDetail(permintaan, invite) {
    const m = meta || {};
    const peserta = Array.isArray(m.peserta) ? m.peserta : [];
    const admin = peserta.filter((p) => p.peran !== 'member');
    const biasa = peserta.filter((p) => p.peran === 'member');
    const baca = m.batasKirim ? 'Hanya admin bisa kirim' : 'Semua anggota bisa kirim';

    $('detail').innerHTML =
      '<div class="gcard-head">' +
        '<div class="dhead">' +
          '<div class="dava">' + esc(inisial(m.nama)) + '</div>' +
          '<div>' +
            '<h2>' + esc(m.nama || '(tanpa nama)') + '</h2>' +
            '<div class="sub">' + esc(m.jid) + ' · ' + (m.jumlah || 0) + ' anggota · ' + esc(baca) + '</div>' +
            '<div class="dtags">' +
              '<span class="tag adm">bot ' + (peserta.some((p) => p.peran !== 'member') ? '' : '') + '</span>' +
              '<span class="tag">' + admin.length + ' admin</span>' +
              '<span class="tag">' + biasa.length + ' member</span>' +
              (m.dibuat ? '<span class="tag">dibuat ' + new Date(m.dibuat * 1000).toLocaleDateString('id-ID') + '</span>' : '') +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="dact">' +
          '<button class="btn btn-outline btn-sm" id="btn-undang">Salin link undangan</button>' +
          '<button class="btn btn-danger btn-sm" id="btn-keluar">Keluar ruang</button>' +
        '</div>' +
      '</div>' +
      '<div class="gcard-body">' +

        '<div class="sect"><h3>Nama & deskripsi</h3>' +
          '<label class="lbl2">Nama ruang</label>' +
          '<div class="flex-between" style="gap:8px">' +
            '<input class="inp" id="in-subjek" maxlength="100" value="' + esc(m.nama) + '" />' +
            '<button class="btn btn-sm" id="btn-subjek">Simpan</button>' +
          '</div>' +
          '<label class="lbl2">Deskripsi</label>' +
          '<textarea class="inp" id="in-desk" rows="2" maxlength="1000">' + esc(m.deskripsi) + '</textarea>' +
          '<div style="margin-top:7px;text-align:right"><button class="btn btn-sm" id="btn-desk">Simpan deskripsi</button></div>' +
        '</div>' +

        '<div class="sect"><h3>Buka / tutup ruang</h3>' +
          '<div class="row">' +
            '<div class="lbl"><b>Hanya admin yang bisa kirim pesan</b><small>Aktifkan saat ruang sedang "ditutup". WhatsApp langsung mengikuti.</small></div>' +
            '<label class="sw"><input type="checkbox" id="sw-tutup"' + (m.batasKirim ? ' checked' : '') + ' /><span></span></label>' +
          '</div>' +
        '</div>' +

        '<div class="sect"><h3>Notifikasi otomatis</h3>' +
          barisSwitch('sw-welcome', 'welcome_on', 'Pesan selamat datang', 'Dikirim ke anggota baru setelah join.') +
          '<textarea class="inp" id="in-welcome" rows="2" placeholder="Contoh: Selamat datang @nama di @grup 👋">' + esc(setting.welcome_msg || '') + '</textarea>' +
          barisSwitch('sw-bye', 'bye_on', 'Pesan perpisahan', 'Dikirim saat anggota keluar atau dikeluarkan.') +
          '<textarea class="inp" id="in-bye" rows="2" placeholder="Contoh: Sampai jumpa @nama 👋">' + esc(setting.bye_msg || '') + '</textarea>' +
          '<div class="muted" style="margin-top:6px">Variabel: @nama (nama pengirim), @grup (nama grup), @nomor.</div>' +
        '</div>' +

        '<div class="sect"><h3>Proteksi & pembatasan</h3>' +
          barisSwitch('sw-detect', 'detect', 'Deteksi kata kasar', 'Tegur otomatis saat kata terlarang muncul. Butuh daftar kata di plugin proteksi.') +
          barisSwitch('sw-autoacc', 'autoacc', 'Auto-approve join', 'Permintaan gabung disetujui otomatis (kalau grup mode persetujuan).') +
          barisSwitch('sw-document', 'document', 'Hanya dokumen', 'Batasi anggota mengirim dokumen saja?') +
          '<div class="row">' +
            '<div class="lbl"><b>Limit pesan harian</b><small>Kosongkan = tanpa batas. Isi angka 1–10000.</small></div>' +
            '<input class="inp" id="in-limit" style="width:100px" inputmode="numeric" value="' + esc(setting.limit_daily || '') + '" placeholder="∞" />' +
          '</div>' +
        '</div>' +

        '<div class="sect"><h3>Jam operasional</h3>' +
          '<div class="dua">' +
            '<div><label class="lbl2">Jam buka</label><input class="inp" id="in-open" type="time" value="' + esc(setting.open_time || '') + '" /></div>' +
            '<div><label class="lbl2">Jam tutup</label><input class="inp" id="in-close" type="time" value="' + esc(setting.close_time || '') + '" /></div>' +
          '</div>' +
          '<label class="lbl2">Pesan saat buka</label>' +
          '<input class="inp" id="in-openmsg" value="' + esc(setting.open_msg || '') + '" placeholder="Ruang dibuka, silakan mulai chat." />' +
          '<label class="lbl2">Pesan saat tutup</label>' +
          '<input class="inp" id="in-closemsg" value="' + esc(setting.close_msg || '') + '" placeholder="Ruang ditutup sampai besok." />' +
          '<div style="margin-top:9px;text-align:right"><button class="btn" id="btn-teks">Simpan teks & jadwal</button></div>' +
        '</div>' +

        (permintaan.length ?
        '<div class="sect"><h3>Permintaan gabung (' + permintaan.length + ')</h3>' +
          permintaan.map((p, i) =>
            '<div class="todo"><span style="flex:1">+' + esc(p.nomor || p.jid) + '</span>' +
            '<button class="btn btn-sm" data-setuju="' + i + '">Setujui</button>' +
            '<button class="btn btn-danger btn-sm" data-tolak="' + i + '">Tolak</button></div>'
          ).join('') +
        '</div>' : '') +

        '<div class="sect">' +
          '<div class="flex-between"><h3 style="margin:0">Anggota (' + peserta.length + ')</h3>' +
            '<div class="flex-between" style="gap:6px;flex:1;max-width:330px;justify-content:flex-end">' +
              '<input class="inp" id="in-tambah" placeholder="62812xxxx (pisah koma)" style="max-width:220px" inputmode="tel" />' +
              '<button class="btn btn-sm" id="btn-tambah">Tambah</button>' +
            '</div>' +
          '</div>' +
          '<div class="glist" id="daftar-anggota" style="max-height:330px;margin-top:8px">' + gambarAnggota(admin, biasa) + '</div>' +
        '</div>' +

        '<div class="sect muted">Aksi dijalankan oleh nomor bot. Kalau bot bukan admin grup, WhatsApp akan menolak dan alasannya muncul di sini.</div>' +
      '</div>';

    pasangAksi(permintaan, invite);
  }

  function barisSwitch(id, kunci, judul, ket) {
    return '<div class="row">' +
      '<div class="lbl"><b>' + esc(judul) + '</b><small>' + esc(ket) + '</small></div>' +
      '<label class="sw"><input type="checkbox" id="' + id + '"' + (Number(setting[kunci]) ? ' checked' : '') + ' /><span></span></label>' +
    '</div>';
  }

  function gambarAnggota(admin, biasa) {
    const satu = (p) =>
      '<div class="member">' +
        '<div class="gava" style="width:26px;height:26px;font-size:11px">' + esc(inisial(p.nama || p.nomor)) + '</div>' +
        '<div class="mn"><b>' + esc(p.nama || p.nomor) + '</b><small>+' + esc(p.nomor) + '</small></div>' +
        (p.peran !== 'member' ? '<span class="pill">' + esc(p.peran === 'superadmin' ? 'owner' : 'admin') + '</span>' : '') +
        '<div class="mact">' +
          (p.peran === 'member'
            ? '<button class="up" data-promote="' + esc(p.jid) + '">Jadikan admin</button>'
            : (p.peran === 'admin' ? '<button data-demote="' + esc(p.jid) + '">Cabut admin</button>' : '')) +
          (p.peran !== 'superadmin' ? '<button class="del" data-kick="' + esc(p.jid) + '">Keluarkan</button>' : '') +
        '</div>' +
      '</div>';
    return (admin.length ? '<div class="muted" style="padding:4px 0 2px">Admin</div>' + admin.map(satu).join('') : '') +
           (biasa.length ? '<div class="muted" style="padding:8px 0 2px">Anggota</div>' + biasa.map(satu).join('') : '');
  }

  /* ---------- aksi ---------- */
  function nomorDariJid(jid) { return String(jid || '').split('@')[0].split(':')[0]; }

  async function aksi(payload, opts) {
    const tombol = opts && opts.btn;
    if (tombol) tombol.disabled = true;
    try {
      const j = await api(API + '/' + encodeURIComponent(aktif) + '/aksi', { method: 'POST', body: JSON.stringify(payload) });
      if (payload.aksi === 'undang' && j.link) {
        try { await navigator.clipboard.writeText(j.link); toast('Link undangan disalin'); }
        catch { toast(j.link); }
      } else {
        toast((opts && opts.sukses) || 'Berhasil');
      }
      if (payload.aksi !== 'undang') setTimeout(() => aktif && bukaGrup(aktif), 700);
      return j;
    } catch (e) {
      toast(e.message, true);
    } finally {
      if (tombol) tombol.disabled = false;
    }
  }

  /* ---------- simpan setting ---------- */
  function antre(kunci, nilai) {
    antrianSimpan[kunci] = nilai;
    clearTimeout(simpanTimer);
    simpanTimer = setTimeout(() => flush(), 350);
  }

  async function flush() {
    if (sedangSimpan || !aktif || !Object.keys(antrianSimpan).length) return;
    sedangSimpan = true;
    const isi = antrianSimpan;
    antrianSimpan = {};
    try {
      await api(API + '/' + encodeURIComponent(aktif), { method: 'PATCH', body: JSON.stringify(isi) });
      Object.assign(setting, isi);
      toast('Setting disimpan');
    } catch (e) {
      toast('Gagal simpan: ' + e.message, true);
      Object.keys(isi).forEach((k) => { antrianSimpan[k] = isi[k]; });
    } finally {
      sedangSimpan = false;
      if (Object.keys(antrianSimpan).length) setTimeout(flush, 500);
    }
  }

  function pasangAksi(permintaan, invite) {
    const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

    on('sw-tutup', 'change', (e) => {
      aksi({ aksi: e.target.checked ? 'close' : 'open' }, { sukses: e.target.checked ? 'Ruang ditutup' : 'Ruang dibuka' });
    });

    ['sw-welcome:welcome_on', 'sw-bye:bye_on', 'sw-detect:detect', 'sw-autoacc:autoacc', 'sw-document:document'].forEach((pasangan) => {
      const [id, kunci] = pasangan.split(':');
      on(id, 'change', (e) => antre(kunci, e.target.checked ? 1 : 0));
    });

    on('btn-subjek', 'click', (e) => {
      const v = $('in-subjek').value.trim();
      if (!v) return toast('Nama ruang tidak boleh kosong', true);
      aksi({ aksi: 'subjek', subjek: v }, { btn: e.target, sukses: 'Nama ruang diganti' });
    });

    on('btn-desk', 'click', (e) => {
      aksi({ aksi: 'deskripsi', deskripsi: $('in-desk').value }, { btn: e.target, sukses: 'Deskripsi diganti' });
    });

    on('btn-undang', 'click', (e) => aksi({ aksi: 'undang' }, { btn: e.target }));

    on('btn-keluar', 'click', (e) => {
      if (!confirm('Bot keluar dari ruang "' + (meta.nama || '') + '"? Setting ruang ini akan dihapus dari panel.')) return;
      aksi({ aksi: 'keluar' }, { btn: e.target, sukses: 'Bot keluar dari ruang' });
      setTimeout(() => { aktif = null; meta = null; muatDaftar(); $('detail').innerHTML = '<div class="loader">Pilih ruang di sebelah kiri.</div>'; }, 1200);
    });

    on('btn-tambah', 'click', (e) => {
      const nomor = $('in-tambah').value.split(',').map((x) => x.trim()).filter(Boolean);
      if (!nomor.length) return toast('Isi nomor dulu', true);
      aksi({ aksi: 'tambah', peserta: nomor }, { btn: e.target, sukses: 'Permintaan tambah dikirim' });
    });

    on('btn-teks', 'click', (e) => {
      const isi = {
        welcome_msg: $('in-welcome').value,
        bye_msg: $('in-bye').value,
        open_time: $('in-open').value,
        close_time: $('in-close').value,
        open_msg: $('in-openmsg').value,
        close_msg: $('in-closemsg').value,
        limit_daily: $('in-limit').value,
      };
      const btn = e.target;
      btn.disabled = true;
      api(API + '/' + encodeURIComponent(aktif), { method: 'PATCH', body: JSON.stringify(isi) })
        .then(() => { Object.assign(setting, isi); toast('Teks & jadwal disimpan'); })
        .catch((err) => toast('Gagal simpan: ' + err.message, true))
        .finally(() => { btn.disabled = false; });
    });

    ['in-welcome', 'in-bye', 'in-openmsg', 'in-closemsg'].forEach((id) => {
      on(id, 'blur', () => {
        const map = { 'in-welcome': 'welcome_msg', 'in-bye': 'bye_msg', 'in-openmsg': 'open_msg', 'in-closemsg': 'close_msg' };
        antre(map[id], $(id).value);
      });
    });

    const body = $('detail');
    body.querySelectorAll('[data-promote]').forEach((b) => { b.onclick = () => aksi({ aksi: 'promote', peserta: [b.dataset.promote] }, { btn: b, sukses: 'Dijadikan admin' }); });
    body.querySelectorAll('[data-demote]').forEach((b) => { b.onclick = () => aksi({ aksi: 'demote', peserta: [b.dataset.demote] }, { btn: b, sukses: 'Admin dicabut' }); });
    body.querySelectorAll('[data-kick]').forEach((b) => {
      b.onclick = () => {
        if (!confirm('Keluarkan +' + nomorDariJid(b.dataset.kick) + ' dari ruang?')) return;
        aksi({ aksi: 'kick', peserta: [b.dataset.kick] }, { btn: b, sukses: 'Anggota dikeluarkan' });
      };
    });
    body.querySelectorAll('[data-setuju]').forEach((b) => {
      b.onclick = () => { const p = permintaan[Number(b.dataset.setuju)]; aksi({ aksi: 'setujui', peserta: [p.jid] }, { btn: b, sukses: 'Permintaan disetujui' }); };
    });
    body.querySelectorAll('[data-tolak]').forEach((b) => {
      b.onclick = () => { const p = permintaan[Number(b.dataset.tolak)]; aksi({ aksi: 'tolak', peserta: [p.jid] }, { btn: b, sukses: 'Permintaan ditolak' }); };
    });
  }

  /* ---------- init ---------- */
  $('cari').addEventListener('input', gambarDaftar);
  $('btn-refresh').addEventListener('click', () => muatDaftar(true));
  muatBot();
  muatDaftar(false);
})();
