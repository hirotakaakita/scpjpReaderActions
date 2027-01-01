# Tag dictionary generation

`tag-dictionary.json` is a build input maintained in this repository. The app
does not download it. Each catalog embeds `tags: [{"id": "humanoid", "label":
"人間型"}]`; IDs are used for search/recommendations and labels for display.

Workflow order:

1. Validate the checked-in dictionary before crawling.
2. Crawl pages, excluding underscore-prefixed management tags, language codes,
   and the generic `scp` tag. Cached object tags are accepted too.
3. Run `node prepare-tag-dictionary.js`: discover tags from partial data and
   retained catalogs and register stable IDs.
4. Run `node merge-data.js` to embed the Wiki spelling. Preserve existing
   labels on cached entries. Only recover legacy IDs without readable text
   from dictionary aliases or existing locale labels.
5. Publish catalogs and the dictionary together. New tags require no translations.

Use verified aliases for shared search IDs. Keep existing IDs stable.
Use `tag-label-groups.json` for reviewed weekly theme equivalents with separate IDs.
Matching display text alone does not establish equivalence.

After editing tags, run `node prepare-tag-dictionary.js`, `node mobile-catalog.js`, `node refresh-weekly-features.js`, `node research-board/validate.js` and `node tool/audit-translations.js` from the repository root. The board uses the newest catalog timestamp even when its graph does not change. Publish the updated audit and manifest alongside the language catalogs. Running only the exported article generator leaves those timestamps out of sync.
