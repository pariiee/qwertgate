# Klasifikasi operasi Store — Tahap 0e

Basis: `engine/store/local/index.js` + pemindaian `db.<domain>.<op>(` di `engine/` dan `plugins/`.

- Permukaan store: **122** operasi.
- Dipanggil node (engine/plugins): **112** operasi.
- Belum dipanggil siapa pun: **10** (ditandai "— belum dipanggil").

Kategori:

1. **PER-PESAN (hot path)** — harus cache/batch di node, tidak boleh RPC langsung.
2. **DIPICU USER (jarang)** — boleh RPC langsung.
3. **PANEL-SAJA** — tidak boleh pernah tersedia ke node (wallet, orders, billing, tabel `bots`, akun pemilik).
4. **MAINTENANCE** — hanya panel / daemon panel.
5. **BESAR** — perlu paginasi atau streaming.

| operasi | kategori | dipanggil dari | alasan |
|---|---|---|---|
| `db.bot.get` | PER-PESAN | engine/bridge.js,engine/whatsappEngine.js,plugins/whatsapp/05-owner.js | Konfigurasi bot dibaca tiap pesan; wajib cache, jangan RPC. |
| `db.bot.ringkas` | PANEL-SAJA | engine/ruangService.js | Ringkasan bot untuk halaman Ruang; panel saja. |
| `db.bot.kuotaInfo` | PANEL-SAJA | engine/kuota.js | Kuota paket; panel saja. |
| `db.bot.userId` | PANEL-SAJA | engine/kuota.js | Pemetaan ke akun; panel saja. |
| `db.bot.status` | MAINTENANCE | engine/watchdog.js | Baca status bot; maintenance. |
| `db.bot.ownerInfo` | PANEL-SAJA | engine/watchdog.js | Info pemilik; panel saja. |
| `db.bot.daftarOwnerNotif` | PANEL-SAJA | engine/notify.js | Penerima notifikasi; panel saja. |
| `db.bot.setStatus` | MAINTENANCE | engine/discordEngine.js,engine/telegramEngine.js,engine/whatsappEngine.js | Status koneksi bot; maintenance. |
| `db.bot.setRunning` | MAINTENANCE | engine/supervisor.js,engine/whatsappEngine.js | Penanda proses (watchdog); maintenance. |
| `db.bot.list` | PANEL-SAJA | — belum dipanggil | Daftar semua bot (tabel bots); panel saja. |
| `db.bot.untukBackup` | PANEL-SAJA | plugins/whatsapp/11-backup.js | Tabel bots; panel saja. |
| `db.bot.setPrefix` | PANEL-SAJA | engine/discordEngine.js | Tabel bots; panel saja. |
| `db.bot.setMainGroups` | PANEL-SAJA | engine/discordEngine.js,plugins/whatsapp/05-owner.js | Tabel bots; panel saja. |
| `db.bot.setBotNumber` | PANEL-SAJA | engine/telegramEngine.js | Tabel bots; panel saja. |
| `db.bot.setQris` | PANEL-SAJA | plugins/whatsapp/05-owner.js | Tabel bots; panel saja. |
| `db.bot.setIklanTerakhir` | PANEL-SAJA | engine/trialAd.js | Penanda iklan trial; panel saja. |
| `db.bot.tambahReceived` | PANEL-SAJA | engine/gatePaket.js | Counter pembayaran; panel saja. |
| `db.bot.daftarKedaluwarsa` | PANEL-SAJA | engine/gatePaket.js | Bot hampir kedaluwarsa (billing); panel saja. |
| `db.bot.daftarSupervisor` | PANEL-SAJA | engine/supervisor.js | Daftar supervisor; panel saja. |
| `db.bot.daftarIklanTrial` | PANEL-SAJA | engine/trialAd.js | Iklan trial (billing); panel saja. |
| `db.bot.ringkasanHealth` | PANEL-SAJA | engine/health.js | Health semua bot; panel saja. |
| `db.user.paketPemilik` | PANEL-SAJA | engine/gatePaket.js,engine/kuota.js | Paket/billing; panel saja (node terima hasil gate). |
| `db.user.get` | PANEL-SAJA | engine/kuota.js | Akun pemilik; node tidak pegang kredensial. |
| `db.user.phone` | PANEL-SAJA | engine/notify.js | Nomor pemilik; panel saja. |
| `db.user.email` | PANEL-SAJA | engine/email.js | Email pemilik; panel saja. |
| `db.kuota.tambahan` | PANEL-SAJA | engine/gatePaket.js | Kuota berbayar; panel saja. |
| `db.stats.tambah` | PER-PESAN | engine/discordEngine.js,engine/telegramEngine.js,engine/whatsappEngine.js | Counter tiap pesan; naikkan di memori, flush 10-30 dtk. |
| `db.logs.tambah` | PER-PESAN | engine/discordEngine.js,engine/telegramEngine.js,engine/whatsappEngine.js | Log tiap pesan; buffer lalu kirim batch. |
| `db.groupSettings.get` | PER-PESAN | engine/participan.js,engine/ruangService.js,engine/whatsappEngine.js,plugins/whatsapp/06-proteksi.js | Setting grup dibaca tiap pesan; cache + invalidasi saat .on/.off. |
| `db.groupSettings.pastikan` | DIPICU USER | engine/ruangService.js,plugins/whatsapp/05-owner.js,plugins/whatsapp/06-proteksi.js | Ubah setting grup; jarang. |
| `db.groupSettings.set` | DIPICU USER | engine/ruangService.js,plugins/whatsapp/05-owner.js,plugins/whatsapp/06-proteksi.js | Ubah setting grup; jarang. |
| `db.groupSettings.setPesan` | DIPICU USER | plugins/whatsapp/02-group.js | Ubah setting grup; jarang. |
| `db.groupSettings.hapusPesan` | DIPICU USER | plugins/whatsapp/02-group.js | Ubah setting grup; jarang. |
| `db.groupSettings.setJam` | DIPICU USER | plugins/whatsapp/02-group.js | Ubah setting grup; jarang. |
| `db.groupSettings.semuaId` | MAINTENANCE | engine/groupDirectory.js | Sinkronisasi daftar grup; maintenance. |
| `db.groupSettings.tandaiKeluarKecuali` | MAINTENANCE | engine/groupDirectory.js | Sinkronisasi daftar grup; maintenance panel. |
| `db.groupSettings.tandaiKeluarSemua` | MAINTENANCE | engine/groupDirectory.js | Tandai semua keluar saat bot mati total; maintenance. |
| `db.groupSettings.tandaiKeluar` | MAINTENANCE | engine/ruangService.js | Tandai satu grup keluar; maintenance. |
| `db.groupSettings.bersihkanKeluar` | MAINTENANCE | engine/groupDirectory.js | Purge soft-delete > 7 hari. HANYA panel. |
| `db.groupBan.tambah` | DIPICU USER | plugins/whatsapp/02-group.js | Ban/unban grup; jarang. |
| `db.groupBan.hapusSatu` | DIPICU USER | plugins/whatsapp/02-group.js | Ban/unban grup; jarang. |
| `db.groupBan.hapus` | MAINTENANCE | — belum dipanggil | Hapus semua ban grup. |
| `db.joinRequests.simpan` | MAINTENANCE | engine/groupDirectory.js | Simpan permintaan gabung. |
| `db.joinRequests.daftarChat` | MAINTENANCE | engine/groupDirectory.js | Daftar chat request. |
| `db.joinRequests.hapus` | MAINTENANCE | engine/groupDirectory.js | Hapus request. |
| `db.joinRequests.semua` | MAINTENANCE | engine/groupDirectory.js | Semua request untuk panel. |
| `db.sewa.get` | PER-PESAN | plugins/whatsapp/05-owner.js,plugins/whatsapp/06-proteksi.js | Cek sewa tiap pesan grup; cache TTL pendek. |
| `db.sewa.daftar` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah/panel sewa; jarang. |
| `db.sewa.ringkas` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah/panel sewa; jarang. |
| `db.sewa.berjalan` | MAINTENANCE | engine/sewaDaemon.js | Daemon sewa; hanya satu tempat (panel). |
| `db.sewa.semuaId` | MAINTENANCE | engine/groupDirectory.js | Peta JID->expired untuk daemon. |
| `db.sewa.pending` | MAINTENANCE | engine/whatsappEngine.js | Pindai pending saat bot tersambung. |
| `db.sewa.aktif` | PER-PESAN | engine/whatsappEngine.js | Cek sewa saat pesan masuk; cache seperti sewa.get. |
| `db.sewa.aktifkanPending` | MAINTENANCE | engine/whatsappEngine.js | Aktifkan pending saat bot masuk grup. |
| `db.sewa.setNama` | DIPICU USER | engine/whatsappEngine.js | Perintah/panel sewa; jarang. |
| `db.sewa.simpanPending` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah/panel sewa; jarang. |
| `db.sewa.aktivasi` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah/panel sewa; jarang. |
| `db.sewa.perpanjangHingga` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah/panel sewa; jarang. |
| `db.sewa.setExpired` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah/panel sewa; jarang. |
| `db.sewa.setWarned` | MAINTENANCE | engine/sewaDaemon.js | Daemon sewa: tandai sudah diperingatkan. |
| `db.sewa.hapus` | MAINTENANCE | engine/sewaDaemon.js,plugins/whatsapp/05-owner.js | Daemon sewa: hapus baris setelah keluar. |
| `db.sistem.ping` | MAINTENANCE | engine/health.js | Health check; ringan, boleh dari node. |
| `db.sistem.dumpBot` | BESAR | plugins/whatsapp/11-backup.js | Backup semua tabel bot: 1,06 MB / 178 ms (bot 4). Wajib streaming untuk bot besar. |
| `db.rpg.find` | PER-PESAN | plugins/whatsapp/03-fun-rpg.js,plugins/whatsapp/05-owner.js | Dibaca hampir tiap command; cache per-JID. |
| `db.rpg.terdaftar` | PER-PESAN | engine/whatsappEngine.js | Gate register tiap pesan; simpan sebagai flag di cache. |
| `db.rpg.premium` | PER-PESAN | engine/whatsappEngine.js | Cek premium tiap command; cache TTL 60 dtk. |
| `db.rpg.limit` | PER-PESAN | engine/whatsappEngine.js | Cek kuota tiap command; gabung dengan rpg.find di cache. |
| `db.rpg.pakaiLimit` | PER-PESAN | engine/whatsappEngine.js | Menulis tiap command; antri di node, kirim agregat. |
| `db.rpg.daftarPemilik` | BESAR | engine/whatsappEngine.js | Semua pemilik; paginasi. |
| `db.rpg.daftarUser` | BESAR | engine/whatsappEngine.js | Semua user bot; paginasi. |
| `db.rpg.pastikan` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.klaimBerkala` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.klaimBerEnergi` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.ubah` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js,plugins/whatsapp/05-owner.js | Command RPG; jarang. |
| `db.rpg.ubahMoney` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.transferMoney` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.transferLimit` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.hitungTransferHari` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.catatTransfer` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.kunci` | MAINTENANCE | — belum dipanggil | Helper transaksi internal modul rpg. |
| `db.rpg.transaksi` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.gajian` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.unreg` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.commit` | MAINTENANCE | — belum dipanggil | Commit transaksi internal. |
| `db.rpg.batal` | MAINTENANCE | — belum dipanggil | Rollback transaksi internal. |
| `db.rpg.topKaya` | BESAR | plugins/whatsapp/03-fun-rpg.js | Peringkat; batasi TOP N. |
| `db.rpg.topLevel` | BESAR | plugins/whatsapp/03-fun-rpg.js | Peringkat; batasi TOP N. |
| `db.rpg.topSaldo` | BESAR | plugins/whatsapp/03-fun-rpg.js | Peringkat; batasi TOP N. |
| `db.rpg.setName` | DIPICU USER | plugins/whatsapp/03-fun-rpg.js | Command RPG; jarang. |
| `db.rpg.cekNama` | DIPICU USER | — belum dipanggil | Command RPG; jarang. |
| `db.rpg.reset` | BESAR | — belum dipanggil | Reset massal member. |
| `db.rpg.tambah` | DIPICU USER | plugins/whatsapp/00-game.js,plugins/whatsapp/05-owner.js | Command RPG; jarang. |
| `db.rpg.ringkas` | DIPICU USER | plugins/whatsapp/01-info.js | Command RPG; jarang. |
| `db.rpg.profil` | DIPICU USER | plugins/whatsapp/01-info.js | Command RPG; jarang. |
| `db.rpg.ubahSemua` | BESAR | plugins/whatsapp/05-owner.js | Update massal seluruh member. |
| `db.rpg.daftarMember` | BESAR | plugins/whatsapp/05-owner.js | Bisa ribuan baris; paginasi. |
| `db.rpg.setLimit` | DIPICU USER | plugins/whatsapp/05-owner.js | Command RPG; jarang. |
| `db.rpg.setLimitBanyak` | BESAR | plugins/whatsapp/05-owner.js | Update massal per daftar. |
| `db.rpg.setLimitSemua` | BESAR | plugins/whatsapp/05-owner.js | Update massal: satu UPDATE, bukan loop. |
| `db.rpg.resetProfil` | BESAR | plugins/whatsapp/05-owner.js | Reset massal. |
| `db.rpg.topRank` | BESAR | plugins/whatsapp/05-owner.js | Peringkat; batasi TOP N. |
| `db.rpg.daftarPremiumExpired` | MAINTENANCE | plugins/whatsapp/05-owner.js | Sapu premium kedaluwarsa; maintenance. |
| `db.rpg.daftarPremium` | BESAR | — belum dipanggil | Daftar premium; batasi kolom + paginasi. |
| `db.blacklist.daftarJid` | PER-PESAN | plugins/whatsapp/05-owner.js | Cek blacklist tiap pesan; cache Set, invalidasi saat ubah. |
| `db.blacklist.daftar` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola blacklist; jarang. |
| `db.blacklist.tambah` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola blacklist; jarang. |
| `db.blacklist.hapus` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola blacklist; jarang. |
| `db.warn.muat` | PER-PESAN | plugins/whatsapp/05-owner.js | Dimuat proteksi tiap pesan; cache per grup. |
| `db.warn.naikkan` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah warn; jarang. |
| `db.warn.set` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah warn; jarang. |
| `db.warn.setLimit` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah warn; jarang. |
| `db.warn.hapus` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah warn; jarang. |
| `db.warn.hapusGrup` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah warn; jarang. |
| `db.warn.daftarGrup` | DIPICU USER | plugins/whatsapp/05-owner.js | Perintah warn; jarang. |
| `db.autoRespon.daftar` | PER-PESAN | plugins/whatsapp/05-owner.js | Auto-respon dicek tiap pesan; cache per bot. |
| `db.autoRespon.tambah` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola auto-respon; jarang. |
| `db.autoRespon.ubah` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola auto-respon; jarang. |
| `db.autoRespon.hapus` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola auto-respon; jarang. |
| `db.gudang.tambah` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola gudang; jarang. |
| `db.gudang.ubah` | DIPICU USER | plugins/whatsapp/05-owner.js | Kelola gudang; jarang. |
| `db.gudang.hapus` | DIPICU USER | — belum dipanggil | Kelola gudang; jarang. |
| `db.gudang.daftar` | DIPICU USER | — belum dipanggil | Kelola gudang; jarang. |

## Catatan tabrakan antar node (tabel dipakai bersama)

- `rpg_members` — satu baris per (bot_id, jid). Kalau dua node menulis member yang sama, pola baca-hitung-tulis bisa kehilangan update. Semua penulisan uang/limit wajib satu `UPDATE ... SET x = x ± ?` bersyarat. Diuji `scripts/uji-atomik.js`: 50 panggilan +1 dan 50 panggilan -1 paralel, nilai akhir tepat kembali ke awal, tidak ada update hilang.
- `stats` — `stats.tambah` dipanggil tiap pesan. Naikkan counter di memori node, kirim agregat tiap 10–30 detik; panel memakai `UPDATE stats SET n = n + ?` (atomik).
- `group_settings` — hot path baca. Cache per-JID di node + invalidasi saat `.on/.off`, `.setwelcome`, `.setopen`, `.setclose`.
- `bots` — panel menulis `is_running`, `status`, `bot_number`; node hanya menerima nilai itu saat handshake. Kalau node ikut menulis, ada dua sumber kebenaran.
- `bot_sewa` — daemon sewa hanya di satu tempat (panel), supaya peringatan tidak dobel dan `tandaiKeluar` tidak balapan.

## Temuan

1. `bot.*` dipanggil engine di jalur runtime (lihat tabel), bertentangan dengan aturan PANEL-SAJA. Di Tahap 1 konfigurasi bot harus dikirim sekali saat handshake lalu di-cache node, bukan dibaca ulang dari tabel `bots`.
2. 10 operasi permukaan belum dipanggil: `bot.list`, `groupBan.hapus`, `gudang.daftar`, `gudang.hapus`, `rpg.batal`, `rpg.cekNama`, `rpg.commit`, `rpg.daftarPremium`, `rpg.kunci`, `rpg.reset`. `rpg.kunci/commit/batal` helper transaksi internal (wajar); sisanya kandidat kode mati.
3. Operasi BESAR (`rpg.top*`, `rpg.daftar*`, `sistem.dumpBot`) belum punya batas atas eksplisit di pemanggilnya. Tambahkan `LIMIT`/paginasi sebelum pindah ke RPC.
