'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_PERF_LOG_BYTES = 4 * 1024 * 1024;

function resolvePerfLogFile({ dataDir = null, perfLogFile = null } = {}) {
  if (perfLogFile) return path.resolve(perfLogFile);
  if (process.env.MAXMA_REALTIME_PERF_FILE) return path.resolve(process.env.MAXMA_REALTIME_PERF_FILE);
  const root = dataDir || process.env.MAXMA_DATA_DIR;
  return path.join(root || process.cwd(), 'logs', 'realtime-perf.jsonl');
}

function appendRealtimePerfFile(file, entry) {
  if (process.env.MAXMA_REALTIME_PERF === 'off') return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > MAX_PERF_LOG_BYTES) fs.renameSync(file, `${file}.1`);
    } catch { /* 首次写入 */ }
    fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), ...entry })}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

module.exports = { resolvePerfLogFile, appendRealtimePerfFile, MAX_PERF_LOG_BYTES };
