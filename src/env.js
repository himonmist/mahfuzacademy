'use strict';
/** Minimal .env loader (no extra dependency). Existing environment variables win. */
const path = require('node:path');
const fs = require('node:fs');

const envFile = path.join(__dirname, '..', '.env');
const fromFile = [];
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      fromFile.push(m[1]);
    }
  }
  process.env.__MA_ENV_FILE_KEYS = fromFile.join(',');
}
