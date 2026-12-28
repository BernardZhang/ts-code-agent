import { z } from 'zod';

export function isConversationRoute(method: string, path: string) {
  const [route, query, ...extra] = path.split('?');
  if (!route || extra.length) {
    return false;
  }
  const parts = route.split('/');
  if (
    method === 'POST' &&
    query === undefined &&
    (route === '/conversations' || route === '/conversation-references')
  ) {
    return true;
  }
  if (method === 'GET' && route === '/conversations') {
    return (
      query === undefined ||
      (query.startsWith('cursor=') &&
        z.uuid().safeParse(query.slice(7)).success)
    );
  }
  if (
    parts[0] !== '' ||
    parts[1] !== 'conversations' ||
    !z.uuid().safeParse(parts[2]).success
  ) {
    return false;
  }
  if (method === 'GET' && parts.length === 3) {
    return (
      query === undefined ||
      (/^before=[1-9][0-9]*$/u.test(query) &&
        Number.isSafeInteger(Number(query.slice(7))))
    );
  }
  if (method !== 'POST' || query !== undefined || parts[3] !== 'turns') {
    return false;
  }
  return (
    parts.length === 4 ||
    (parts.length === 6 &&
      z.uuid().safeParse(parts[4]).success &&
      (parts[5] === 'cancel' || parts[5] === 'actions'))
  );
}
