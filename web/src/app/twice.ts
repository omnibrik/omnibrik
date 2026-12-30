// Двойное нажатие. Кнопка гаснет только после отрисовки, поэтому второе нажатие успевает раньше.
// Пока то же самое действие в пути, оно ждёт ответа первого: иначе появились бы две заявки или две выплаты.

/** По чему узнаём одинаковые нажатия. null: внутри файл, его содержимого отсюда не видно, поэтому такие не склеиваем. */
function keyOf(v: unknown): string | null {
  let file = false;
  const key = JSON.stringify(v, (_, x) => {
    if (x instanceof Blob || x instanceof FormData) file = true;
    return x;
  });
  return file ? null : (key ?? '');
}

export interface Presses<V, T> {
  send(value: V, run: (value: V) => Promise<T>): Promise<T>;
  /** Ответ пришёл на все одинаковые нажатия сразу, а сообщить о нём нужно один раз. */
  answered(value: V): boolean;
}
export function presses<V, T>(): Presses<V, T> {
  let newest: string | null = null;
  const all = new Map<string, { reply: Promise<T>; left: number }>();
  return {
    send(value, run) {
      const key = keyOf(value);
      // Включили, выключили и снова включили: это три разных действия, склеивать можно только соседние.
      const same = key !== null && newest === key ? all.get(key) : undefined;
      if (same) {
        same.left++;
        return same.reply;
      }
      newest = key;
      const reply = run(value);
      if (key !== null) all.set(key, { reply, left: 1 });
      return reply;
    },
    answered(value) {
      const key = keyOf(value);
      const mine = key === null ? undefined : all.get(key);
      if (mine && --mine.left > 0) return false;
      if (key !== null) all.delete(key);
      return true;
    },
  };
}
