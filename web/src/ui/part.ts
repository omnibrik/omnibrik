// Часть страницы, которая загружается, только когда понадобилась. На слабом телефоне это главное: сначала открывается то, на что нажали.
import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { pageWords } from '../app/lang';

type Props<T> = T extends (props: infer P) => unknown ? P : never;
type Part = <M, K extends keyof M>(load: () => Promise<M>, name: K) => LazyExoticComponent<ComponentType<Props<M[K]>>>;

/** То, что открывается сразу после входа. Перевод для этих страниц загружен заранее: web/words.ts. */
export const first: Part = (load, name) => lazy(async () => ({ default: (await load())[name] as never }));
/** part(() => import('./Builder'), 'Builder'). Вокруг нужен Suspense, у самих страниц он уже есть. */
export const part: Part = (load, name) => first(() => pageWords().then(load), name);
