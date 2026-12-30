# Add a step type

First check whether you need a new type. More often a system action is enough: it appears inside the **System action** step, and you do not have to draw a form for it.

## A system action

It fits when a step takes values, does one thing and returns a result.

```ts
import { registerAction } from '../../core/actions.ts';

registerAction({
  id: 'warehouse.reserve',
  name: 'Отложить товар',
  about: 'Записывает, что товар обещан клиенту',
  cap: 'bases',
  inputs: [{ id: 'count', name: 'Сколько', type: 'number', required: true }],
  outputs: [{ id: 'left', name: 'Осталось', type: 'number' }],
  run: async (tx, inputs, ctx) => {
    // tx: the engine's transaction. An error stops the request and shows the reason to a person
    return { left: 0 };
  },
});
```

- `name` and `about` are written in Russian and [translated](language.md) through the dictionary. This one is “Reserve goods”.
- `cap`: the permission the author of the process must have. A process never gives its author more than they can do themselves.
- The work runs in the engine’s transaction, so there must be no requests to the internet here. A long job is put into a queue with `later`.
- The system builds the form, the checks, the dry run and the description for AI agents by itself.

Ready examples are in `server/src/modules/finance/actions.ts` and `access/actions.ts`. An action that only one company needs is better placed in a [module](../modules.md).

## A new step type

You need it when a step has its own branches, waiting or a special form. Take **Calculate from table** (`total`) as a model: it is simple and goes through every place. There are thirteen.

Begin with the type in `shared/src/process.ts` and add it to `Step`. The type check points at four places:

| File | What is there |
|---|---|
| `shared/src/steps.ts` | The name in the list of steps and an empty step, `makeStep` |
| `server/src/modules/engine/steps.ts` | The name of the step in the history, `stepName` |
| `web/src/pages/processes/model/text.ts` | The caption on the diagram |
| `web/src/ui/icons.tsx` | The icon, `KIND_ICON` |

The compiler says nothing about the other nine, so follow the list:

| File | What is there |
|---|---|
| `server/src/modules/processes/schema.ts` | Parsing of a submitted process. Without it the step will not be saved |
| `server/src/modules/engine/steps.ts` | The execution itself, `execute` |
| `shared/src/validate.ts` | Remarks: what is missing |
| `shared/src/publish.ts` | The author’s permissions and checks of references |
| `shared/src/tree.ts` | Which values the step gives to the next ones |
| `shared/src/dry-run.ts` | The dry run |
| `server/src/modules/config/def-map.ts`, `def-text.ts` | Transfer to another system and comparison of versions |
| `web/src/pages/processes/builder/Panel.tsx` | The form on the right |
| `web/src/pages/processes/model/edit.ts` | What to fix when a neighboring step is deleted |

To find all the places at once, search for `'total'` in `shared`, `server` and `web`.

## Rules of the engine

- A step may run again after a failure. The second time it must neither send a letter nor move money.
- Everything inside a step goes in one transaction. Requests outside go to a queue, and only through `sendHttp`: it closes the internal network and keeps silent in the sandbox.
- Published processes work for years. A new field of a step is optional, and its absence means the earlier behavior.

## Check it

- An engine test: the step ran, the server went down in the middle, the step ran again.
- A draft with the new step passes **Check**, **Dry run** and publishing.
- The process is exported to a file and imported into an empty system.
- `npm run check`.
