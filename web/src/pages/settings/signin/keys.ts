// Разговор с браузером о ключах входа. Ошибки браузера переведены на человеческий язык.
import { startAuthentication, startRegistration, WebAuthnError, type AuthenticationResponseJSON, type RegistrationResponseJSON } from '@simplewebauthn/browser';
import { useMutation } from '@tanstack/react-query';
import { tr } from '@crm/shared/i18n';
import { api, ApiFail } from '../../../app/api';

export { browserSupportsWebAuthn as keysWork } from '@simplewebauthn/browser';

function explain(e: unknown): Error {
  if (e instanceof ApiFail) return e;
  const name = e instanceof WebAuthnError ? ((e.cause as Error | undefined)?.name ?? e.name) : (e as Error).name;
  if (name === 'InvalidStateError') return new Error(tr('Этот ключ уже добавлен'));
  if (name === 'SecurityError') return new Error(tr('Ключ работает только на основном адресе системы. Откройте её по нему'));
  return new Error(tr('Ключ не подтверждён: вы отменили или вышло время. Попробуйте ещё раз'));
}
export async function signWithKey(url: string): Promise<AuthenticationResponseJSON> {
  try {
    return await startAuthentication({ optionsJSON: await api.post(url) });
  } catch (e) {
    throw explain(e);
  }
}
export async function createKey(): Promise<RegistrationResponseJSON> {
  try {
    return await startRegistration({ optionsJSON: await api.post('/signin/ways/key/ask') });
  } catch (e) {
    throw explain(e);
  }
}
/** Как useSend, но ошибка остаётся в форме, а не всплывает внизу. */
export const useStep = <T = unknown, V = void>(send: (value: V) => Promise<T>, onDone: (result: T, value: V) => void) => useMutation<T, Error, V>({ mutationFn: send, onSuccess: onDone });
