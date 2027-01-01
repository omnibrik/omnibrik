// Все шаблоны в одной системе, поставленные в обратном порядке. Сама проверка в config-kit.ts.
import { allAtOnce, shown } from './config-kit.ts';

allAtOnce('наоборот', shown.toReversed());
