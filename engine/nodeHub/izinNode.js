'use strict';

/**
 * engine/nodeHub/izinNode.js — daftar operasi Store yang boleh dipanggil node.
 *
 * Sumber: docs/store-klasifikasi.md (Tahap 0e). Ini ALLOWLIST: op yang tidak
 * ada di sini ditolak 403, termasuk semua kategori PANEL-SAJA (wallet, orders,
 * billing, tabel bots, akun pemilik) dan op MAINTENANCE yang doc tandai HANYA
 * panel / helper transaksi in-process.
 *
 * Node hanya menjalankan engine + plugin, jadi yang diizinkan adalah operasi
 * yang memang dipanggil dari engine/ dan plugins/ (termasuk PER-PESAN dan
 * BESAR — antrean/cache/paginasi diurus di sisi node).
 */

const OP_STORE_DIIZINKAN = new Set([
  // PER-PESAN
  'bot.get',
  'stats.tambah',
  'logs.tambah',
  'groupSettings.get',
  'sewa.get',
  'sewa.aktif',
  'rpg.find',
  'rpg.terdaftar',
  'rpg.premium',
  'rpg.limit',
  'rpg.pakaiLimit',
  'blacklist.daftarJid',
  'warn.muat',
  'autoRespon.daftar',
  // MAINTENANCE
  'bot.status',
  'bot.setStatus',
  'bot.setRunning',
  'groupSettings.semuaId',
  'groupSettings.tandaiKeluarKecuali',
  'groupSettings.tandaiKeluarSemua',
  'groupSettings.tandaiKeluar',
  'groupBan.hapus',
  'joinRequests.simpan',
  'joinRequests.daftarChat',
  'joinRequests.hapus',
  'joinRequests.semua',
  'sewa.semuaId',
  'sewa.pending',
  'sewa.aktifkanPending',
  'sewa.setWarned',
  'sewa.hapus',
  'sistem.ping',
  'rpg.daftarPremiumExpired',
  // DIPICU USER
  'groupSettings.pastikan',
  'groupSettings.set',
  'groupSettings.setPesan',
  'groupSettings.hapusPesan',
  'groupSettings.setJam',
  'groupBan.tambah',
  'groupBan.hapusSatu',
  'sewa.daftar',
  'sewa.ringkas',
  'sewa.setNama',
  'sewa.simpanPending',
  'sewa.aktivasi',
  'sewa.perpanjangHingga',
  'sewa.setExpired',
  'rpg.pastikan',
  'rpg.klaimBerkala',
  'rpg.klaimBerEnergi',
  'rpg.ubah',
  'rpg.ubahMoney',
  'rpg.transferMoney',
  'rpg.transferLimit',
  'rpg.hitungTransferHari',
  'rpg.catatTransfer',
  'rpg.transaksi',
  'rpg.gajian',
  'rpg.unreg',
  'rpg.setName',
  'rpg.cekNama',
  'rpg.tambah',
  'rpg.ringkas',
  'rpg.profil',
  'rpg.setLimit',
  'blacklist.daftar',
  'blacklist.tambah',
  'blacklist.hapus',
  'warn.naikkan',
  'warn.set',
  'warn.setLimit',
  'warn.hapus',
  'warn.hapusGrup',
  'warn.daftarGrup',
  'autoRespon.tambah',
  'autoRespon.ubah',
  'autoRespon.hapus',
  'gudang.tambah',
  'gudang.ubah',
  'gudang.hapus',
  'gudang.daftar',
  // BESAR
  'sistem.dumpBot',
  'rpg.daftarPemilik',
  'rpg.daftarUser',
  'rpg.topKaya',
  'rpg.topLevel',
  'rpg.topSaldo',
  'rpg.reset',
  'rpg.ubahSemua',
  'rpg.daftarMember',
  'rpg.setLimitBanyak',
  'rpg.setLimitSemua',
  'rpg.resetProfil',
  'rpg.topRank',
  'rpg.daftarPremium',
]);

// Ditolak walau kategorinya MAINTENANCE — alasan dicatat supaya tidak
// 'diperbaiki' tanpa sengaja.
const OP_DITOLAK_KHUSUS = new Map([
  ['groupSettings.bersihkanKeluar', 'purge soft-delete, doc menandai HANYA panel'],
  ['sewa.berjalan', 'daemon sewa hanya di panel (hindari peringatan dobel)'],
  ['rpg.kunci', 'helper transaksi in-process, tidak bermakna lewat RPC'],
  ['rpg.commit', 'helper transaksi in-process'],
  ['rpg.batal', 'helper transaksi in-process'],
]);

// PANEL-SAJA: disebut terpisah supaya penolakannya bisa dibedakan di log/tes.
const OP_PANEL_SAJA = new Set([
  'bot.ringkas',
  'bot.kuotaInfo',
  'bot.userId',
  'bot.ownerInfo',
  'bot.daftarOwnerNotif',
  'bot.list',
  'bot.untukBackup',
  'bot.setPrefix',
  'bot.setMainGroups',
  'bot.setBotNumber',
  'bot.setQris',
  'bot.setIklanTerakhir',
  'bot.tambahReceived',
  'bot.daftarKedaluwarsa',
  'bot.daftarSupervisor',
  'bot.daftarIklanTrial',
  'bot.ringkasanHealth',
  'user.paketPemilik',
  'user.get',
  'user.phone',
  'user.email',
  'kuota.tambahan',
]);

function cekIzinStore(domain, op) {
  const kunci = String(domain || '') + '.' + String(op || '');
  if (!domain || !op) return { boleh: false, status: 400, alasan: 'domain dan op wajib diisi' };
  if (OP_PANEL_SAJA.has(kunci)) return { boleh: false, status: 403, alasan: 'Operasi panel-saja tidak boleh lewat RPC: ' + kunci };
  if (OP_DITOLAK_KHUSUS.has(kunci)) return { boleh: false, status: 403, alasan: 'Operasi tidak diizinkan untuk node (' + OP_DITOLAK_KHUSUS.get(kunci) + '): ' + kunci };
  if (!OP_STORE_DIIZINKAN.has(kunci)) return { boleh: false, status: 403, alasan: 'Operasi tidak ada di allowlist node: ' + kunci };
  return { boleh: true };
}

module.exports = { OP_STORE_DIIZINKAN, OP_PANEL_SAJA, OP_DITOLAK_KHUSUS, cekIzinStore };
