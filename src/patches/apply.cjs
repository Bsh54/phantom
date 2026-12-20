#!/usr/bin/env node
// Applies patches to Baileys 7.0.0-rc14:
//   STEALTH (string-replace, idempotent via marker):
//     1. socket.js       -- neutralize phantom presence announce on creds.update (#2553)
//     2. messages-recv.js -- force sendActiveReceipts = false
//     3. messages-send.js -- short-circuit sendReceipt when type is undefined or 'inactive'
//   UPSTREAM FIX (unified diff via `patch`, idempotent via dry-run check):
//     4. baileys-companion-reg-refresh.patch -- WhatsApp added companion_reg_refresh
//        stage to device linking ~2026-07-28. Without this, QR scan never
//        completes (phone shows "Couldn't link device"). Vendors Baileys PR
//        #2765 (handle notif, rotate adv secret, re-render QR) and #2602
//        (guard link_code_companion_reg against shape without crypto fields).
//        Source: evolution-foundation/evolution-api#2727 (merged 2026-12-03).
//
// Runs automatically via npm `postinstall`.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

// Windows has no GNU `patch` on PATH by default. Git for Windows ships one
// (usr/bin/patch.exe) -- resolve it so the upstream patch works on Windows too.
function resolvePatchBinary() {
  if (process.env.PATCH_BIN) return process.env.PATCH_BIN;
  if (process.platform !== 'win32') return 'patch';
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'patch.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'usr', 'bin', 'patch.exe'),
  ];
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'usr', 'bin', 'patch.exe'));
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const out = execFileSync('where', ['git'], { encoding: 'utf8' });
    const git = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (git) {
      const root = path.resolve(path.dirname(git), '..', '..');
      const p = path.join(root, 'usr', 'bin', 'patch.exe');
      if (fs.existsSync(p)) return p;
    }
  } catch { /* ignore */ }
  return 'patch';
}

const PATCH_BIN = resolvePatchBinary();

const PKG_ROOT = path.join(__dirname, '..', '..', 'node_modules', '@whiskeysockets', 'baileys');
const BASE = path.join(PKG_ROOT, 'lib', 'Socket');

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

// ---- Upstream unified-diff patches (via GNU patch) ----
// Idempotent: run --dry-run first; if clean application fails but reverse
// application succeeds, the patch is already there, so skip.
const UPSTREAM_DIR = path.join(__dirname, 'upstream');
if (fs.existsSync(UPSTREAM_DIR)) {
  const files = fs.readdirSync(UPSTREAM_DIR).filter((f) => f.endsWith('.patch'));
  for (const f of files) {
    const patchPath = path.join(UPSTREAM_DIR, f);
    // Dry-run forward: can we still apply it?
    const dry = spawnSync(PATCH_BIN, ['-p3', '--dry-run', '--silent', '-d', PKG_ROOT, '-i', patchPath], { encoding: 'utf8' });
    if (dry.status === 0) {
      const real = spawnSync(PATCH_BIN, ['-p3', '--silent', '-d', PKG_ROOT, '-i', patchPath], { encoding: 'utf8' });
      if (real.status === 0) {
        console.log(`[upstream-patch] applied: ${f}`);
      } else {
        console.error(`[upstream-patch] FAIL ${f}:`, real.stderr || real.stdout);
        process.exit(1);
      }
      continue;
    }
    // Dry-run forward failed. Check if already applied (reverse dry-run succeeds).
    const dryRev = spawnSync(PATCH_BIN, ['-p3', '-R', '--dry-run', '--silent', '-d', PKG_ROOT, '-i', patchPath], { encoding: 'utf8' });
    if (dryRev.status === 0) {
      console.log(`[upstream-patch] already applied: ${f}`);
    } else {
      console.error(`[upstream-patch] FAIL ${f}: patch does not apply forward or reverse`);
      console.error('  stderr:', dry.stderr);
      process.exit(1);
    }
  }
}
