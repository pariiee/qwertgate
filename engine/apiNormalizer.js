'use strict';

/**
 * engine/apiNormalizer.js
 *
 * API YaPari v2 (yapari.web.id) memindahkan payload dari `results` ke `data`.
 * Banyak plugin lama masih membaca `data.results...`, jadi semua respons JSON
 * yang berbentuk envelope (`success`, `data`) disalin: `data` -> `results`
 * dan `data` -> `result` (sebagian plugin membaca `.result`).
 *
 * Kenapa interceptor global, bukan mengedit ratusan baris: satu titik, tetap
 * aman untuk dua versi API — kalau vendor balik lagi ke `.results` tidak ada
 * yang berubah, dan respons yang memang sudah punya `.results` tidak disentuh.
 */

let sudah = false;

function pasang(axios) {
  if (sudah) return;
  sudah = true;

  axios.interceptors.response.use(
    (res) => {
      const b = res && res.data;
      if (
        b && typeof b === 'object' && !Array.isArray(b) && !Buffer.isBuffer(b) &&
        b.results === undefined &&
        b.data !== undefined && b.data !== null
      ) {
        b.results = b.data;
        b.result  = b.data;
      }
      return res;
    },
    (e) => Promise.reject(e)
  );
}

module.exports = { pasang };
