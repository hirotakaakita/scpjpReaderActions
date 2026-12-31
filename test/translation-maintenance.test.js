const test=require('node:test'), assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const {extractAuthorCredits}=require('../origin-provenance');
const {selectTargets}=require('../research-board/refresh-identities');
const {locales,readDictionary,restoreTagLabels}=require('../tag-dictionary');
const {localizedFeatureTitle}=require('../generate-weekly-features');
const path=require('node:path');

test('explicit translated credit labels keep the two roles distinct',()=>{
 const dom=new JSDOM('<div class="credit"><p>저자: <a href="https://www.wikidot.com/user:info/w">W</a></p><p>번역자: <a href="https://www.wikidot.com/user:info/t">T</a></p></div>');
 const r=extractAuthorCredits(dom.window.document);
 assert.deepEqual(r.originalAuthors.map(x=>x.id),['w']);
 assert.deepEqual(r.translators.map(x=>x.id),['t']);
 dom.window.close();
});
test('review retry only includes collected pages',()=>{
 const url='https://scp-jp.wikidot.com/test-page',n=[];
 n[8]='other';n[13]=[['jp',url,'test-page']];
 const result=selectTargets({nodes:[n],identityReview:[{url,original:'https://scp-jp.wikidot.com/unseen'}]});
 assert.deepEqual(result.pages.map(p=>p.url),[url]);
 assert.deepEqual(selectTargets({nodes:[n],identityReview:[{url}],hiddenRetiredPageUrls:[url]}).pages,[]);
});
test('localize fallback labels without changing a custom label or tag ID',()=>{
 const dict=readDictionary(path.join(__dirname,'../tag-dictionary.json'));
 const tags=restoreTagLabels([{id:'animal',label:'animal'},{id:'animal',label:'編集済み'}],'jp',dict);
 assert.deepEqual(tags,[{id:'animal',label:'動物'},{id:'animal',label:'編集済み'}]);
 for(const [key,row] of Object.entries(require('../tag-localizations.json'))) {
  for(const locale of locales) assert.ok(row[locale]?.trim(),key+'/'+locale);
 }
});
test('reviewed weekly themes cover all non-Japanese display locales',()=>{
 for(const locale of locales.filter(l=>l!=='ja')) for(const week of require('../features/schedule.json').weeks.slice(0,12)){
  assert.ok(localizedFeatureTitle(locale,week.themeId,''),locale+'/'+week.id);
 }
 assert.equal(localizedFeatureTitle('jp','spatial','監修済み'),'監修済み');
});

test('missing themes require five real matching articles',()=>{
 const {buildEdition}=require('../generate-weekly-features');
 const theme=require('../features/schedule.json').weeks[0];
 const rows=Array.from({length:5},(_,i)=>({itemId:'article-'+i,titleJP:'Title '+i,urlJP:'https://scp-wiki.wikidot.com/test-'+i,descriptionExcerpt:'An anomalous creature looks like a person.',groups:new Set(theme.keys)}));
 assert.equal(buildEdition('en',theme,rows.slice(1),new Map(),{}),null);
 const edition=buildEdition('en',theme,rows,new Map(),{});
 assert.equal(edition.articles.length,5);
 assert.equal(edition.title,'Almost human');
});

test('class translations preserve IDs even if two labels agree',()=>{
 const dict=readDictionary(path.join(__dirname,'../tag-dictionary.json'));
 const {localizeTags}=require('../tag-dictionary');
 const tags=localizeTags(['euclid','euclide'],'ko',dict);
 assert.deepEqual(tags.map(t=>t.id),['euclid','euclide']);
 assert.deepEqual(tags.map(t=>t.label),['유클리드','유클리드']);
});

test('localized weekly introductions cover every UI locale and preserve unedited copy',()=>{
 const {localizedFeatureIntro}=require('../generate-weekly-features');
 for(const locale of locales.filter(l=>l!=='ja')) {
   assert.ok(localizedFeatureIntro(locale,'humanoid-biological','').length>30,locale);
   assert.equal(localizedFeatureIntro(locale,'unknown','original'),'original');
 }
 assert.equal(localizedFeatureIntro('jp','humanoid-biological','既存'),'既存');
});

test('a shared Korean label alone cannot put a French article in the biology theme',()=>{
 const {groups}=require('../generate-weekly-features');
 assert.ok(!groups({tags:['vivant']}).has('biological'));
 assert.ok(groups({tags:['humanoide']}).has('humanoid'));
});
