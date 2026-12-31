import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = (dir) => join(dir, 'state.json');

export function loadState(dir) {
  try { return JSON.parse(readFileSync(file(dir), 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Could not read ${file(dir)}: ${err.message}. Run "npm run reset" to start over.`);
  }
}

/** Write to a temporary file first, so a crash mid-write cannot destroy the record. */
export function saveState(dir, state) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${file(dir)}.tmp`, JSON.stringify(state));
  renameSync(`${file(dir)}.tmp`, file(dir));
}

/** Set the current run aside. Nothing is deleted. */
export function archiveState(dir) {
  const target = join(dir, `state-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  try { renameSync(file(dir), target); return target; } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}
