#!/usr/bin/env node
// Applies 3 patches to Baileys 7.0.0-rc14 for stealth mode:
//   1. socket.js       -- neutralize phantom presence announce on creds.update (#2553)
//   2. messages-recv.js -- force sendActiveReceipts = false
//   3. messages-send.js -- short-circuit sendReceipt when type is undefined or 'inactive'
//
// Idempotent: each patch adds a marker string so a second run is a no-op.
// Runs automatically via npm `postinstall`.

const fs = require('node:fs');
const path = require('node:path');

const BASE = path.join(__dirname, '..', '..', 'node_modules', '@whiskeysockets', 'baileys', 'lib', 'Socket');

const patches = [
  {
    file: 'socket.js',
    marker: 'neutralize phantom presence announce',
    old: 'if (creds.me?.name !== name) {',
    new: 'if (false) { /* patched: neutralize phantom presence announce (Baileys#2553) */',
  },
  {
    file: 'messages-recv.js',
    marker: 'force inactive receipts',
    old: 'sendActiveReceipts = isOnline;',
    new: "sendActiveReceipts = false; /* patched: force inactive receipts (no 2nd grey tick) */",
  },
  {
    file: 'messages-send.js',
    marker: 'suppress delivery receipts',
    old: 'const sendReceipt = async (jid, participant, messageIds, type) => {',
    new: 'const sendReceipt = async (jid, participant, messageIds, type) => { if (!type || type === "inactive") { return; } /* patched: suppress delivery receipts (hide 2nd grey tick) */',
  },
];

let patched = 0;
let already = 0;
let failed = 0;

for (const p of patches) {
  const fp = path.join(BASE, p.file);
  if (!fs.existsSync(fp)) {
    console.error(`[stealth-patch] missing ${p.file} (${fp}) -- Baileys not installed yet?`);
    failed++;
    continue;
  }
  let src = fs.readFileSync(fp, 'utf8');
  if (src.includes(p.marker)) {
    console.log(`[stealth-patch] already applied: ${p.file}`);
    already++;
    continue;
  }
  if (!src.includes(p.old)) {
    console.error(`[stealth-patch] FAIL ${p.file}: pattern not found`);
    failed++;
    continue;
  }
  src = src.replace(p.old, p.new);
  fs.writeFileSync(fp, src);
  console.log(`[stealth-patch] patched: ${p.file}`);
  patched++;
}

console.log(`[stealth-patch] summary: ${patched} patched, ${already} already, ${failed} failed`);
if (failed > 0) process.exit(1);
