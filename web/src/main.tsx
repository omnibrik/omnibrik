import '@fontsource-variable/onest/wght.css';
import './styles.css';
import './skins';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { startLang } from './app/lang';
import { startNet } from './app/net';
import { startPhone } from './app/phone';
import { startPlace } from './app/place';
import { startTheme } from './app/theme';
import { startBack } from './ui/back';
import { startCut } from './ui/cut';
import { tr } from '@crm/shared/i18n';

startTheme();
startPhone();
startNet();
startBack();
startCut();
try {
  await startLang();
  await startPlace();
  const { App } = await import('./app/App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
} catch (e) {
  // Самые первые файлы не загрузились: рисовать страницу ещё нечем.
  const box = Object.assign(document.createElement('div'), { className: 'empty' });
  const retry = Object.assign(document.createElement('button'), { className: 'btn primary', textContent: tr('Повторить'), onclick: () => location.reload() });
  box.append(Object.assign(document.createElement('h2'), { textContent: tr('Страница не загрузилась') }), Object.assign(document.createElement('p'), { textContent: tr('Проверьте интернет и попробуйте ещё раз.') }), retry);
  document.getElementById('root')!.replaceChildren(box);
  throw e;
}
