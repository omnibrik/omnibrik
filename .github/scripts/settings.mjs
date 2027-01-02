// Образец настроек, который печатает сам мост (ключ -e). Полный разбор YAML ради него не нужен, но глубина отступа в нём разная: у общей части четыре пробела, у части самой сети и у списков по-своему.
/** Пары «путь, значение» по порядку. У раздела значение пустое, описания авторов пропущены. */
export function settingsIn(text) {
  const path = [];
  return text.split('\n').flatMap((line) => {
    const m = /^( *(?:- +)?)("[^"]+"|[\w.@:*-]+):(?:\s+(.*?))?\s*$/.exec(line.replace(/\s#.*$/, ''));
    if (!m) return [];
    while (path.length && path.at(-1).deep >= m[1].length) path.pop();
    path.push({ deep: m[1].length, name: m[2].replaceAll('"', '') });
    return [[path.map((x) => x.name).join('.'), m[3] ?? '']];
  });
}
/** Здесь имена придумываем мы сами, в образце их быть не может. */
const OWN = ['bridge.permissions', 'double_puppet.secrets'];
/** Настройки, которые CRM вписывает мосту, а он о них не знает. Такую он пропускает молча, и вместо нашего ответа действует его обычный. */
export function unknownTo(config, sample) {
  const known = new Set(settingsIn(sample).map(([at]) => at));
  const walk = (x, at) => Object.entries(x).flatMap(([k, v]) => {
    const here = at ? `${at}.${k}` : k;
    return v && typeof v === 'object' && !Array.isArray(v) && !OWN.includes(here) ? walk(v, here) : known.has(here) ? [] : [here];
  });
  return walk(config, '');
}
