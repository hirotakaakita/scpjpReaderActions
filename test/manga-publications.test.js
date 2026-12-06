const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { updateMangaPublications } = require('../manga-publications');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-publications-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function comic(id, created_at) {
    const folder = path.join(root, 'manga', id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'ja.png'), 'comic image');
    fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ created_at }));
    return folder;
  }
  return { root, comic };
}

test('seed uses comic metadata; later additions and image replacements use publication time', t => {
  const { root, comic } = fixture(t);
  const first = comic('scp-002', '2020-01-01T00:00:00Z');
  assert.equal(updateMangaPublications(root, '2026-01-01T00:00:00Z')[2], '2020-01-01T00:00:00.000Z');
  const file = path.join(root, 'local-data/manga-publications.json');
  const original = fs.readFileSync(file, 'utf8');
  updateMangaPublications(root, '2027-01-01T00:00:00Z');
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  comic('scp-003', '2021-01-01T00:00:00Z');
  assert.equal(updateMangaPublications(root, '2027-01-01T00:00:00Z')[3], '2027-01-01T00:00:00Z');
  fs.writeFileSync(path.join(first, 'ja.png'), 'replacement image');
  assert.equal(updateMangaPublications(root, '2028-01-01T00:00:00Z')[2], '2028-01-01T00:00:00Z');
});

test('thumbnail and metadata changes do not move comics; translations do', t => {
  const { root, comic } = fixture(t);
  const folder = comic('scp-002', '2020-01-01T00:00:00Z');
  updateMangaPublications(root);
  fs.writeFileSync(path.join(folder, 'thumbnail.png'), 'new preview');
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ created_at: '2025-01-01' }));
  assert.equal(updateMangaPublications(root, '2027-01-01T00:00:00Z')[2], '2020-01-01T00:00:00.000Z');
  fs.writeFileSync(path.join(folder, 'en.png'), 'translation');
  assert.equal(updateMangaPublications(root, '2028-01-01T00:00:00Z')[2], '2028-01-01T00:00:00Z');
});

test('missing old dates stay unknown; withdrawn comics disappear from the index', t => {
  const { root, comic } = fixture(t);
  const folder = comic('scp-002');
  assert.equal(updateMangaPublications(root)[2], null);
  fs.unlinkSync(path.join(folder, 'ja.png'));
  assert.deepEqual(updateMangaPublications(root), {});
});
