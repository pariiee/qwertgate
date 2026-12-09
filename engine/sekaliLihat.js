'use strict';

/**
 * engine/sekaliLihat.js
 * Penyimpanan media pesan sekali-lihat (view once).
 *
 * Kenapa perlu: WhatsApp mengosongkan salinan quote pesan sekali-lihat
 * (`contextInfo.quotedMessage` cuma berisi `viewOnce`, `scanLengths`, `annotations` —
 * tanpa `url`/`mediaKey`/`directPath`), dan blob medianya dihapus begitu pesannya
 * dibuka. Jadi media harus diselamatkan SAAT PESANNYA MASUK, bukan nanti saat user
 * mengetik `.rvo`.
 *
 * Batasnya sengaja ketat: RAM bot tidak boleh digemukkan video besar.
 */

const CACHE = new Map();             // <id pesan> -> { buffer, mimetype, tipe, pada }
const MAKS_ENTRI = 10;
const MAKS_BYTE = 6 * 1024 * 1024;
const DBG = process.env.RVO_DEBUG === '1';

const TIPE_MEDIA = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage',
  'stickerMessage', 'ptvMessage'];
const BUNGKUS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'ephemeralMessage', 'documentWithCaptionMessage'];
// Bungkus yang menandakan pesan sekali-lihat: sebagian kiriman tidak menyetel
// `viewOnce` di node medianya, jadi bungkusnya juga dipakai sebagai penanda.
const BUNGKUS_SEKALI_LIHAT = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];

/** Buka bungkus view-once/ephemeral berlapis pada konten pesan. */
function buka(c) {
  let isi = c;
  for (let i = 0; i < 5 && isi; i++) {
    const k = Object.keys(isi).find((x) => BUNGKUS.includes(x));
    if (!k || !isi[k]?.message) break;
    isi = isi[k].message;
  }
  return isi;
}

/**
 * Node media di dalam konten pesan (setelah bungkusnya dibuka).
 * @returns {{tipe: string, node: object, adaBungkus: boolean}|null}
 */
function nodeMedia(konten) {
  const adaBungkus = BUNGKUS_SEKALI_LIHAT.some((b) => konten?.[b]?.message);
  const isi = buka(konten);
  const tipe = TIPE_MEDIA.find((t) => isi?.[t]);
  return tipe ? { tipe, node: isi[tipe], adaBungkus } : null;
}

/** True kalau ada tanda sekali-lihat di mana pun (bungkus atau flag `viewOnce`). */
function adaTandaSekaliLihat(konten) {
  if (!konten) return false;
  if (BUNGKUS_SEKALI_LIHAT.some((b) => konten?.[b])) return true;
  const isi = buka(konten) || {};
  return TIPE_MEDIA.some((t) => isi?.[t]?.viewOnce);
}

function panjangMediaKey(node) {
  const mk = node?.mediaKey;
  if (!mk) return 0;
  if (mk instanceof Uint8Array) return mk.length;
  if (typeof mk === 'string') return mk.length;
  if (typeof mk === 'object') return Object.keys(mk).length;
  return -1;
}

/** Ringkasan satu baris bentuk node — buat log, bukan buat logika. */
function ringkas(media) {
  if (!media) return 'tanpa-media';
  const { tipe, node, adaBungkus } = media;
  return [
    tipe,
    `bungkus=${adaBungkus}`,
    `viewOnce=${node?.viewOnce === true}`,
    `directPath=${typeof node?.directPath}${node?.directPath ? `(${String(node.directPath).length})` : ''}`,
    `mediaKey=${node?.mediaKey?.constructor?.name || typeof node?.mediaKey}:${panjangMediaKey(node)}`,
    `fileLength=${node?.fileLength ?? '-'}`,
  ].join(' ');
}

/**
 * Unduh + simpan media sekali-lihat. `pesan` = objek bergaya pesan masuk
 * (`{ key: { id }, message }`). Aman dipanggil untuk pesan apa pun: pesan biasa
 * langsung diabaikan. Tidak pernah melempar.
 *
 * @returns {Promise<boolean>} true kalau medianya berhasil disimpan.
 */
async function tangkap(adapter, pesan, log = console) {
  const id = pesan?.key?.id;
  if (!id) return false;

  const konten = pesan?.message;
  let media = null;
  try {
    if (process.env.RVO_DUMP === '1') {
      let j = '';
      try { j = JSON.stringify(konten); } catch { j = '<tak-bisa-dijson>'; }
      log.log?.(`[rvo:dump] id=${id} fromMe=${pesan?.key?.fromMe === true} keys=${Object.keys(konten || {}).join(',')} len=${j.length} json=${j.slice(0, 700)}`);
    }
    media = nodeMedia(konten);

    if (DBG && (media || adaTandaSekaliLihat(konten))) {
      log.log?.(`[rvo:dbg] masuk id=${id} kunci=${Object.keys(konten || {}).join(',')} ${ringkas(media)}`);
    }

    if (!media) return false;
    if (!(media.node?.viewOnce || media.adaBungkus)) return false;
    if (CACHE.has(id)) return false;
    // fileLength boleh kosong di sebagian kiriman; kalau ada dan jelas kegedean, skip.
    if (Number(media.node.fileLength || 0) > MAKS_BYTE) {
      log.log?.(`[rvo] skip id=${id}: ${(Number(media.node.fileLength) / 1024 / 1024).toFixed(1)}MB di atas batas`);
      return false;
    }

    // Kirim HANYA node medianya yang sudah dibuka bungkusnya. zapo menyelesaikan
    // sendiri pembungkusan pesan masuk, tapi daftar bungkusnya tidak punya
    // `viewOnceMessageV2Extension` — pesan sekali-lihat ber-caption berhenti di
    // situ dan zapo melempar "message has no downloadable media". Bentuk ini juga
    // tidak membawa `rawNode`, jadi jalur unduh zapo memakai `message` apa adanya.
    const permintaan = { message: { [media.tipe]: media.node } };
    const buf = await adapter.message.downloadBytes(permintaan);
    if (!buf?.length) {
      log.warn?.(`[rvo] gagal menyelamatkan id=${id}: hasil unduh kosong | ${ringkas(media)}`);
      return false;
    }
    if (buf.length > MAKS_BYTE) {
      log.warn?.(`[rvo] gagal menyelamatkan id=${id}: ${(buf.length / 1024 / 1024).toFixed(1)}MB di atas batas`);
      return false;
    }

    CACHE.set(id, {
      buffer: buf,
      mimetype: media.node.mimetype || '',
      tipe: media.tipe,
      pada: Date.now(),
    });
    while (CACHE.size > MAKS_ENTRI) CACHE.delete(CACHE.keys().next().value);
    log.log?.(`[rvo] media sekali-lihat diselamatkan (${media.tipe}, ${(buf.length / 1024).toFixed(0)}KB, id ${String(id).slice(-6)})`);
    return true;
  } catch (e) {
    log.warn?.(`[rvo] gagal menyelamatkan id=${id}: ${e?.message || e} | ${ringkas(media)}`);
    return false;
  }
}

/**
 * Simpan dari konten yang sudah didekripsi tapi tidak pernah dipancarkan zapo
 * sebagai event `message`. `id` = stanza id pesan asli (bukan id event), karena
 * itulah yang dipakai `contextInfo.stanzaId` saat `.rvo` membalas.
 */
async function tangkapMentah(adapter, konten, id, log = console) {
  return tangkap(adapter, { key: { id }, message: konten }, log);
}

/** Media tersimpan untuk id pesan tertentu, atau null. */
function ambil(id) {
  return (id && CACHE.get(id)) || null;
}

/** Id yang sedang tersimpan — dipakai saat `.rvo` meleset, biar kelihatan bedanya. */
function daftarId() {
  return Array.from(CACHE.keys());
}

module.exports = { tangkap, tangkapMentah, ambil, daftarId, buka, nodeMedia, CACHE, TIPE_MEDIA };
