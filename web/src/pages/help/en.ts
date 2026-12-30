// English pages from the docs folder.
export default import.meta.glob<string>('../../../../docs/en/**/*.md', { eager: true, query: '?raw', import: 'default' });
