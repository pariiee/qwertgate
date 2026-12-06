'use strict';

/**
 * engine/apiNormalizer.js
 *
 * API YaPari (yapari.web.id) sudah dua kali ganti bentuk envelope:
 *   v1: payload di `results`
 *   v2: payload di `data`
 *   v3 (sekarang): payload di `result`
 *
 * Banyak plugin lama membaca `.results` (dan sebagian `.result`). Interceptor
 * global ini menyalin payload terbaru ke `results` (dan `result`) supaya semua
 * handler tetap jalan tanpa mengedit ratusan baris. Kalau vendor balik lagi ke
 * bentuk lama, tidak ada yang berubah: respons yang sudah punya `.results`
 * tidak disentuh.
 */

let sudah = false;

function pasang(axios) {
  if (sudah) return;
  sudah = true;

  axios.interceptors.response.use(
    (res) => {
      const b = res && res.data;
      if (!b || typeof b !== 'object' || Array.isArray(b) || Buffer.isBuffer(b)) return res;

      // Payload bisa ada di `result` (sekarang), `data` (v2), atau `results` (v1).
      const sumber =
        b.result !== undefined && b.result !== null ? b.result :
        b.data   !== undefined && b.data   !== null ? b.data   :
        undefined;

      if (sumber === undefined) return res;

      if (b.results === undefined) b.results = sumber;
      if (b.result === undefined || b.result === null) b.result = sumber;

      return res;
    },
    (e) => Promise.reject(e)
  );
}

module.exports = { pasang };
