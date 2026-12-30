# Add a language

The source text in the code is Russian, and it also serves as the key. A translation is in `shared/src/lang/<language>.json`:

```json
{ "Создать базу": "Create table", "Выдано {n} {n|строка|строки|строк}": "Assigned {n} {n|record|records}" }
```

## Step by step

1. In `shared/src/i18n.ts` add the code to `Lang` and a line to `LANGS`. `forms` says which form of a word to take for each kind of number, `ready: false` hides the language until the translation is finished:

   ```ts
   de: { name: 'Deutsch', locale: 'de-DE', forms: { one: 0, other: 1 }, ready: false },
   ```

2. Create `shared/src/lang/de.json` with the content `{}`.
3. Run `npm run check`: it says how much is translated and which translations are broken.
4. Translate. Take the keys from `en.json`: there you also see how each phrase was understood.
5. Set `ready: true`. From now on the check fails on any missing text, and the language appears in the profile and on the sign-in page.
6. Go through the screens yourself at a width of 390 px: words in another language are longer.

It is easier to translate in portions. The first command puts a numbered list of untranslated texts into a file, the second returns your “number translation” lines to the dictionary:

```sh
node server/scripts/lang/collect.mjs todo web/src/pages/bases 300 de
node server/scripts/lang/collect.mjs put words.txt
```

## Rules of translation

- Placeholders `{name}` are carried over as they are; the number of forms in `{n|…|…}` is different for each language.
- The mark `⟨…⟩` at the end of a key tells apart equal words with different meanings. It does not go into the translation.
- Translate the meaning, keep it short, name a button with a verb. One notion is always one word.

## Where language is more than a dictionary

In some places the code chooses between Russian and everything else: the order of letters and the decimal separator, amounts in words, the words of formulas, made-up names for the sandbox, the initial content. Find them by searching for `lang() ===` and `lang === 'ru'` and decide what your language should do.

## A new text in the code

Any text for a person goes through `tr`:

```tsx
<button>{tr('Создать базу')}</button>
{tr('Выдано {n} {n|строка|строки|строк}', { n })}
```

Do not glue a phrase from pieces: another language has a different word order. If `npm run check` says that the translation will not see a text, the string is not wrapped.
