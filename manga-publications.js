const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Persist content fingerprints so weekly crawls never make old comics new.
// Old editions are seeded from the comic's own generation metadata, never
// article crawl dates or checkout mtimes. Future additions/replacements use now.
function updateMangaPublications(root, now = new Date().toISOString()) {
  const file = path.join(root, 'local-data/manga-publications.json');
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  if (previous && (previous.schemaVersion !== 1 || !previous.entries)) {
    throw new Error('Invalid manga publication index');
  }
  const directory = path.join(root, 'manga');
  const entries = {};
  for (const name of fs.existsSync(directory) ? fs.readdirSync(directory).sort() : []) {
    if (!/^scp-\d+$/.test(name)) continue;
    const folder = path.join(directory, name);
    if (!fs.statSync(folder).isDirectory()) continue;
    const images = fs.readdirSync(folder).filter(f =>
      /^[a-zA-Z_-]+\.png$/.test(f) && !['base.png', 'thumbnail.png'].includes(f)).sort();
    if (!images.length) continue;
    const hash = crypto.createHash('sha256');
    for (const image of images) {
      hash.update(image + '\0');
      hash.update(crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, image))).digest());
    }
    const fingerprint = hash.digest('hex');
    const old = previous?.entries[name];
    let updatedAt = old?.updatedAt ?? null;
    if (old?.fingerprint !== fingerprint) {
      if (previous) {
        updatedAt = now;
      } else {
        const metaFile = path.join(folder, 'meta.json');
        const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
        const timestamp = meta.updated_at ?? meta.created_at;
        updatedAt = Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : null;
      }
    }
    entries[name] = { fingerprint, updatedAt };
  }
  const index = { schemaVersion: 1, entries };
  const text = JSON.stringify(index, null, 2) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  return Object.fromEntries(Object.entries(entries).map(([id, value]) => [Number(id.slice(4)), value.updatedAt]));
}

module.exports = { updateMangaPublications };
