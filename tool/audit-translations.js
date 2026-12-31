'use strict';
// Run from the repository root after catalog generation. Missing translations
// are a queue, not a reason to make all article updates unavailable.
const fs = require('node:fs');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const { locales, readDictionary, pendingTranslations } = require('../tag-dictionary');
const { LANGUAGES } = require('../languages');
const read = file => JSON.parse(fs.readFileSync(file));
const dictionary = readDictionary('tag-dictionary.json');
const pending = pendingTranslations(dictionary);
const stored = read('tag-translations-pending.json');
const byId = new Map(stored.map(t => [t.id,t]));
assert.equal(byId.size, pending.length);
assert.equal(stored.length, pending.length);
for (const row of pending) assert.deepEqual(byId.get(row.id),row);
const summary = [];
const notices = read('feature-notification-messages.json');
const usage = new Map();
const {branchLocales} = require('../tag-dictionary');
let empty = [], planned = 0, mechanical = 0;
for (const branch of Object.keys(LANGUAGES)) {
  assert.ok(notices[branch]?.trim(), 'Missing feature notification for '+branch);
  const base = 'local-data/mobile-v3/'+branch+'/';
  const pointer = read(base+'manifest.json');
  assert.match(pointer.fileName, /^catalog-[a-f0-9]{64}\.json\.gz$/);
  const rows = JSON.parse(zlib.gunzipSync(fs.readFileSync(base+pointer.fileName))).data;
  for (const row of rows) for (const tag of row.tags || []) {
    const id = tag.id || tag;
    if (!byId.has(id)) continue;
    if (!usage.has(id)) usage.set(id,{count:0,missingUses:0,branches:{}});
    const info=usage.get(id);
    info.count++;
    if (byId.get(id).missing.includes(branchLocales[branch] || branch)) info.missingUses++;
    info.branches[branch]=(info.branches[branch]||0)+1;
  }
  const plan=read('features/planned/'+branch+'.json');
  if (!plan.features.length) empty.push(branch);
  for(const f of plan.features) {
    assert.ok(f.title?.trim() && f.introduction?.trim(),branch+'/'+f.id);
    planned++;
    if (f.title.includes(' × ')) mechanical++;
  }
}
const manga=read('local-data/manga-publications.json').entries;
for(const id of Object.keys(manga)) {
  assert.match(id,/^scp-[a-zA-Z0-9_-]+$/);
  const meta=read('manga/'+id+'/meta.json');
  for(const code of locales) {
    const lang=code.replace('-','_');
    assert.ok(meta.languages.includes(lang) && fs.statSync('manga/'+id+'/'+lang+'.png').size>0,id+'/'+lang);
  }
}
const board=require('../research-board/runtime-delivery').loadAudit('local-data');
const queue=pending.map(({id,aliases,missing})=>({id,aliases,missing,...(usage.get(id)||{count:0,missingUses:0})})).sort((a,b)=>b.missingUses-a.missingUses || b.count-a.count);
summary.push('## Translation coverage', 'Tags awaiting at least one translation: '+pending.length+' / '+Object.keys(dictionary.tags).length,
  'Unresolved identity checks: '+board.identityReview.length,
  'Theme pairs awaiting editorial titles: '+mechanical+' / '+planned,
  'Branches without eligible editions: '+empty.join(', '),
  'Manga checked: '+Object.keys(manga).length+' × '+locales.length,
  'Feature notification branches: '+Object.keys(LANGUAGES).length);
fs.mkdirSync('partial-data',{recursive:true});
fs.writeFileSync('partial-data/translation-review.json',JSON.stringify({queue,review:board.identityReview},null,2)+'\n');
console.log(summary.join('\n'));
if(process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary.join('\n')+'\n');
