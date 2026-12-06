const fs = require('fs');
const path = require('path');
const { stringifyAsciiSafe } = require('./local-crawler');
const { updateMangaPublications } = require('./manga-publications');

const MANGA_DIR = path.join(__dirname, 'manga');
const LOCAL_DATA_DIR = path.join(__dirname, 'local-data');

const MANGA_DIR_NAME_PATTERN = /^scp-(\d+)$/;

// 言語ファイルとして扱わない特殊ファイル（base.png=文字無し全コマ合成、
// thumbnail.png=一覧画面用の1コマ目サムネイル、いずれも言語コードではない）
const NON_LANGUAGE_PNG_NAMES = new Set(['base.png', 'thumbnail.png']);

/**
 * manga/scp-<N>/<lang>.png (base.png, thumbnail.png除く) の実在ファイルから
 * SCP番号(N) -> 利用可能言語コード配列 のマップを作る。
 * meta.jsonのlanguagesは生成予定言語であり実際に生成済みとは限らないため使わない。
 */
function buildMangaLanguageMap() {
  const map = {};
  if (!fs.existsSync(MANGA_DIR)) return map;

  for (const dirName of fs.readdirSync(MANGA_DIR)) {
    const itemDir = path.join(MANGA_DIR, dirName);
    if (!fs.statSync(itemDir).isDirectory()) continue;

    const match = dirName.match(MANGA_DIR_NAME_PATTERN);
    if (!match) {
      console.warn(`manga/${dirName}: "scp-<数字>"形式ではないためスキップします。`);
      continue;
    }

    const languages = fs.readdirSync(itemDir)
      .filter(name => name.endsWith('.png') && !NON_LANGUAGE_PNG_NAMES.has(name))
      .map(name => name.slice(0, -'.png'.length))
      .sort();

    if (languages.length > 0) {
      map[Number(match[1])] = languages;
    }
  }
  return map;
}

/** local-data/ 配下の scp-data.json を再帰的に探す（各言語ディレクトリ＋jp互換の直下コピー） */
function findScpDataFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findScpDataFiles(fullPath));
    } else if (entry.name === 'scp-data.json') {
      results.push(fullPath);
    }
  }
  return results;
}

function canonicalMangaNumber(item) {
  if (item.pageType !== 'scp-series') return null;
  const id = /^scp-series-(\d+)$/.exec(item.itemId || '');
  if (!id || Number(id[1]) !== item.numericItemId) return null;
  try {
    const articlePath = new URL(item.urlJP || item.urlEN).pathname;
    const slug = /^\/scp-(\d+)\/?$/.exec(articlePath);
    return slug && Number(slug[1]) === item.numericItemId
      ? item.numericItemId : null;
  } catch {
    return null;
  }
}

/** 1ファイル分にmangaLanguagesを反映し、変更時はアプリのキャッシュ更新日時も揃える。 */
function applyToFile(filePath, mangaMap, updatedAt = new Date().toISOString(), publications = {}) {
  const json = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(json.data)) return false;

  let changed = false;
  for (const item of json.data) {
    // 派生記事（scp-009-v等）もscp-seriesに含まれる。番号だけで紐づけない。
    const number = canonicalMangaNumber(item);
    const languages = number === null ? undefined : mangaMap[number];
    if (languages) {
      if (JSON.stringify(item.mangaLanguages) !== JSON.stringify(languages)) {
        item.mangaLanguages = languages;
        changed = true;
      }
      if (Object.hasOwn(publications, number)) {
        const date = publications[number];
        if (date && item.mangaUpdatedAt !== date) {
          item.mangaUpdatedAt = date;
          changed = true;
        } else if (!date && item.mangaUpdatedAt !== undefined) {
          delete item.mangaUpdatedAt;
          changed = true;
        }
      }
    } else if (item.mangaLanguages || item.mangaUpdatedAt) {
      // 漫画が取り下げられた場合に古いフラグが残らないようにする
      delete item.mangaLanguages;
      delete item.mangaUpdatedAt;
      changed = true;
    }
  }

  if (changed) {
    const metaPath = path.join(path.dirname(filePath), 'meta.json');
    const meta = fs.existsSync(metaPath)
      ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : null;
    json.timestamp = updatedAt;
    fs.writeFileSync(filePath, stringifyAsciiSafe(json), 'utf8');
    if (meta) {
      meta.lastUpdated = updatedAt;
      fs.writeFileSync(metaPath, stringifyAsciiSafe(meta), 'utf8');
    }
  }
  return changed;
}

function main() {
  const mangaMap = buildMangaLanguageMap();
  console.log(`漫画データを検出: ${Object.keys(mangaMap).length}件`);

  if (!fs.existsSync(LOCAL_DATA_DIR)) {
    console.error('local-data ディレクトリが見つかりません。');
    process.exit(1);
  }

  const files = findScpDataFiles(LOCAL_DATA_DIR);
  const updatedAt = new Date().toISOString();
  const publications = updateMangaPublications(__dirname, updatedAt);
  let updatedFiles = 0;
  for (const file of files) {
    if (applyToFile(file, mangaMap, updatedAt, publications)) {
      updatedFiles++;
      console.log(`更新: ${path.relative(__dirname, file)}`);
    }
  }
  console.log(`完了: ${files.length}ファイル中${updatedFiles}件を更新しました。`);
}

if (require.main === module) {
  main();
}

module.exports = { buildMangaLanguageMap, applyToFile };
