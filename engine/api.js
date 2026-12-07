'use strict';

/**
 * engine/api.js
 * Pusat panggilan REST YaPari: upload media, GET/POST endpoint ber-api-key.
 *
 * Sebelumnya `X-API-Key` + `${BASE_API}` ditulis ulang di ~150 tempat, dan
 * `FormData` + `require('axios')` di-import inline di dalam case. Sekarang
 * cukup `require('../engine/api')`.
 *
 *   const { upload, apiGet, apiPost } = require('../engine/api');
 *   const url = await upload(buffer, 'foto.jpg', 'image/jpeg');   // -> file_url
 *   const res = await apiGet('api/maker/brat', { params: { text } });
 */

const axios    = require('axios');
const FormData = require('form-data');

// Jalur IPv6 ke Cloudflare balikin 413 "The POST data is too large." begitu body
// lewat ~2MB (IPv4 lolos 60MB+), dan `yapari.web.id` mengiklankan AAAA — Node
// milih IPv6 dulu. `config/net.js` sudah paksa IPv4 lewat globalAgent; agent
// eksplisit di sini supaya jalur upload nggak ikut rusak kalau urutan require
// atau agent global berubah. Terbukti: 8MB tanpa ini = 413, dengan ini = 200.
const ipv4 = new (require('https').Agent)({ family: 4 });

/** `${BASE_API}` tanpa '/' di ujung. Pakai `url()` untuk menyambung path, jangan `base()` langsung. */
const base = () => String(process.env.BASE_API || '').replace(/\/+$/, '');
const auth = () => ({ 'X-API-Key': process.env.KEY_API });

/** Sambung base + path, aman untuk BASE_API ber-'/' ataupun tidak, path ber-'/' ataupun tidak. */
const url = (path) => `${base()}/${String(path || '').replace(/^\/+/, '')}`;

/**
 * Upload buffer media -> URL publik YaPari.
 *
 * DUA endpoint, beda umur URL (dan beda bentuk response!):
 *   v1  `api/upload/uguu`     → cepat, `expires`: "24 jam"      → untuk yang URL-nya dipakai SEKARANG
 *                                (tourl, stiker, topng/tomp4, decode-qr, ocr, upscale, hasil maker)
 *   v2  `api/upload/top4top`  → `expires`: "Permanen"           → untuk URL yang DISIMPAN
 *                                (tourl2, setqris, banner, apa pun yang ditulis ke DB/web)
 *
 * Bentuk response beda: v1 = `results.file_url`, v2 = `result.url`.
 * Helper ini yang menyeragamkan; jangan baca `results.file_url` mentah-mentah untuk v2.
 *
 * @param  {Buffer} buffer
 * @param  {string} filename   'foto.jpg'
 * @param  {string} mimetype   'image/jpeg'
 * @param  {{ v2?: boolean, timeout?: number, endpoint?: string }} [opts] v2 = endpoint permanen
 * @return {Promise<string>}   URL-nya saja
 */
async function upload(buffer, filename, mimetype, opts = {}) {
  const { url: fileUrl } = await uploadInfo(buffer, filename, mimetype, opts);
  return fileUrl;
}

/**
 * Sama seperti `upload()`, tapi balikin info lengkap.
 * @return {Promise<{url:string, expires:string|null, size:number|null, provider:string|null}>}
 */
async function uploadInfo(buffer, filename, mimetype, opts = {}) {
  const endpoint = opts.endpoint || (opts.v2 ? 'api/upload/top4top' : 'api/upload/uguu');
  const form = new FormData();
  form.append('file', buffer, { filename, contentType: mimetype });

  const res = await axios.post(url(endpoint), form, {
    headers: { ...form.getHeaders(), ...auth() },
    // v2 = URL permanen: file besar wajar (40–60MB butuh ~45s), 30s terlalu pendek.
    timeout: opts.timeout ?? (opts.v2 ? 120000 : 20000),
    maxBodyLength: Infinity,
    httpsAgent: ipv4,
  });

  // v2: result.* | v1: results.*  — plus fallback bentuk lama
  const r = res.data?.result || res.data?.results || res.data || {};
  const fileUrl = r.file_url || r.url;
  if (!fileUrl) throw new Error('Upload gagal: URL tidak ditemukan di response');

  return {
    url:      fileUrl,
    expires:  r.expires ?? null,
    size:     r.size ?? null,
    provider: r.provider ?? null,
  };
}

/**
 * Ambil URL gambar dari response upload yang benar-benar menyajikan FILE gambar.
 *
 * Kenapa tidak asal pakai `file_url`:
 *  - bentuk response bisa `result.*` (baru) atau `results.*` (lama);
 *  - `file_url` dari provider put.icu adalah HALAMAN HTML (text/html), sehingga
 *    endpoint maker menolak dengan 500 "Unsupported image type";
 *  - file aslinya ada di `direct_url`.
 * Urutan coba: direct_url -> file_url -> url; yang dipakai hanya kandidat yang
 * content-type-nya image/* (cek HEAD, fallback GET 1 KB kalau HEAD ditolak).
 *
 * @param  {object} resUpload response axios dari upload()
 * @return {Promise<string|null>}
 */
async function urlGambar(resUpload) {
  const r = (resUpload && resUpload.data && (resUpload.data.result || resUpload.data.results)) || (resUpload && resUpload.data) || {};
  const kandidat = [r.direct_url, r.file_url, r.url].filter((u) => typeof u === 'string' && u.trim());

  for (const u of kandidat) {
    let tipe = '';
    try {
      tipe = (await axios.head(u, { timeout: 10000, maxRedirects: 5 })).headers['content-type'] || '';
    } catch {
      try {
        const g = await axios.get(u, { timeout: 10000, maxRedirects: 5, responseType: 'arraybuffer', headers: { Range: 'bytes=0-1023' } });
        tipe = (g.headers && g.headers['content-type']) || '';
      } catch { tipe = ''; }
    }
    if (/^image\//i.test(tipe)) return u;
  }

  return kandidat[0] || null;
}

/** GET endpoint API. Balikin axios response (panggil `.data` / `.data.results` sendiri). */
function apiGet(path, opts = {}) {
  return axios.get(url(path), { headers: auth(), timeout: 30000, httpsAgent: ipv4, ...opts });
}

/** POST endpoint API. `body` di-JSON-kan, bukan multipart — pakai `upload()` untuk file. */
function apiPost(path, body, opts = {}) {
  return axios.post(url(path), body, { headers: auth(), timeout: 30000, httpsAgent: ipv4, ...opts });
}

module.exports = { base, url, auth, upload, uploadInfo, urlGambar, apiGet, apiPost };
