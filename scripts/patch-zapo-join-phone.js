'use strict';

/**
 * zapo-js 1.12.1 hanya membaca `requestor_pn` pada membership_approval_request.
 * WhatsApp mengirim nomor di atribut `phone_number` untuk permintaan lama
 * (terutama yang masuk lewat invite link). Tanpa patch ini nomor tidak pernah
 * sampai ke adapter dan UI menampilkan "Nomor disembunyikan".
 *
 * Idempotent: aman dijalankan berulang kali / lewat postinstall.
 */
const fs = require('fs');
const path = require('path');

const files = [
  'node_modules/zapo-js/dist/client/coordinators/WaGroupCoordinator.js',
  'node_modules/zapo-js/dist/esm/client/coordinators/WaGroupCoordinator.js',
];

const from = 'requestorPhone: requestNode.attrs.requestor_pn,';
const to = 'requestorPhone: requestNode.attrs.requestor_pn || requestNode.attrs.phone_number,';

let patched = 0;
for (const rel of files) {
  const file = path.join(__dirname, '..', rel);
  if (!fs.existsSync(file)) continue;
  const src = fs.readFileSync(file, 'utf8');
  if (src.includes(to)) {
    patched += 1;
    continue;
  }
  if (!src.includes(from)) {
    console.warn(`[patch-zapo] anchor tidak ditemukan di ${rel}`);
    continue;
  }
  fs.writeFileSync(file, src.replace(from, to));
  patched += 1;
  console.log(`[patch-zapo] dipatch: ${rel}`);
}

if (!patched) {
  console.warn('[patch-zapo] tidak ada file zapo-js yang dipatch');
}
