'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const head = fs.readFileSync(path.join(root, 'public/partials/head.html'), 'utf8');
const polishTag = '<link rel="stylesheet" href="/assets/polish.css?v=ui4" />';
assert.ok(head.includes(polishTag), 'head.html harus memuat polish.css');
assert.ok(head.indexOf(polishTag) > head.indexOf('/assets/dashboard-theme.css'),
  'polish.css harus dimuat setelah tema lama');

const cssPath = path.join(root, 'public/assets/polish.css');
assert.ok(fs.existsSync(cssPath), 'public/assets/polish.css harus ada');
const css = fs.readFileSync(cssPath, 'utf8');

const lightTokenRule = css.match(/:root\s*\{([^}]*)\}/);
assert.ok(lightTokenRule, 'token UI terang harus berada di :root');
for (const token of ['--ui-border', '--ui-border-strong', '--ui-shadow', '--ui-shadow-hover', '--ui-soft', '--ui-accent']) {
  assert.ok(new RegExp(`${token}\\s*:`).test(lightTokenRule[1]), `${token} harus didefinisikan di :root`);
}
const darkTokenRule = css.match(/html\.dark\s*,\s*:root\[data-theme="dark"\]\s*\{([^}]*)\}/);
assert.ok(darkTokenRule, 'token UI gelap harus berada di html.dark dan :root[data-theme="dark"]');
for (const token of ['--ui-border', '--ui-border-strong', '--ui-shadow', '--ui-shadow-hover', '--ui-soft']) {
  assert.ok(new RegExp(`${token}\\s*:`).test(darkTokenRule[1]), `${token} harus didefinisikan untuk tema gelap global`);
}
assert.ok(!/body\.page-dashboard\s*\{[^}]*--ui-/.test(css),
  'token UI tidak boleh bergantung pada class page-dashboard');
assert.ok(/body\.page-dashboard \.bt-tile:hover\s*\{[^}]*box-shadow:var\(--ui-shadow-hover\)!important/.test(css),
  'box-shadow hover kartu dashboard harus mengalahkan aturan dasar !important');
assert.ok(/body\.page-dashboard \.bt-tile:hover\s*\{[^}]*transform:translateY\(-2px\)!important/.test(css),
  'hover kartu dashboard harus memakai gerak kecil dan mengalahkan tema lama');
assert.ok(/body\.page-bot :focus-visible\s*\{[^}]*outline:3px solid var\(--ui-accent\)!important/.test(css),
  'indikator fokus harus mengalahkan outline:none dari tema lama');

assert.ok(/body\.page-bot \.grup-grid aside\.gcard[\s\S]*?background:var\(--card\)!important/.test(css),
  'kartu daftar Ruang harus punya background lagi');
assert.ok(/body\.page-bot \.grup-grid aside\.gcard[\s\S]*?border:1px solid var\(--ui-border\)!important/.test(css),
  'kartu daftar Ruang harus punya border yang konsisten');
assert.ok(/min-height:44px/.test(css), 'target sentuh minimum 44px harus tersedia');
const switchRule = css.match(/body\.page-bot \.grup-grid \.sw\s*\{([^}]*)\}/);
assert.ok(switchRule, 'switch Ruang harus punya aturan ukuran');
assert.ok(/display:inline-block/.test(switchRule[1]),
  'label switch harus inline-block agar ukuran 44x44 benar-benar membentuk kotak');
assert.ok(/width:44px/.test(switchRule[1]) && /height:44px/.test(switchRule[1]),
  'switch Ruang harus memiliki area sentuh 44x44');
const switchInputRule = css.match(/body\.page-bot \.grup-grid \.sw input\s*\{([^}]*)\}/);
assert.ok(switchInputRule, 'input switch Ruang harus punya aturan ukuran');
assert.ok(/width:44px/.test(switchInputRule[1]) && /height:44px/.test(switchInputRule[1]),
  'input switch Ruang harus memiliki area sentuh 44x44');
const switchTrackRule = css.match(/body\.page-bot \.grup-grid \.sw span\s*\{([^}]*)\}/);
assert.ok(switchTrackRule && /inset:10px 0/.test(switchTrackRule[1]),
  'track switch Ruang harus tetap setinggi 24px dan terpusat vertikal');
assert.ok(/body\.page-bot-stats \.stats\s*\{[^}]*repeat\(2,minmax\(0,1fr\)\)!important/.test(css),
  'statistik HP harus memakai dua kolom');
assert.ok(/body\.page-bot-stats \.tbl-wrap[\s\S]*?overflow-x:auto!important/.test(css),
  'tabel lebar harus scroll di dalam wrapper, bukan membuat halaman melar');
assert.ok(!/outline\s*:\s*(?:none|0(?:\.0+)?(?![.\d])(?:[a-z%]+)?)\b/i.test(css),
  'focus indicator tidak boleh dihapus dengan outline:none atau outline:0');

console.log('✅ kontrak UI polish: urutan CSS, Ruang, target sentuh, statistik HP, dan tabel aman');
