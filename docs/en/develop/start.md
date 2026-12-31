# Your first change

In an hour you will start the project, add a new function to formulas and test it. It is a real small change: it goes through shared code, a test and a translation and shows up on the screens at once.

The interface texts and comments in the code are written in Russian, and English comes from a dictionary. You can write comments in English. How texts work is described below.

## Start it

You need [Node.js 26](https://nodejs.org) and git. The project starts PostgreSQL itself.

```sh
git clone https://github.com/omnibrik/omnibrik-crm.git
cd omnibrik-crm
npm ci
npm run db
npm run server
```

The first start prints a login and a temporary password. To create the system in English, set `CRM_LANG=en` before the first start. In another terminal window start the interface:

```sh
npm run web
```

Open `http://localhost:5180`. The server restarts after every save, and so does the page.

## Find the place

Formula functions are described in one file, `shared/src/expr.ts`. The `shared` folder is common: both the server and the form in the browser count with this code.

Let us add a function `вверх` (up): it rounds up to a whole number. First its name for those who write formulas in English, in the list `ENGLISH`:

```ts
округлить: 'round', вверх: 'roundup',
```

Then the function itself, in `FUNCTIONS`:

```ts
вверх: { args: [1, 1], about: 'вверх(число) до целого', run: ([x]) => Math.ceil(num(x)) },
```

`args` is how many values it takes, `about` is what a person sees in the hint.

## Test it

`server/test/core.test.ts` has a test for formulas. Add a line to it:

```ts
assert.equal(f('вверх(10 / 3)'), 4);
```

And run only that test:

```sh
cd server
node --test --test-name-pattern="формулы" test/core.test.ts
```

Every test file creates its own temporary database, so PostgreSQL must be running (`npm run db`), and your data is safe.

## Translate it

A new text needs an English translation:

```sh
node server/scripts/lang/collect.mjs todo shared/src/expr.ts
```

The command puts a list of untranslated texts into a file. In another file write the line number and the translation, and put them back into the dictionary:

```sh
echo "1 roundup(number) to a whole number" > words.txt
node server/scripts/lang/collect.mjs put words.txt
```

Now the test `english-words.test.ts` passes too: it makes sure that formulas count the same in both languages.

## See it

Open any table, add a field of the type **Formula** and press **Insert function**. Your function is already in the list. It is also in the process builder, in calculators and in the guide for AI agents: they all read the same `FUNCTIONS`.

## Send it

```sh
npm run check
```

The check of types and texts must pass without remarks. Did you change screens? Run `npm run monkey` too: it starts a temporary copy, presses every button in a browser without a window and writes what broke. It needs Edge or Chrome. Then read [`CONTRIBUTING.md`](../../../CONTRIBUTING.md): how to name a branch, what to write in the request and what `git commit -s` is for.

## Where next

- [How it is built](architecture.md): what is where and which rules must not be broken.
- [Add a step type](step.md), [add a field type](field.md), [add a language](language.md).
- Do not want to change the system itself? A [module](../modules.md) may be enough.
