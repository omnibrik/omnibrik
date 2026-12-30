declare module 'virtual:words' {
  type Load = () => Promise<{ default: Record<string, string> }>;
  /** Язык, затем часть перевода: web/words.ts. */
  const words: Record<string, { first: Load; pages: Load; search: Load }>;
  export default words;
}
