import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./publish-reader.mjs', import.meta.url));
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => {
    const full = path.join(root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(
      full,
      typeof value === 'string' ? value : JSON.stringify(value),
    );
  };
  const run = (kind, extra = {}) =>
    spawnSync(process.execPath, [script, kind], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...extra },
    });
  const body = 'test bytes';
  const sha256 = createHash('sha256').update(body).digest('hex');
  for (const name of ['jp', 'research-board']) {
    const prefix = 'local-data/mobile-v3/' + name + '/';
    const fileName =
      (name === 'jp' ? 'catalog-' : 'board-') + sha256 + '.json.gz';
    write(prefix + fileName, body);
    write(prefix + 'manifest.json', {
      language: name,
      bytes: body.length,
      sha256,
      fileName,
    });
    write(prefix + 'old.json.gz', 'unused');
  }
  write('features/jp/index.json', {
    language: 'jp',
    features: [{ coverImage: 'features/images/cover.png' }],
  });
  write('features/images/cover.png', body);
  write('features/images/cover.webp', body);
  write('features/planned/unreleased.json', {});
  write('app-status.json', {
    maintenance: false,
    minSupportedVersion: '1.0.0',
  });
  return { root, write, run, sha256 };
}

test('only active catalogs and referenced public covers are selected', (t) => {
  const { run } = setup(t);
  const result = run('weekly');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /weekly 7 files 1 groups/);
});
test('mismatched catalog hash blocks even a same-size replacement', (t) => {
  const { run, write, sha256 } = setup(t);
  write('local-data/mobile-v3/jp/catalog-' + sha256 + '.json.gz', 'fake bytes');
  assert.notEqual(run('weekly').status, 0);
});
test('reject cover references outside public image directory', (t) => {
  const { run, write } = setup(t);
  write('features/jp/index.json', {
    language: 'jp',
    features: [{ coverImage: 'features/planned/unreleased.json' }],
  });
  assert.notEqual(run('weekly').status, 0);
});
test('missing control fields stop publication', (t) => {
  const { run, write } = setup(t);
  assert.equal(run('control').status, 0);
  write('app-status.json', {});
  assert.notEqual(run('control').status, 0);
});
test('manga grouping is per work and omits editing sources', (t) => {
  const { run, write } = setup(t);
  for (const work of ['scp-002', 'scp-005']) {
    write('manga/' + work + '/ja.png', 'image');
    write('manga/' + work + '/meta.json', {});
    write('manga/' + work + '/source.psd', 'private');
  }
  assert.match(run('manga').stdout, /manga 4 files 2 groups/);
});
