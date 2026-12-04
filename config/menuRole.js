'use strict';

/**
 * config/menuRole.js — SATU sumber izin menu/halaman panel.
 *
 * SUPER_ONLY  : halaman /kountole/* yang hanya boleh dibuka ADMIN_ROLE (kawula).
 *               Dipakai server.js (guard navigasi halamanPrivat) dan dikirim ke
 *               browser lewat GET /js/menu-role.js untuk public/js/head.js.
 * BASE_ONLY   : sisanya, boleh untuk kawula dan kontul.
 *
 * Jangan menyalin daftar ini ke file lain — tambah/ubah di sini saja.
 */

const SUPER_ONLY = ['/kountole/users', '/kountole/orders', '/kountole/saldo', '/kountole/harga', '/kountole/nodes'];

// Daftar lengkap 8 route /kountole/* (dipakai untuk dokumentasi & validasi).
const BASE_ONLY = ['/kountole', '/kountole/bots', '/kountole/sistem', '/kountole/logs'];

module.exports = { SUPER_ONLY, BASE_ONLY };
