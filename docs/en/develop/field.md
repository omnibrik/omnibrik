# Add a field type

You need a new type when a value is stored, checked or compared in its own way. If it is the same string with a different check, a setting of the text field is enough.

## The places you cannot skip

Add the name to `FieldType` in `shared/src/fields.ts`. The type check points at three places:

| Where | What to decide |
|---|---|
| `FIELD_TYPES` in `shared/src/fields.ts` | The name for a person |
| `parseValue` in the same file | How to bring input to the stored form and what to say about an error |
| `TYPE_ICONS` in `web/src/pages/bases/data.ts` | The icon |

Go through the rest as well, the compiler will not mention them:

| File | What is there |
|---|---|
| `shared/src/fields.ts` | `opsFor`: which conditions fit. `toHuman`: the value for formulas and text |
| `web/src/ui/fields.tsx` | `FieldInput` and `FieldValue`: enter and show |
| `server/src/core/filter-sql.ts` | Filtering and sorting in SQL |
| `server/src/modules/bases/structure.ts` | Field settings and changing the type of a filled field |
| `server/src/modules/bases/import.ts`, `export.ts` | Import from a spreadsheet and export |
| `server/src/modules/api/names.ts` | How the value looks in the API |
| `server/src/modules/engine/values.ts` | Conversion between types in a process |
| `server/src/modules/papers/reader.ts` | How the value is printed in a document |
| `server/src/modules/sandbox/mask.ts` | What replaces personal data in the sandbox |

Take a type similar to yours (`email` for a string, `multi` for a list) and search for every place where it is mentioned.

## Rules

- A stored value must always be readable. How values are stored is described next to `FIELD_TYPES`; describe yours there too.
- An empty value is not stored: the record simply has no such key.
- An older program will meet the unknown type through the API. A type name that has been released must not change.
- If the value is personal or secret, see how `secret` is made: it is closed in search, exports, the log, reports and emails.

## Check it

A test: enter a right and a wrong value, find by it, sort by it, export and import it back, read it through the API. Then look at the field yourself: in the table, in the card, in a process form and on a phone.
