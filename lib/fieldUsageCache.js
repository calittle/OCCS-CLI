import fs from 'node:fs';
import path from 'node:path';
import { listPackagesCommand } from './packages.js';
import { listDocumentsCommand } from './documents.js';
import { listLayoutsCommand } from './layouts.js';
import { listContentsCommand } from './contents.js';
import { loadSession } from './session.js';

export function assertCacheUnlocked(cache) {
  const lock = `${path.resolve(cache)}.field-refresh.lock`;
  if (!fs.existsSync(lock)) return;
  let pid;
  try { pid = JSON.parse(fs.readFileSync(lock, 'utf8')).pid; } catch { throw new Error(`Unrecognized cache lock: ${lock}`); }
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid cache lock: ${lock}`);
  try { process.kill(pid, 0); }
  catch (error) { if (error.code === 'ESRCH') { fs.unlinkSync(lock); return; } }
  throw new Error('Field cache refresh is in progress. Try again when it completes.');
}

// Download into a private sibling first. Retain unrelated cache folders and roll
// back all four resource folders if publishing the downloaded snapshot fails.
export async function refreshFieldCache(cache, options = {}, dependencies = {}) {
  cache = path.resolve(cache);
  if (cache === path.parse(cache).root) throw new Error('Choose a resource cache folder, not a filesystem root.');
  if (fs.existsSync(cache) && (!fs.statSync(cache).isDirectory() || fs.lstatSync(cache).isSymbolicLink())) throw new Error('Cache must be a real directory.');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  assertCacheUnlocked(cache);
  const lock = `${cache}.field-refresh.lock`;
  const fd = fs.openSync(lock, 'wx');
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
  fs.closeSync(fd);
  const log = console.log;
  let staging, interrupted = false, preserveStaging = false;
  const interrupt = () => { interrupted = true; };
  process.on('SIGTERM', interrupt);
  process.on('SIGINT', interrupt);
  const published = [], backedUp = [];
  const commands = dependencies.commands || { packages: listPackagesCommand, documents: listDocumentsCommand, layouts: listLayoutsCommand, contents: listContentsCommand };
  try {
    staging = fs.mkdtempSync(path.join(path.dirname(cache), '.field-cache-'));
    const source = dependencies.source || loadSession({ sessionName: options.session }).sessionKey;
    console.log = (...args) => console.error(...args);
    for (const [folder, download] of Object.entries(commands)) {
      if (interrupted) throw new Error('Cache refresh cancelled. Previous cache preserved.');
      const result = await download({ ...options, throwOnError: true, output: path.join(staging, folder) });
      if (!result?.ok || result.skipped > 0) throw new Error(`Incomplete ${folder} download. Previous cache preserved.`);
    }
    if (interrupted) throw new Error('Cache refresh cancelled. Previous cache preserved.');
    fs.writeFileSync(path.join(staging, 'field-usage-cache.json'), JSON.stringify({ refreshedAt: new Date().toISOString(), source }, null, 2));
    fs.mkdirSync(cache, { recursive: true });
    const backup = path.join(staging, 'previous');
    fs.mkdirSync(backup);
    for (const name of [...Object.keys(commands), 'field-usage-cache.json']) {
      const destination = path.join(cache, name);
      if (fs.existsSync(destination)) { fs.renameSync(destination, path.join(backup, name)); backedUp.push(name); }
      fs.renameSync(path.join(staging, name), destination);
      published.push(name);
    }
    return { ok: true, cache, source };
  } catch (error) {
    try {
      for (const name of published.reverse()) fs.rmSync(path.join(cache, name), { recursive: true, force: true });
      for (const name of backedUp.reverse()) fs.renameSync(path.join(staging, 'previous', name), path.join(cache, name));
    } catch (rollbackError) {
      preserveStaging = true;
      throw new Error(`Cache publish failed and rollback needs attention. Retained backup: ${staging}/previous. ${rollbackError.message}`);
    }
    throw error;
  } finally {
    console.log = log;
    process.removeListener('SIGTERM', interrupt);
    process.removeListener('SIGINT', interrupt);
    if (staging && !preserveStaging) fs.rmSync(staging, { recursive: true, force: true });
    fs.unlinkSync(lock);
  }
}
