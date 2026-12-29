import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

const env = process.env;
const repo = env.GITHUB_REPOSITORY;
const kind = process.argv[2];
assert(['control', 'weekly', 'manga'].includes(kind));
const manga = kind === 'manga';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const files = {};
const groups = new Map();
function add(file, group = kind) {
  assert(
    /^[a-zA-Z0-9_./-]+$/.test(file) &&
      !file.includes('..') &&
      !file.startsWith('/'),
  );
  assert(fs.lstatSync(file).isFile());
  const data = fs.readFileSync(file);
  assert(data.length > 0 && data.length <= (manga ? 25 : 32) * 1024 * 1024);
  const entry = { bytes: data.length, sha256: hash(data) };
  files[file] = entry;
  if (!groups.has(group)) groups.set(group, new Set());
  groups.get(group).add(file);
  return entry;
}
if (kind === 'control') {
  const status = read('app-status.json');
  assert(
    typeof status.maintenance === 'boolean' &&
      typeof status.minSupportedVersion === 'string',
  );
  add('app-status.json');
} else if (manga) {
  for (const dir of fs.readdirSync('manga').sort()) {
    assert(/^scp-[a-zA-Z0-9_-]+$/.test(dir));
    for (const name of fs.readdirSync('manga/' + dir).sort()) {
      if (/^([a-zA-Z0-9_-]+\.png|meta\.json)$/.test(name))
        add('manga/' + dir + '/' + name, dir);
    }
  }
} else {
  const root = 'local-data/mobile-v3/';
  for (const lang of fs.readdirSync(root).sort()) {
    const base = root + lang + '/';
    if (!fs.statSync(base).isDirectory()) continue;
    const manifest = base + 'manifest.json';
    const m = read(manifest);
    assert(
      m.fileName ===
        (lang === 'research-board' ? 'board-' : 'catalog-') +
          m.sha256 +
          '.json.gz',
    );
    if (lang !== 'research-board') assert.equal(m.language, lang);
    const body = add(base + m.fileName);
    assert.deepEqual(body, { bytes: m.bytes, sha256: m.sha256 });
    add(manifest);
  }
  assert(
    files[root + 'research-board/manifest.json'] &&
      files[root + 'jp/manifest.json'],
  );
  for (const lang of fs.readdirSync('features').sort()) {
    const file = 'features/' + lang + '/index.json';
    if (!fs.existsSync(file)) continue;
    const index = read(file);
    assert.equal(index.language, lang);
    add(file);
    for (const feature of index.features) {
      const path = feature.coverImage;
      if (!path) continue;
      assert(/^features\/images\/[\w.-]+\.(png|webp)$/.test(path));
      add(path);
      const optimized = path.replace(/\.png$/, '.webp');
      if (fs.existsSync(optimized)) add(optimized);
    }
  }
  assert(files['features/jp/index.json']);
  for (const path of Object.keys(files).filter((p) =>
    p.endsWith('/manifest.json'),
  )) {
    const lang = path.split('/')[2];
    if (lang !== 'research-board')
      assert(
        files['features/' + lang + '/index.json'],
        'Missing features: ' + lang,
      );
  }
}
assert(groups.size > 0);
const tags = {};
for (const [group, paths] of groups) {
  assert(paths.size <= 1000);
  const id = hash(JSON.stringify([...paths].map((p) => [p, files[p]]))).slice(
    0,
    24,
  );
  const tag = 'reader-v1-' + group + '-' + id;
  tags[group] = tag;
  for (const p of paths) {
    files[p].tag = tag;
    files[p].asset = p.replaceAll('/', '--');
  }
  assert.equal(new Set([...paths].map((p) => files[p].asset)).size, paths.size);
}
console.log(kind, Object.keys(files).length, 'files', groups.size, 'groups');
if (process.argv[3] !== 'publish') process.exit(0);
assert(/^hirotakaakita\/scpjpReaderActions(-stg)?$/.test(repo));
const token = env.GH_TOKEN;
assert(token);
const api = 'https://api.github.com/repos/' + repo;
const download = 'https://github.com/' + repo + '/releases/download/';
const auth = {
  Authorization: 'Bearer ' + token,
  Accept: 'application/vnd.github+json',
};
async function request(url, options = {}, missing = false) {
  const r = await fetch(url, {
    signal: AbortSignal.timeout(90000),
    ...options,
  });
  if (missing && r.status === 404) return null;
  if (!r.ok) {
    const message =
      url.startsWith(api) || url.startsWith('https://uploads.github.com/')
        ? (await r.json().catch(() => ({}))).message
        : '';
    throw Error(
      url.split('?')[0] + ' HTTP ' + r.status + ' ' + (message || ''),
    );
  }
  return r;
}
async function github(path, body, missing = false, method = 'POST') {
  const r = await request(
    api + path,
    { headers: auth, ...(body ? { method, body: JSON.stringify(body) } : {}) },
    missing,
  );
  return r && r.json();
}
async function verify(url, entry) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await request(url);
      const data = Buffer.from(await r.arrayBuffer());
      assert(
        data.length === entry.bytes && hash(data) === entry.sha256,
        'Invalid public bytes: ' + url,
      );
      return;
    } catch (e) {
      if (attempt === 3) throw e;
      await wait(2000 * (attempt + 1));
    }
  }
}
const indexName = kind + '.json';
const ref = 'reader-index-v1';
const current = await github(
  '/contents/' + indexName + '?ref=' + ref,
  null,
  true,
);
const previous = current && JSON.parse(Buffer.from(current.content, 'base64'));
const fingerprint = hash(JSON.stringify([files, []]));
// Keep an independent bootstrap asset on Releases for clients without Raw access.
const pointerTag = 'reader-index-v1-' + kind;
async function publishPointer(data) {
  const release = await github('/releases/tags/' + pointerTag, null, true);
  const digest = { bytes: data.length, sha256: hash(data) };
  if (!release) {
    await github('/releases', {
      tag_name: pointerTag,
      target_commitish: 'master',
      name: pointerTag,
      prerelease: true,
      make_latest: 'false',
    });
  } else if (
    release.assets.some(
      (a) => a.name === indexName && a.digest === 'sha256:' + digest.sha256,
    )
  ) {
    return;
  }
  const pointerFile = env.RUNNER_TEMP + '/' + indexName;
  fs.writeFileSync(pointerFile, data);
  execFileSync(
    'gh',
    ['release', 'upload', pointerTag, pointerFile, '--clobber', '--repo', repo],
    {
      env: { PATH: env.PATH, HOME: env.HOME, GH_TOKEN: token },
      stdio: 'inherit',
    },
  );
  await verify(
    download + pointerTag + '/' + indexName + '?v=' + digest.sha256,
    digest,
  );
}
const renew =
  kind === 'control' &&
  Date.now() - Date.parse(previous?.generatedAt) >= 8 * 3600000;
if (
  previous?.fingerprint === fingerprint &&
  env.REVERIFY !== 'true' &&
  !renew
) {
  await publishPointer(Buffer.from(current.content, 'base64'));
  console.log('No change');
  process.exit(0);
}
const index = {
  version: 1,
  repo,
  kind,
  fingerprint,
  mirrors: [], // Retain the v1 index shape for already built clients.
  generatedAt: new Date().toISOString(),
  files,
};
for (const [group, paths] of groups) {
  const tag = tags[group];
  if (
    manga &&
    previous?.files[[...paths][0]]?.tag === tag &&
    env.REVERIFY !== 'true'
  )
    continue;
  let release = await github('/releases/tags/' + tag, null, true);
  if (!release)
    release = await github('/releases', {
      tag_name: tag,
      target_commitish: 'master',
      name: tag,
      prerelease: true,
      make_latest: 'false',
    });
  const existing = new Set();
  for (let page = 1; ; page++) {
    const list = await github(
      '/releases/' + release.id + '/assets?per_page=100&page=' + page,
    );
    list.forEach((a) => existing.add(a.name));
    if (list.length < 100) break;
  }
  // Overlap anonymous verification with the next upload. Serialize writes.
  const checks = [];
  for (const path of paths) {
    const entry = files[path];
    if (!existing.has(entry.asset)) {
      await request(release.upload_url.split('{')[0] + '?name=' + entry.asset, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/octet-stream' },
        body: fs.readFileSync(path),
      });
      await wait(1000);
    }
    checks.push(
      verify(download + tag + '/' + entry.asset, entry).catch((error) => error),
    );
    if (checks.length >= 5) {
      const failed = await checks.shift();
      if (failed) throw failed;
    }
  }
  for (const check of checks) {
    const failed = await check;
    if (failed) throw failed;
  }
  console.log('Verified', tag);
}
const data = Buffer.from(JSON.stringify(index));
assert(data.length < 950000);
const head = await github('/commits/master');
if (head.sha !== env.SOURCE_SHA) {
  const diff = await github('/compare/' + env.SOURCE_SHA + '...' + head.sha);
  const affected = manga
    ? /^manga\//
    : kind === 'control'
      ? /^app-status\.json$/
      : /^(local-data\/mobile-v3|features)\//;
  assert(
    diff.files.length < 300 &&
      !diff.files.some(
        (f) =>
          affected.test(f.filename) || affected.test(f.previous_filename || ''),
      ),
    'Source changed, rerun',
  );
}
const branch = await github('/git/ref/heads/' + ref, null, true);
if (!branch) {
  const tree = await github('/git/trees', {
    tree: [
      {
        path: indexName,
        mode: '100644',
        type: 'blob',
        content: data.toString(),
      },
    ],
  });
  const commit = await github('/git/commits', {
    message: 'Initialize verified reader index',
    tree: tree.sha,
    parents: [],
  });
  await github('/git/refs', { ref: 'refs/heads/' + ref, sha: commit.sha });
} else {
  await github(
    '/contents/' + indexName,
    {
      message: 'Publish verified ' + kind + ' index',
      branch: ref,
      content: data.toString('base64'),
      sha: current?.sha,
    },
    false,
    'PUT',
  );
}
await publishPointer(data);
console.log('Published', kind, fingerprint);
