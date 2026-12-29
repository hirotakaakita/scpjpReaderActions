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
const destinations = [];
function storage(prefix, endpoint, region) {
  const bucket = env[prefix + '_BUCKET'];
  const base = env[prefix + '_URL'];
  if (!bucket && !base) return;
  assert(bucket && base && /^https:\/\/[\w.-]+$/.test(base));
  const key = env[prefix + '_ACCESS_KEY_ID'],
    secret = env[prefix + '_SECRET_ACCESS_KEY'];
  assert(key && secret);
  const runAws = (...args) =>
    execFileSync(
      'aws',
      [...args, '--endpoint-url', endpoint, '--region', region],
      {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        env: {
          PATH: env.PATH,
          HOME: env.HOME,
          AWS_ACCESS_KEY_ID: key,
          AWS_SECRET_ACCESS_KEY: secret,
          AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
          AWS_PAGER: '',
        },
      },
    );
  const upload = (src, path, cache) =>
    runAws(
      's3',
      'cp',
      src,
      's3://' + bucket + '/' + path,
      '--only-show-errors',
      '--cache-control',
      cache,
      '--content-type',
      path.endsWith('.json') ? 'application/json' : 'application/octet-stream',
    );
  function checkSpace() {
    // Dedicated buckets only. Leave headroom for indexes and overlapping control updates.
    const contents =
      JSON.parse(
        runAws(
          's3api',
          'list-objects-v2',
          '--bucket',
          bucket,
          '--query',
          'Contents[].[Key,Size]',
          '--output',
          'json',
        ),
      ) || [];
    const sizes = new Map(contents);
    for (const entry of Object.values(files))
      sizes.set(entry.tag + '/' + entry.asset, entry.bytes);
    const projected = [...sizes.values()].reduce((n, size) => n + size, 0);
    const limit = prefix === 'YANDEX' ? 900000000 : 9000000000;
    console.log(prefix, 'projected bytes', projected);
    assert(
      projected <= limit,
      prefix + ' storage budget exceeded. Review retained generations.',
    );
  }
  destinations.push({ base, upload, checkSpace });
}
if (!manga) {
  if (env.R2_BUCKET) assert(/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID));
  storage(
    'R2',
    'https://' + env.CLOUDFLARE_ACCOUNT_ID + '.r2.cloudflarestorage.com',
    'auto',
  );
  storage('YANDEX', 'https://storage.yandexcloud.net', 'ru-central1');
}
const pages = manga && env.PAGES_PROJECT;
if (pages)
  assert(env.CLOUDFLARE_API_TOKEN && /^https:\/\/[\w.-]+$/.test(env.PAGES_URL));
const indexName = kind + '.json';
const ref = 'reader-index-v1';
const current = await github(
  '/contents/' + indexName + '?ref=' + ref,
  null,
  true,
);
const previous = current && JSON.parse(Buffer.from(current.content, 'base64'));
const mirrors = destinations.map((d) => d.base);
if (pages) mirrors.push(env.PAGES_URL);
const fingerprint = hash(JSON.stringify([files, mirrors]));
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
if (kind === 'weekly') for (const d of destinations) d.checkSpace();
const index = {
  version: 1,
  repo,
  kind,
  fingerprint,
  mirrors,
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
    for (const d of destinations) {
      const object = tag + '/' + entry.asset;
      d.upload(path, object, 'public,max-age=31536000,immutable');
      await verify(d.base + '/' + object, entry);
    }
  }
  for (const check of checks) {
    const failed = await check;
    if (failed) throw failed;
  }
  console.log('Verified', tag);
}
if (pages) {
  const root = fs.mkdtempSync(env.RUNNER_TEMP + '/pages-');
  for (const path of Object.keys(files)) {
    fs.mkdirSync(root + '/' + path.slice(0, path.lastIndexOf('/')), {
      recursive: true,
    });
    fs.copyFileSync(path, root + '/' + path);
  }
  execFileSync(
    'npx',
    [
      '--yes',
      'wrangler@4.54.0',
      'pages',
      'deploy',
      root,
      '--project-name',
      pages,
      '--branch',
      'production',
    ],
    {
      stdio: 'inherit',
      env: {
        PATH: env.PATH,
        HOME: env.HOME,
        CI: 'true',
        CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
      },
    },
  );
  for (const [p, e] of Object.entries(files))
    await verify(env.PAGES_URL + '/' + p, e);
}
const data = Buffer.from(JSON.stringify(index));
assert(data.length < 950000);
const tmp = env.RUNNER_TEMP + '/' + indexName;
fs.writeFileSync(tmp, data);
const digest = { bytes: data.length, sha256: hash(data) };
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
for (const d of destinations) {
  d.upload(tmp, indexName, 'no-cache,max-age=0,must-revalidate');
  await verify(d.base + '/' + indexName, digest);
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
