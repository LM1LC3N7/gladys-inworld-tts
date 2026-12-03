// -----------------------------------------------------------------------------
// FileStore on a real temporary directory: the count reaches the disk through
// a temporary file synced, a rename, and a sync of the directory (without it
// the rename may be lost on a power cut).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, StoreUnreadable } from '../src/store.js';

test('save: temporary file synced, renamed, then the directory synced; mode 0600', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'inworld-tts-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const fs = {
    readFile,
    rename: async (from, to) => {
      events.push([
        'rename',
        from === join(dir, 'inworld-tts.json.tmp') && to === join(dir, 'inworld-tts.json'),
      ]);
      return rename(from, to);
    },
    open: async (path, ...args) => {
      const handle = await open(path, ...args);
      const kind = path === dir ? 'dir' : 'file';
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        events.push(['sync', kind]);
        return sync();
      };
      return handle;
    },
  };
  const store = new FileStore({ dir, fs });
  await store.save({ usage: { day: '2026-11-11', used: 42 } });
  assert.deepEqual(events, [
    ['sync', 'file'],
    ['rename', true],
    ['sync', 'dir'],
  ]);
  assert.deepEqual(await store.load(), { usage: { day: '2026-11-11', used: 42 } });
  assert.deepEqual(await readdir(dir), ['inworld-tts.json']);
  assert.equal((await stat(join(dir, 'inworld-tts.json'))).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(join(dir, 'inworld-tts.json'), 'utf8')).usage.used, 42);
});

// load() on a real directory, without chmod (root reads a file in mode 0000).
async function storeIn(t) {
  const dir = await mkdtemp(join(tmpdir(), 'inworld-tts-load-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'inworld-tts.json'), store: new FileStore({ dir }) };
}
const unreadable = (code) => (err) => err instanceof StoreUnreadable && err.message.includes(code);

test('load: no file is empty; a folder in its place is unreadable (EISDIR), never empty', async (t) => {
  const { file, store } = await storeIn(t);
  assert.deepEqual(await store.load(), {});
  await mkdir(file);
  await assert.rejects(store.load(), unreadable('EISDIR'));
});

test('load: a torn file or an array: empty, the file set aside as .bad', async (t) => {
  for (const text of ['{"usage": [[1794391200000, 4', '[1, 2]', '42']) {
    const { dir, file, store } = await storeIn(t);
    await writeFile(file, text);
    assert.deepEqual(await store.load(), {}, text);
    assert.deepEqual(await readdir(dir), ['inworld-tts.json.bad'], text);
    assert.equal(await readFile(`${file}.bad`, 'utf8'), text);
  }
});

test('load: a file over 1 MB is unreadable and left in place (never set aside)', async (t) => {
  const { dir, file, store } = await storeIn(t);
  await writeFile(file, JSON.stringify({ usage: [], pad: 'x'.repeat(2 * 1024 * 1024) }));
  await assert.rejects(store.load(), unreadable('too large'));
  assert.deepEqual(await readdir(dir), ['inworld-tts.json']);
});

test('load: a torn file that cannot be set aside (.bad is a folder) is unreadable, left in place', async (t) => {
  const { dir, file, store } = await storeIn(t);
  await writeFile(file, '{"usage": [');
  await mkdir(`${file}.bad`);
  await assert.rejects(store.load(), (err) => err instanceof StoreUnreadable);
  assert.deepEqual((await readdir(dir)).sort(), ['inworld-tts.json', 'inworld-tts.json.bad']);
  assert.equal(await readFile(file, 'utf8'), '{"usage": [');
});
