// Русские страницы из папки docs. Отдельный файл на язык: в браузер уходит только выбранный.
export default import.meta.glob<string>('../../../../docs/ru/**/*.md', { eager: true, query: '?raw', import: 'default' });
