const fs = require('node:fs');
const crypto = require('node:crypto');
const { publicTags, publicTagEntries } = require('./public-tags');

const locales = ['ru', 'en', 'ja', 'zh', 'cs', 'de', 'es', 'fr', 'it', 'ko', 'pl', 'pt', 'th', 'uk', 'vi', 'zh-Hant'];
const branchLocales = { jp: 'ja', cn: 'zh', ua: 'uk', vn: 'vi', 'zh-tr': 'zh-Hant', int: 'en' };
for (const [code,site] of Object.entries(require('./additional-sites.json'))) {
  branchLocales[code]=site.uiLocale;
  if (!locales.includes(site.uiLocale)) locales.push(site.uiLocale);
}
function readDictionary(file) {
  const dictionary = JSON.parse(fs.readFileSync(file, 'utf8'));
  indexDictionary(dictionary);
  return dictionary;
}
function indexDictionary(dictionary) {
  if (dictionary.version !== 1 || !dictionary.tags || Array.isArray(dictionary.tags)) {
    throw new Error('Invalid tag dictionary schema');
  }
  const index = new Map();
  for (const [id, entry] of Object.entries(dictionary.tags)) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || !Array.isArray(entry.aliases) ||
        !entry.labels || typeof entry.labels !== 'object' || Array.isArray(entry.labels)) {
      throw new Error(`Invalid tag entry: ${id}`);
    }
    for (const [locale, label] of Object.entries(entry.labels)) {
      if (!locales.includes(locale) || typeof label !== 'string' || !label.trim()) {
        throw new Error(`Invalid tag label: ${id}/${locale}`);
      }
    }
    for (const alias of [id, ...entry.aliases]) {
      if (typeof alias !== 'string' || !publicTags([alias]).length) {
        throw new Error(`Invalid tag alias: ${id}`);
      }
      const value = alias.trim();
      if (index.has(value) && index.get(value) !== id) {
        throw new Error(`Ambiguous tag alias: ${value}`);
      }
      index.set(value, id);
    }
  }
  return index;
}
function updateDictionary(dictionary, values) {
  const index = indexDictionary(dictionary);
  for (const value of publicTags(values).sort()) {
    if (index.has(value)) continue;
    // Unknown tags keep stable IDs. Do not guess cross-language equivalence.
    let id = /^[a-z][a-z0-9_-]*$/.test(value) ? value :
      `tag-${crypto.createHash('sha256').update(value).digest('hex').slice(0, 24)}`;
    if (dictionary.tags[id]) throw new Error(`Tag ID collision: ${id}`);
    dictionary.tags[id] = { aliases: [value], labels: {} };
    index.set(value, id);
    index.set(id, id);
  }
  return dictionary;
}
function localizeTags(values, branch, dictionary, index = indexDictionary(dictionary)) {
  const result = new Map();
  for (const tag of publicTagEntries(values)) {
    const value = typeof tag === 'string' ? tag : tag.id;
    const id = index.get(value);
    if (!id) throw new Error('Prepare tag dictionary before merging: '+value);
    // A Wiki spelling is evidence even when it happens to match the search ID.
    const label = readable(tag.label) || readable(value) || fallback(dictionary.tags[id], branch, id);
    if (!result.has(id) || result.get(id).label === id) result.set(id, { id, label });
  }
  return [...result.values()];
}
function readable(value) {
  return typeof value === 'string' && value.trim() && !/^tag-[a-f0-9]{24}$/.test(value.trim()) ? value : null;
}
function fallback(entry, branch, id) {
  const alias = entry?.aliases.find(readable);
  return (readable(id) ? entry?.labels[branchLocales[branch] || branch] : alias) || alias || id;
}
// Only legacy ID-only records need dictionary recovery.
function restoreTagLabels(values, branch, dictionary, index = indexDictionary(dictionary), storedLabels = {}) {
  return values.map(value => {
    const id = typeof value === 'string' ? value : value?.id;
    if (typeof id !== 'string' || readable(value.label)) return value;
    const label = readable(storedLabels?.[id]) || fallback(dictionary.tags[index.get(id)], branch, id);
    return typeof value === 'string' ? { id, label } : { ...value, label };
  });
}
function saveDictionary(file, dictionary) {
  indexDictionary(dictionary);
  const sorted = { version: 1, tags: Object.fromEntries(
    Object.entries(dictionary.tags).sort(([a], [b]) => a.localeCompare(b, 'en'))) };
  fs.writeFileSync(file, JSON.stringify(sorted, null, 2) + '\n');
}
module.exports = { branchLocales, locales, readDictionary, indexDictionary, updateDictionary,
  localizeTags, restoreTagLabels, saveDictionary };
