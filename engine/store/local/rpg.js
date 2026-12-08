'use strict';

/**
 * engine/store/local/rpg.js — operasi bernama untuk tabel RPG di LocalStore.
 *
 * Aturan yang dipertahankan dari kode lama:
 *  - Semua perubahan uang/limit yang bisa balapan HARUS satu UPDATE bersyarat
 *    atau satu transaksi dengan `FOR UPDATE`.
 *  - `klaim*` mengembalikan true hanya kalau request ini yang menang.
 *  - Nilai `xp`/`level` selalu absolut (hasil hitungan JS), tidak pernah `+`.
 */

const crypto = require('crypto');
const { pool } = require('../../../config/database');

const KOLOM_RPG = new Set([
  'name', 'level', 'xp', 'money', 'bank_money', 'lim', 'healt', 'job', 'jobexp',
  'hewan_json', 'registered', 'premium', 'premium_expired', 'serial',
  'last_claim', 'last_daily', 'last_hourly', 'last_weekly', 'last_dailymisi',
  'last_kerja', 'last_gajian', 'last_mancing', 'last_berburu', 'last_dungeon',
  'last_adventure', 'last_koboy', 'last_airdrop', 'last_maling', 'last_bertarung',
  'energi', 'last_energi', 'bank', 'koin', 'sword', 'armor',
]);

const KOLOM_ANGKA = new Set(['money', 'lim', 'bank_money', 'healt', 'energi']);

function serialDari(botId, jid) {
  return crypto.createHash('md5').update(`${botId}:${jid}`).digest('hex');
}

function cekKolom(daftar) {
  for (const k of Object.keys(daftar)) {
    if (!KOLOM_RPG.has(k)) throw new Error(`rpg_members.${k} tidak boleh ditulis lewat store`);
  }
}

function potonganSet(tambah, absolut, tambahanAwal = []) {
  const set = [];
  const nilai = [...tambahanAwal];
  for (const [k, v] of Object.entries(tambah)) {
    if (!KOLOM_ANGKA.has(k)) throw new Error(`rpg: '${k}' bukan kolom angka`);
    set.push(`\`${k}\` = \`${k}\` + ?`);
    nilai.push(Number(v) || 0);
  }
  cekKolom(absolut);
  for (const [k, v] of Object.entries(absolut)) {
    set.push(`\`${k}\` = ?`);
    nilai.push(v);
  }
  return { set, nilai };
}

const rpg = {
  /** Baris penuh, tanpa auto-create. */
  async find(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT * FROM rpg_members WHERE bot_id = ? AND jid = ? LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  async terdaftar(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT registered FROM rpg_members WHERE bot_id = ? AND jid = ? LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  async premium(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT premium, premium_expired FROM rpg_members WHERE bot_id = ? AND jid = ? LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  /**
   * Status premium banyak JID sekaligus (halaman Ruang).
   * Hasil: Map<jid, { premium, expired }>.
   */
  async petaPremium(botId, jids) {
    const list = [...new Set((Array.isArray(jids) ? jids : []).map(String).filter(Boolean))];
    const peta = new Map();
    if (!list.length) return peta;
    const [rows] = await pool.query(
      'SELECT jid, premium, premium_expired FROM rpg_members WHERE bot_id = ? AND jid IN (?)',
      [botId, list]
    );
    for (const row of rows) {
      peta.set(String(row.jid), {
        premium: Number(row.premium) === 1,
        expired: row.premium_expired ? new Date(row.premium_expired).getTime() : null,
      });
    }
    return peta;
  },

  /**
   * Set/cabut premium langsung dari panel. Tidak mensyaratkan member sudah
   * terdaftar: baris dibuat kalau belum ada (kolom lain ikut default tabel).
   */
  async setPremium(botId, jid, premium, expired) {
    await pool.execute(
      `INSERT INTO rpg_members (bot_id, jid, premium, premium_expired, serial)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE premium = VALUES(premium), premium_expired = VALUES(premium_expired)`,
      [botId, jid, premium ? 1 : 0, expired || null, serialDari(botId, jid)]
    );
  },

  /** Limit harian member yang sudah terdaftar. */
  async limit(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT lim FROM rpg_members WHERE bot_id = ? AND jid = ? AND registered = 1 LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  /** Potong 1 limit per pesan (bukan transaksi: cukup satu UPDATE). */
  async pakaiLimit(botId, jid) {
    await pool.execute(
      'UPDATE rpg_members SET lim = lim - 1 WHERE bot_id = ? AND jid = ? AND registered = 1',
      [botId, jid]
    );
  },

  /**
   * Reset limit harian semua member terdaftar ke limit paket botnya.
   * Satu UPDATE untuk semua bot supaya jam reset tidak jadi N query.
   * Owner/premium tidak terpengaruh: gerbang limit melewati mereka.
   */
  async resetLimitHarian(defLimit) {
    const [r] = await pool.execute(
      `UPDATE rpg_members m
         JOIN bots b ON b.id = m.bot_id
          SET m.lim = COALESCE(NULLIF(b.daily_limit, 0), ?)
        WHERE m.registered = 1`,
      [defLimit]
    );
    return r.affectedRows;
  },

  /**
   * Auto-daftar pemilik bot: nama DITIMPA dan progres direset.
   */
  async daftarPemilik(botId, jid, nama, lim) {
    await pool.execute(
      `INSERT INTO rpg_members (bot_id, jid, name, registered, level, xp, money, lim, healt)
       VALUES (?, ?, ?, 1, 1, 0, 0, ?, 100)
       ON DUPLICATE KEY UPDATE name = VALUES(name), registered = 1, level = 1, xp = 0, money = 0, lim = ?, healt = 100`,
      [botId, jid, nama, lim, lim]
    );
  },

  /** Auto-daftar user biasa: nama lama dipertahankan kalau sudah ada. */
  async daftarUser(botId, jid, nama, lim) {
    await pool.execute(
      `INSERT INTO rpg_members (bot_id, jid, name, registered, level, xp, money, lim, healt)
       VALUES (?, ?, ?, 1, 1, 0, 0, ?, 100)
       ON DUPLICATE KEY UPDATE name = IF(name IS NULL, VALUES(name), name), registered = 1`,
      [botId, jid, nama, lim]
    );
  },

  /** Pastikan baris ada (dipakai helper RPG sebelum baca/tulis). */
  async pastikan(botId, jid, nama) {
    await pool.execute(
      `INSERT INTO rpg_members (bot_id, jid, name, serial)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = IF(name IS NULL, VALUES(name), name)`,
      [botId, jid, nama || null, serialDari(botId, jid)]
    );
  },

  /**
   * Klaim ber-cooldown: satu UPDATE dengan syarat waktu di WHERE.
   * true = request ini yang menang.
   */
  async klaimBerkala(botId, jid, { kolomWaktu, ambangMs, tambah = {}, absolut = {} }) {
    if (!KOLOM_RPG.has(kolomWaktu)) throw new Error(`rpg: kolom waktu ${kolomWaktu} tidak dikenal`);
    const { set, nilai } = potonganSet(tambah, absolut);
    const batas = new Date(Date.now() - ambangMs);
    const [res] = await pool.execute(
      `UPDATE rpg_members SET \`${kolomWaktu}\` = NOW()${set.length ? ', ' + set.join(', ') : ''}
        WHERE bot_id = ? AND jid = ?
          AND (\`${kolomWaktu}\` IS NULL OR \`${kolomWaktu}\` <= ?)`,
      [...nilai, botId, jid, batas]
    );
    return res.affectedRows === 1;
  },

  /**
   * Klaim ber-cooldown sekaligus memotong energi dalam satu UPDATE.
   * `energiMaks` dipakai untuk memperlakukan energi NULL sebagai penuh.
   */
  async klaimBerEnergi(botId, jid, {
    kolomWaktu, ambangMs, biayaEnergi = 0, energiMaks, energiBaru, tambah = {}, absolut = {},
  }) {
    if (!KOLOM_RPG.has(kolomWaktu)) throw new Error(`rpg: kolom waktu ${kolomWaktu} tidak dikenal`);
    const awal = [];
    const setEnergi = [];
    if (biayaEnergi > 0) {
      setEnergi.push('`energi` = ?', '`last_energi` = NOW()');
      awal.push(energiBaru);
    }
    const { set, nilai } = potonganSet(tambah, absolut, awal);
    const semuaSet = [`\`${kolomWaktu}\` = NOW()`, ...setEnergi, ...set];
    const syaratEnergi = biayaEnergi > 0
      ? ' AND COALESCE(`energi`, ' + Number(energiMaks) + ') >= ' + Number(biayaEnergi)
      : '';
    const batas = new Date(Date.now() - ambangMs);
    const [res] = await pool.execute(
      `UPDATE rpg_members SET ${semuaSet.join(', ')}
        WHERE bot_id = ? AND jid = ?
          AND (\`${kolomWaktu}\` IS NULL OR \`${kolomWaktu}\` <= ?)${syaratEnergi}`,
      [...nilai, botId, jid, batas]
    );
    return res.affectedRows === 1;
  },

  /**
   * Ubah kolom dari whitelist.
   *   fields        → nilai absolut, mis. { level: 5 }
   *   opsi.tambah   → delta atomik di SQL, mis. { money: 1, xp: -25 }
   * Delta dibaca-ditambah di dalam UPDATE (`kolom = kolom + ?`) supaya dua
   * penulisan paralel tidak saling menimpa (lost update).
   */
  async ubah(botId, jid, fields = {}, opsi = {}) {
    const keys = Object.keys(fields);
    const tambah = opsi.tambah && typeof opsi.tambah === 'object' ? opsi.tambah : {};
    const kunciTambah = Object.keys(tambah);
    if (!keys.length && !kunciTambah.length) return;
    cekKolom({ ...fields, ...tambah });
    const bagian = [
      ...keys.map((k) => `\`${k}\` = ?`),
      ...kunciTambah.map((k) => `\`${k}\` = COALESCE(\`${k}\`, 0) + ?`),
    ];
    const nilai = [...keys.map((k) => fields[k]), ...kunciTambah.map((k) => Number(tambah[k]) || 0)];
    const [res] = await pool.execute(
      `UPDATE rpg_members SET ${bagian.join(', ')} WHERE bot_id = ? AND jid = ?`,
      [...nilai, botId, jid]
    );
    return res;
  },

  /**
   * Ubah saldo uang secara atomik. `elta` negatif = potong.
   * { ok:false, reason:'not_found'|'insufficient' }
   */
  async ubahMoney(botId, jid, delta) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute(
        'SELECT money FROM rpg_members WHERE bot_id = ? AND jid = ? FOR UPDATE',
        [botId, jid]
      );
      if (!rows[0]) {
        await conn.rollback();
        return { ok: false, reason: 'not_found' };
      }
      const next = (Number(rows[0].money) || 0) + delta;
      if (next < 0) {
        await conn.rollback();
        return { ok: false, reason: 'insufficient' };
      }
      await conn.execute(
        'UPDATE rpg_members SET money = ? WHERE bot_id = ? AND jid = ?',
        [next, botId, jid]
      );
      await conn.commit();
      return { ok: true, money: next };
    } catch (e) {
      try { await conn.rollback(); } catch { /* diam */ }
      throw e;
    } finally {
      conn.release();
    }
  },

  /**
   * beliPaket(botId, jid, { harga = 0, tambah = {}, absolut = {} })
   * — Satu UPDATE bersyarat: potong uang HANYA JIKA saldo cukup, sekaligus
   *   menambah (`tambah`) / menimpa (`absolut`) kolom lain. Guard `money >= harga`
   *   ada di WHERE, jadi dua request paralel tidak bisa menghabiskan uang sama.
   * return true = berhasil; false = uang kurang / baris tidak ada.
   */
  async beliPaket(botId, jid, { harga = 0, tambah = {}, absolut = {} }) {
    const h = Number(harga) || 0;
    cekKolom({ ...tambah, ...absolut });
    const setBag = ['`money` = `money` - ?'];
    const nilai = [h];
    for (const k of Object.keys(tambah)) {
      if (k === 'money') continue;
      setBag.push(`\`${k}\` = COALESCE(\`${k}\`, 0) + ?`);
      nilai.push(Number(tambah[k]) || 0);
    }
    for (const k of Object.keys(absolut)) {
      if (k === 'money') continue;
      setBag.push(`\`${k}\` = ?`);
      nilai.push(absolut[k]);
    }
    const [res] = await pool.execute(
      `UPDATE rpg_members SET ${setBag.join(', ')} WHERE bot_id = ? AND jid = ? AND money >= ?`,
      [...nilai, botId, jid, h]
    );
    return res.affectedRows === 1;
  },

  /**
   * Pindah uang antara dua akun dalam satu transaksi (kunci urut JID).
   * `potong` = yang didebit pengirim; `nominal` = yang diterima penerima.
   */
  async transferMoney(botId, pengirim, penerima, nominal, potong = nominal) {
    if (nominal <= 0) throw new Error('nominal harus > 0');
    if (potong < nominal) throw new Error('potong tidak boleh < nominal');
    const [a, b] = [pengirim, penerima].sort();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute(
        'SELECT jid, money FROM rpg_members WHERE bot_id = ? AND jid IN (?, ?) ORDER BY jid FOR UPDATE',
        [botId, a, b]
      );
      const byJid = Object.fromEntries(rows.map((r) => [r.jid, Number(r.money) || 0]));
      const dari = byJid[pengirim];
      const ke = byJid[penerima];
      if (dari == null) { await conn.rollback(); return { ok: false, reason: 'sender_not_found' }; }
      if (ke == null) { await conn.rollback(); return { ok: false, reason: 'target_not_found' }; }
      if (dari < potong) { await conn.rollback(); return { ok: false, reason: 'insufficient' }; }
      await conn.execute(
        'UPDATE rpg_members SET money = ? WHERE bot_id = ? AND jid = ?',
        [dari - potong, botId, pengirim]
      );
      await conn.execute(
        'UPDATE rpg_members SET money = ? WHERE bot_id = ? AND jid = ?',
        [ke + nominal, botId, penerima]
      );
      await conn.commit();
      return { ok: true, dariBaru: dari - potong, keBaru: ke + nominal };
    } catch (e) {
      try { await conn.rollback(); } catch { /* diam */ }
      throw e;
    } finally {
      conn.release();
    }
  },

  /** Pindah limit antar member, satu transaksi (kunci urut JID). */
  async transferLimit(botId, pengirim, penerima, nominal) {
    if (nominal <= 0) throw new Error('nominal harus > 0');
    const [a, b] = [pengirim, penerima].sort();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute(
        'SELECT jid, lim FROM rpg_members WHERE bot_id = ? AND jid IN (?, ?) ORDER BY jid FOR UPDATE',
        [botId, a, b]
      );
      const byJid = Object.fromEntries(rows.map((r) => [r.jid, Number(r.lim) || 0]));
      const dari = byJid[pengirim];
      const ke = byJid[penerima];
      if (dari == null) { await conn.rollback(); return { ok: false, reason: 'sender_not_found' }; }
      if (ke == null) { await conn.rollback(); return { ok: false, reason: 'target_not_found' }; }
      if (dari < nominal) { await conn.rollback(); return { ok: false, reason: 'insufficient' }; }
      await conn.execute(
        'UPDATE rpg_members SET lim = ? WHERE bot_id = ? AND jid = ?',
        [dari - nominal, botId, pengirim]
      );
      await conn.execute(
        'UPDATE rpg_members SET lim = ? WHERE bot_id = ? AND jid = ?',
        [ke + nominal, botId, penerima]
      );
      await conn.commit();
      return { ok: true, dariBaru: dari - nominal, keBaru: ke + nominal };
    } catch (e) {
      try { await conn.rollback(); } catch { /* diam */ }
      throw e;
    } finally {
      conn.release();
    }
  },

  /** Jumlah transfer yang sudah dilakukan pengirim pada `hari` (YYYY-MM-DD). */
  async hitungTransferHari(botId, jid, hari) {
    const [rows] = await pool.execute(
      'SELECT COUNT(*) AS n FROM rpg_transfers WHERE bot_id = ? AND from_jid = ? AND hari = ?',
      [botId, jid, hari]
    );
    return Number(rows[0] && rows[0].n) || 0;
  },

  async catatTransfer(botId, dari, ke, nominal, diterima, pajak, hari) {
    await pool.execute(
      'INSERT INTO rpg_transfers (bot_id, from_jid, to_jid, nominal, diterima, pajak, hari) VALUES (?,?,?,?,?,?,?)',
      [botId, dari, ke, nominal, diterima, pajak, hari]
    );
  },

  /** Kunci baris (FOR UPDATE) lalu kembalikan isinya — dipakai berburu/dungeon. */
  async kunci(botId, jid, kolom) {
    const daftar = kolom.split(',').map((s) => s.trim());
    for (const k of daftar) {
      if (!KOLOM_RPG.has(k)) throw new Error(`rpg: kolom ${k} tidak boleh dibaca lewat kunci()`);
    }
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute(
        `SELECT ${daftar.join(', ')} FROM rpg_members WHERE bot_id = ? AND jid = ? FOR UPDATE`,
        [botId, jid]
      );
      if (!rows[0]) {
        await conn.rollback();
        conn.release();
        return { ok: false, row: undefined };
      }
      return { ok: true, row: rows[0], conn };
    } catch (e) {
      try { await conn.rollback(); } catch { /* diam */ }
      conn.release();
      throw e;
    }
  },

  /**
   * Jalankan fn(row, tx) di dalam transaksi dengan baris terkunci (FOR UPDATE).
   * `tx.tambah(obj)` = kolom + ?, `tx.set(obj)` = kolom = ?, `tx.sekarang(...kolom)`
   * = kolom = NOW(). Commit otomatis kalau fn selesai, rollback kalau melempar.
   */
  async transaksi(botId, jid, kolom, fn) {
    const k = await this.kunci(botId, jid, kolom);
    if (!k.ok) return { ok: false, row: undefined };
    const { conn } = k;
    const jalankan = async (set, nilai) => {
      await conn.execute(
        `UPDATE rpg_members SET ${set.join(', ')} WHERE bot_id = ? AND jid = ?`,
        [...nilai, botId, jid]
      );
    };
    const tx = {
      tambah: async (obj) => { const r = potonganSet(obj, {}); return jalankan(r.set, r.nilai); },
      set: async (obj) => { const r = potonganSet({}, obj); return jalankan(r.set, r.nilai); },
      sekarang: async (...daftar) => {
        for (const k2 of daftar) {
          if (!KOLOM_RPG.has(k2)) throw new Error(`rpg: kolom ${k2} tidak boleh ditulis`);
        }
        return jalankan(daftar.map((k2) => `\`${k2}\` = NOW()`), []);
      },
    };
    try {
      const hasil = await fn(k.row, tx);
      await this.commit(conn);
      return { ok: true, hasil };
    } catch (e) {
      await this.batal(conn);
      throw e;
    }
  },

  /** Ambil gaji harian: money + ?, jobexp naik (maks 500), cooldown di WHERE. */
  async gajian(botId, jid, gaji, batas) {
    const [res] = await pool.execute(
      `UPDATE rpg_members
          SET money = money + ?, jobexp = LEAST(500, COALESCE(jobexp, 0) + 1), last_gajian = NOW()
        WHERE bot_id = ? AND jid = ?
          AND (last_gajian IS NULL OR last_gajian <= ?)`,
      [gaji, botId, jid, batas]
    );
    return res;
  },

  /** Hapus akun RPG satu member (`.unreg`): nama & status kembali kosong. */
  async unreg(botId, jid) {
    await pool.execute(
      `UPDATE rpg_members SET
        name = NULL, registered = 0,
        level = 0, xp = 0, money = 0, lim = 0, healt = 0,
        job = 'Pengangguran',
        last_daily = NULL, last_kerja = 0, last_hourly = 0, last_weekly = 0,
        last_dailymisi = 0, last_adventure = 0, last_koboy = 0,
        last_airdrop = 0, last_maling = 0
      WHERE bot_id = ? AND jid = ?`,
      [botId, jid]
    );
  },

  async commit(conn) {
    try { await conn.commit(); } finally { conn.release(); }
  },

  async batal(conn) {
    try { await conn.rollback(); } catch { /* diam */ } finally { conn.release(); }
  },

  async topKaya(botId) {
    const [rows] = await pool.execute(
      'SELECT jid, name, money FROM rpg_members WHERE bot_id = ? ORDER BY money DESC LIMIT 10',
      [botId]
    );
    return rows;
  },

  async topLevel(botId) {
    const [rows] = await pool.execute(
      'SELECT name, level, xp FROM rpg_members WHERE bot_id = ? ORDER BY level DESC, xp DESC LIMIT 10',
      [botId]
    );
    return rows;
  },

  async topSaldo(botId) {
    const [rows] = await pool.execute(
      'SELECT name, money, bank_money FROM rpg_members WHERE bot_id = ? ORDER BY (money + bank_money) DESC LIMIT 10',
      [botId]
    );
    return rows;
  },

  async setName(botId, jid, nama) {
    await pool.execute(
      'UPDATE rpg_members SET name = ? WHERE bot_id = ? AND jid = ?',
      [nama, botId, jid]
    );
  },

  async cekNama(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT name, registered FROM rpg_members WHERE bot_id = ? AND jid = ? LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  /** Reset total satu akun (`.resetuser`). */
  async reset(botId, jid) {
    await pool.execute(
      `UPDATE rpg_members SET name = NULL, registered = 0, level = 0, xp = 0, money = 0, lim = 0, healt = 0,
              job = 'Pengangguran', last_daily = NULL, last_kerja = 0, last_hourly = 0, last_weekly = 0,
              last_dailymisi = 0, last_adventure = 0, last_koboy = 0, last_airdrop = 0, last_maling = 0
        WHERE bot_id = ? AND jid = ?`,
      [botId, jid]
    );
  },

  /**
   * Tambah/kurangi nilai kolom angka secara atomik (`field = field + delta`).
   * `terdaftarSaja` meniru kondisi `AND registered = 1` di kode lama.
   */
  async tambah(botId, jid, tambah, opsi = {}) {
    const keys = Object.keys(tambah);
    if (!keys.length) return;
    const { set, nilai } = potonganSet(tambah, {});
    const syarat = opsi.terdaftarSaja ? ' AND registered = 1' : '';
    await pool.execute(
      `UPDATE rpg_members SET ${set.join(', ')} WHERE bot_id = ? AND jid = ?${syarat}`,
      [...nilai, botId, jid]
    );
  },

  /** Nama + limit apa pun status pendaftarannya (dipakai menu utama). */
  async ringkas(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT name, lim FROM rpg_members WHERE bot_id = ? AND jid = ? LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  /** Baris ringkas untuk menu (hanya member terdaftar). */
  async profil(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT name, lim, premium FROM rpg_members WHERE bot_id = ? AND jid = ? AND registered = 1 LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  /**
   * Ubah banyak baris sekaligus untuk satu bot (`= ?`, bukan `+`).
   * Dipakai perintah owner seperti reset limit / reset semua member.
   */
  async ubahSemua(botId, fields, opsi = {}) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    cekKolom(fields);
    const set = keys.map((k) => `\`${k}\` = ?`).join(', ');
    const syarat = opsi.terdaftarSaja ? ' AND registered = 1' : '';
    const [res] = await pool.execute(
      `UPDATE rpg_members SET ${set} WHERE bot_id = ?${syarat}`,
      [...keys.map((k) => fields[k]), botId]
    );
    return res;
  },

  /** Semua member terdaftar (nama, jid, status premium) — `.listpremium`, `.resetall`. */
  async daftarMember(botId) {
    const [rows] = await pool.execute(
      'SELECT name, jid, premium, premium_expired FROM rpg_members WHERE bot_id = ? AND registered = 1 ORDER BY name ASC',
      [botId]
    );
    return rows;
  },

  /** Set limit harian satu member. */
  async setLimit(botId, jid, nilai) {
    const [res] = await pool.execute(
      'UPDATE rpg_members SET lim = ? WHERE bot_id = ? AND jid = ?',
      [nilai, botId, jid]
    );
    return res;
  },

  /** Set limit harian untuk daftar JID (reset per-grup). */
  async setLimitBanyak(botId, jids, nilai) {
    if (!jids.length) return { affectedRows: 0 };
    const ph = jids.map(() => '?').join(',');
    const [res] = await pool.execute(
      `UPDATE rpg_members SET lim = ? WHERE bot_id = ? AND jid IN (${ph})`,
      [nilai, botId, ...jids]
    );
    return res;
  },

  /** Set limit harian semua member bot (reset dari chat pribadi). */
  async setLimitSemua(botId, nilai) {
    const [res] = await pool.execute(
      'UPDATE rpg_members SET lim = ? WHERE bot_id = ?',
      [nilai, botId]
    );
    return res;
  },

  /** Reset seluruh stat RPG satu member ke default (`.resetprofil`). */
  async resetProfil(botId, jid, defLim) {
    await pool.execute(
      `UPDATE rpg_members SET level=1, xp=0, money=0, bank_money=0, healt=100, energi=100,
       last_energi=NULL, job=NULL, jobexp=0, lim=?, hewan_json=NULL
       WHERE bot_id = ? AND jid = ?`,
      [defLim, botId, jid]
    );
  },

  /** Peringkat level 20 teratas (`.listrank`). */
  async topRank(botId) {
    const [rows] = await pool.execute(
      `SELECT name, jid, level, xp FROM rpg_members
        WHERE bot_id = ? AND registered = 1
        ORDER BY level DESC, xp DESC LIMIT 20`,
      [botId]
    );
    return rows;
  },

  /** Premium aktif diurutkan dari yang paling cepat habis (`.listprem`). */
  async daftarPremiumExpired(botId) {
    const [rows] = await pool.execute(
      `SELECT jid, premium_expired FROM rpg_members
        WHERE bot_id = ? AND premium = 1
        ORDER BY premium_expired ASC`,
      [botId]
    );
    return rows;
  },

  /** Daftar member premium yang masih berlaku (dipakai owner/panel). */
  async daftarPremium(botId) {
    const [rows] = await pool.execute(
      'SELECT jid, name, premium_expired FROM rpg_members WHERE bot_id = ? AND premium = 1 ORDER BY jid',
      [botId]
    );
    return rows;
  },
};

module.exports = rpg;
