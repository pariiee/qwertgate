'use strict';

/**
 * test/uji-node-rpc-keamanan.js — uji jalur /internal/node-rpc (Tahap 1c).
 *
 * Bukan uji lewat internet: `tangani()` dipanggil langsung dengan header dan
 * byte body yang kita susun sendiri, jadi tiap penolakan bisa dibuktikan tanpa
 * menyalakan server web atau mengirim permintaan ke produksi.
 *
 * Yang diuji:
 *   1. tanpa tanda tangan                         → 401
 *   2. timestamp lebih dari 30 detik              → 401
 *   3. nonce dipakai dua kali                     → 401
 *   4. tanda tangan dengan kunci node lain        → 401
 *   5. node tidak terdaftar                       → 401
 *   6. botId milik node lain                      → 403
 *   7. operasi PANEL-SAJA                         → 403
 *   8. operasi di luar allowlist                  → 403
 *   9. operasi dikenal tapi tidak ada di store    → 404
 *  10. botId milik node sendiri                   → 200 (dieksekusi)
 *  11. laju per node berlebih                     → 429
 *
 * Jalankan: node test/uji-node-rpc-keamanan.js
 */

const assert = require('assert');
const crypto = require('crypto');

// Panel membaca kunci master dari env; uji memakai kunci sendiri agar tidak
// bergantung pada .env produksi.
const MASTER = 'kunci-master-uji-1234567890';
process.env.NODE_TOKEN = MASTER;

const tt = require('../engine/nodeHub/tandaTangan');
const { tangani } = require('../engine/nodeHub/panel');
const { OP_STORE_DIIZINKAN, OP_PANEL_SAJA } = require('../engine/nodeHub/izinNode');

const NODE = 'node-uji';
const KUNCI = tt.kunciNode(MASTER, NODE);
const JALUR = '/internal/node-rpc';

// Panel mencatat tiap penolakan lewat console.warn (memang begitu maunya).
// Di uji kita hitung saja, supaya keluaran tetap bisa dibaca.
let jumlahLogTolak = 0;
const warnAsli = console.warn;
console.warn = (...a) => {
  const baris = String(a[0] || '');
  if (baris.indexOf('[nodeHub]') !== -1) { jumlahLogTolak += 1; return; }
  warnAsli.apply(console, a);
};

// Node dianggap terdaftar untuk uji; pemilik bot disuntik supaya uji tidak
// bergantung pada isi tabel bots.
const opsi = {
  ip: '10.0.0.9',
  method: 'POST',
  path: JALUR,
  nodeTerdaftar: async (id) => id === NODE || id === 'node-laju',
  pemilikBot: async (ids) => ids.map((id) => ({ id, nodeId: id === 999 ? 'node-lain' : NODE })),
};

function buatPermintaan(isi, { nodeId = NODE, kunci = KUNCI, ts = Date.now(), nonce = crypto.randomBytes(16).toString('hex'), rusakTanda = false } = {}) {
  const buf = Buffer.from(JSON.stringify(isi), 'utf8');
  const tanda = tt.tandaTangan(kunci, { method: 'POST', path: JALUR, ts, nonce, bodyBuf: buf });
  const hdr = {
    'x-node-id': nodeId,
    'x-node-ts': String(ts),
    'x-node-nonce': nonce,
    'x-node-signature': rusakTanda ? tanda.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')) : tanda,
  };
  return { buf, hdr };
}

const hasil = [];
async function uji(nama, fn) {
  tt._nonceTerpakai.clear();
  try {
    await fn();
    hasil.push({ nama, lulus: true });
    console.log('LULUS  ' + nama);
  } catch (e) {
    hasil.push({ nama, lulus: false, sebab: e.message });
    console.log('GAGAL  ' + nama + ' → ' + e.message);
  }
}

(async () => {
  // Sanity: dua node berbeda harus punya kunci berbeda.
  const kunciLain = tt.kunciNode(MASTER, 'node-lain');
  assert.notStrictEqual(KUNCI.toString('hex'), kunciLain.toString('hex'), 'kunci per node harus berbeda');
  assert.strictEqual(KUNCI.length, 32, 'kunci turunan harus 32 byte');

  const isiPing = { v: 1, op: 'ping', args: {} };

  await uji('1. tanpa tanda tangan → 401', async () => {
    const out = await tangani(Buffer.from(JSON.stringify(isiPing)), {}, opsi);
    assert.strictEqual(out.status, 401);
    assert.strictEqual(out.body.ok, false);
  });

  await uji('2. timestamp 31 detik lalu → 401', async () => {
    const { buf, hdr } = buatPermintaan(isiPing, { ts: Date.now() - 31_000 });
    const out = await tangani(buf, hdr, opsi);
    assert.strictEqual(out.status, 401);
    assert.match(out.body.pesan, /Timestamp/);
  });

  await uji('3. nonce dipakai dua kali → 401', async () => {
    const p = buatPermintaan(isiPing);
    const satu = await tangani(p.buf, p.hdr, opsi);
    assert.strictEqual(satu.status, 200, 'panggilan pertama harus lolos, dapat ' + satu.status);
    // Body/ts sama, nonce sama: ini persis serangan putar-ulang.
    const dua = await tangani(p.buf, p.hdr, opsi);
    assert.strictEqual(dua.status, 401);
    assert.match(dua.body.pesan, /Nonce/);
  });

  await uji('4. tanda tangan dari kunci node lain → 401', async () => {
    const { buf, hdr } = buatPermintaan(isiPing, { kunci: kunciLain });
    const out = await tangani(buf, hdr, opsi);
    assert.strictEqual(out.status, 401);
    assert.match(out.body.pesan, /Tanda tangan/);
  });

  await uji('5. node tidak terdaftar → 401', async () => {
    const { buf, hdr } = buatPermintaan(isiPing, { nodeId: 'node-hantu', kunci: tt.kunciNode(MASTER, 'node-hantu') });
    const out = await tangani(buf, hdr, opsi);
    assert.strictEqual(out.status, 401);
  });

  await uji('6. botId milik node lain → 403', async () => {
    const isi = { v: 1, op: 'store', args: { domain: 'sistem', op: 'ping', args: [999] } };
    const { buf, hdr } = buatPermintaan(isi);
    const out = await tangani(buf, hdr, opsi);
    assert.strictEqual(out.status, 403);
    assert.match(out.body.pesan, /bukan milik node/);
  });

  await uji('7. operasi PANEL-SAJA → 403', async () => {
    assert.ok(OP_PANEL_SAJA.has('bot.list'), 'bot.list harus tercatat panel-saja');
    const isi = { v: 1, op: 'store', args: { domain: 'bot', op: 'list', args: [] } };
    const { buf, hdr } = buatPermintaan(isi);
    const out = await tangani(buf, hdr, opsi);
    assert.strictEqual(out.status, 403);
    assert.match(out.body.pesan, /panel-saja/i);
  });

  await uji('8. operasi di luar allowlist → 403', async () => {
    assert.ok(!OP_STORE_DIIZINKAN.has('users.cari'), 'users.cari tidak boleh ada di allowlist node');
    const isi = { v: 1, op: 'store', args: { domain: 'users', op: 'cari', args: ['x'] } };
    const { buf, hdr } = buatPermintaan(isi);
    const out = await tangani(buf, hdr, opsi);
    assert.strictEqual(out.status, 403);
    assert.match(out.body.pesan, /allowlist/);
  });

  await uji('9. semua operasi allowlist ada di store (tidak ada lubang 404)', async () => {
    // Guard 404 di panel hanya tercapai kalau ada op di allowlist yang tidak
    // punya pasangan fungsi di LocalStore. Uji ini memastikan daftar izin dan
    // skema store tidak melenceng.
    const store = require('../engine/store/local');
    const hilang = [];
    for (const nama of OP_STORE_DIIZINKAN) {
      let x = store;
      for (const k of nama.split('.')) {
        x = x && typeof x === 'object' && Object.prototype.hasOwnProperty.call(x, k) ? x[k] : undefined;
      }
      if (typeof x !== 'function') hilang.push(nama);
    }
    assert.deepStrictEqual(hilang, [], 'op allowlist tanpa fungsi store: ' + hilang.join(', '));
  });

  await uji('10. botId milik node sendiri → 200 (store dieksekusi)', async () => {
    const isi = { v: 1, op: 'store', args: { domain: 'sistem', op: 'ping', args: [7] } };
    const { buf, hdr } = buatPermintaan(isi);
    const out = await tangani(buf, hdr, opsi);
    assert.strictEqual(out.status, 200, 'dapat ' + out.status + ': ' + out.body.pesan);
    assert.strictEqual(out.body.ok, true);
  });

  await uji('11. laju per node berlebih → 429', async () => {
    let kena = 0;
    for (let i = 0; i < tt.BATAS_NODE_PER_MENIT + 5; i += 1) {
      const isi = { v: 1, op: 'ping', args: {} };
      const { buf, hdr } = buatPermintaan(isi, { nodeId: 'node-laju', kunci: tt.kunciNode(MASTER, 'node-laju') });
      const out = await tangani(buf, hdr, opsi);
      if (out.status === 429) kena += 1;
    }
    assert.ok(kena > 0, 'harus ada penolakan 429 setelah batas ' + tt.BATAS_NODE_PER_MENIT);
  });

  // Ringkas: keluar dengan kode bukan-nol kalau ada yang gagal, supaya bisa
  // dipakai di skrip deploy.
  const gagal = hasil.filter((h) => !h.lulus);
  console.log('\n' + (hasil.length - gagal.length) + '/' + hasil.length + ' lulus');
  console.log('jumlah baris log penolakan yang tercatat: ' + jumlahLogTolak);
  if (gagal.length) {
    console.log('GAGAL:', gagal.map((g) => g.nama + ' (' + g.sebab + ')').join('; '));
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error('UJI ERROR:', e);
  process.exit(2);
});
