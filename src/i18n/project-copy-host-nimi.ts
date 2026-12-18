import manifest from './project-copy/catalog.json'

// Nimi novel carriers ship zh-CN and en (matching nimi.app.yaml locales: [en, zh])
// so Desktop managed-web stays cleanly within its 64 MiB uncompressed package budget.
export const projectCopyBuckets = import.meta.glob(
  ['./project-copy/zh-CN/*.json', './project-copy/en/*.json'],
  { import: 'default', query: '?raw' },
)
export const projectCopyBucketPrefix = './project-copy'
export { manifest }
