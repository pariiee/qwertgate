'use strict';

/**
 * controllers/nodeController.js — kelola daftar node (server bot).
 *
 * Node = satu proses daemon (node/main.js) yang menjalankan bot. Panel cuma
 * menyimpan daftarnya di tabel `nodes`; status online dibaca langsung dari
 * hubSocket (koneksi websocket yang sedang aktif).
 *
 * Semua endpoint di sini super admin saja (lihat route di server.js).
 */

const { pool } = require('../config/database');
const hub = require('../engine/nodeHub/hubSocket');
const cfg = require('../config/multiNode');
const tt = require('../engine/nodeHub/tandaTangan');

const ID_VALID = /^[a-z0-9][a-z0-9_-]{1,63}$/;

/** URL publik panel, dipakai di perintah pasang node. */
function urlPanel(req) {
  const env = process.env.PANEL_URL || process.env.PUBLIC_URL;
  if (env) return String(env).replace(/\/+$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'botgenk.biz.id';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return proto + '://' + host;
}

function barisNode(row, hubAktif) {
  const h = hubAktif.get(row.id);
  // Node 'local' adalah panel ini sendiri — selalu online.
  const lokal = row.id === 'local';
  return {
    id: row.id,
    nama: row.nama,
    aktif: row.aktif === 1,
    versi: row.versi || null,
    berkunci: row.token_hash != null,
    dibuat: row.dibuat,
    terakhir_online: row.terakhir_online || null,
    jumlah_bot: Number(row.jumlah_bot || 0),
    bot_online: Number(row.bot_online || 0),
    online: lokal ? true : !!h,
    ip: lokal ? 'panel' : (h ? h.ip : null),
  };
}

async function daftar(req, res) {
  try {
    const [rows] = await pool.query(
      `SELECT n.*,
              (SELECT COUNT(*) FROM bots b WHERE b.node_id = n.id) AS jumlah_bot,
              (SELECT COUNT(*) FROM bots b WHERE b.node_id = n.id AND b.is_running = 1) AS bot_online
         FROM nodes n
        ORDER BY (n.id = 'local') DESC, n.nama ASC`
    );
    const hubAktif = new Map(hub.daftar().map((h) => [h.nodeId, h]));
    return res.json({ ok: true, nodes: rows.map((r) => barisNode(r, hubAktif)) });
  } catch (err) {
    console.error('[Node] daftar error:', err);
    return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server' });
  }
}

async function tambah(req, res) {
  try {
    const id = String((req.body && req.body.id) || '').trim().toLowerCase();
    const nama = String((req.body && req.body.nama) || '').trim();

    if (!ID_VALID.test(id)) {
      return res.status(400).json({ ok: false, message: 'ID node 2-64 karakter: huruf kecil, angka, tanda hubung, atau garis bawah' });
    }
    if (nama.length < 2 || nama.length > 100) {
      return res.status(400).json({ ok: false, message: 'Nama node 2-100 karakter' });
    }

    const [ada] = await pool.execute('SELECT id FROM nodes WHERE id = ?', [id]);
    if (ada.length) return res.status(409).json({ ok: false, message: 'ID node sudah dipakai' });

    await pool.execute('INSERT INTO nodes (id, nama, aktif) VALUES (?, ?, 1)', [id, nama]);
    return res.json({ ok: true, message: 'Node ditambahkan. Pakai ID ini sebagai NODE_ID di node.', id, nama });
  } catch (err) {
    console.error('[Node] tambah error:', err);
    return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server' });
  }
}

async function ubah(req, res) {
  try {
    const id = String(req.params.id || '').trim();
    const [rows] = await pool.execute('SELECT id FROM nodes WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ ok: false, message: 'Node tidak ditemukan' });

    const set = [];
    const nilai = [];
    const body = req.body || {};

    if (body.nama !== undefined) {
      const nama = String(body.nama).trim();
      if (nama.length < 2 || nama.length > 100) {
        return res.status(400).json({ ok: false, message: 'Nama node 2-100 karakter' });
      }
      set.push('nama = ?');
      nilai.push(nama);
    }

    if (body.aktif !== undefined) {
      const aktif = body.aktif === true || body.aktif === 1 || body.aktif === '1';
      if (!aktif && id === 'local') {
        return res.status(400).json({ ok: false, message: 'Node local (panel) tidak bisa dinonaktifkan' });
      }
      set.push('aktif = ?');
      nilai.push(aktif ? 1 : 0);
    }

    if (!set.length) return res.status(400).json({ ok: false, message: 'Tidak ada perubahan' });

    nilai.push(id);
    await pool.execute(`UPDATE nodes SET ${set.join(', ')} WHERE id = ?`, nilai);
    return res.json({ ok: true, message: 'Node diperbarui' });
  } catch (err) {
    console.error('[Node] ubah error:', err);
    return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server' });
  }
}

/**
 * GET /api/admin/nodes/:id/perintah
 * Menghitung NODE_KEY node ini dari NODE_TOKEN panel (HKDF) lalu menyusun
 * perintah pasang siap tempel. Kunci tidak pernah disimpan di DB.
 */
async function perintah(req, res) {
  try {
    const id = String(req.params.id || '').trim();
    const [rows] = await pool.execute('SELECT id, nama FROM nodes WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ ok: false, message: 'Node tidak ditemukan' });
    if (id === 'local') return res.status(400).json({ ok: false, message: 'Node local adalah panel itu sendiri' });

    if (!cfg.token || String(cfg.token).length < 16) {
      return res.status(400).json({
        ok: false,
        message: 'NODE_TOKEN belum diisi di .env panel (minimal 16 karakter). Isi dulu, lalu jalankan pm2 restart jadibot --update-env',
      });
    }

    const kunci = tt.kunciNode(cfg.token, id).toString('base64');
    const hubUrl = urlPanel(req);

    const teks = [
      '# Jalankan di VPS node (sekali saja), dari folder repo yang sudah di-clone:',
      'bash scripts/pasang-node.sh \\',
      '  --id ' + id + ' \\',
      "  --kunci '" + kunci + "' \\",
      '  --hub ' + hubUrl,
      '',
      '# Kalau mau manual, isinya sama dengan:',
      'export MULTI_NODE=1 PERAN=node NODE_ID=' + id + ' NODE_PORT=3101 HUB_URL=' + hubUrl,
      "export NODE_KEY='" + kunci + "'",
      'npm install && pm2 start node/main.js --name node-' + id + ' --update-env && pm2 save',
      '',
      '# Cek: pm2 logs node-' + id + '  → harus muncul "tersambung ke hub"',
    ].join('\n');

    return res.json({
      ok: true,
      id,
      nama: rows[0].nama,
      hubUrl,
      aktifPanel: !!cfg.aktif,
      perintah: teks,
    });
  } catch (err) {
    console.error('[Node] perintah error:', err);
    return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server' });
  }
}

/**
 * DELETE /api/admin/nodes/:id
 * Menolak kalau node masih online (matikan daemon dulu) atau masih memegang bot.
 */
async function hapus(req, res) {
  try {
    const id = String(req.params.id || '').trim();
    if (id === 'local') {
      return res.status(400).json({ ok: false, message: 'Node local tidak bisa dihapus' });
    }

    const [rows] = await pool.execute('SELECT id FROM nodes WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ ok: false, message: 'Node tidak ditemukan' });

    if (hub.daftar().some((h) => h.nodeId === id)) {
      return res.status(409).json({
        ok: false,
        message: 'Node masih online. Matikan daemonnya dulu: pm2 delete node-' + id + ' && pm2 save',
      });
    }

    const [dipakai] = await pool.execute('SELECT COUNT(*) AS n FROM bots WHERE node_id = ?', [id]);
    const jumlah = Number((dipakai[0] || {}).n || 0);
    if (jumlah > 0) {
      return res.status(409).json({
        ok: false,
        message: 'Node masih dipakai ' + jumlah + ' bot. Pindahkan atau hapus botnya dulu.',
      });
    }

    await pool.execute('DELETE FROM nodes WHERE id = ?', [id]);
    return res.json({ ok: true, message: 'Node dihapus' });
  } catch (err) {
    console.error('[Node] hapus error:', err);
    return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server' });
  }
}

module.exports = { daftar, tambah, ubah, perintah, hapus };
