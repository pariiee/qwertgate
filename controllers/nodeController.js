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

const ID_VALID = /^[a-z0-9][a-z0-9_-]{1,63}$/;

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

module.exports = { daftar, tambah, ubah };
