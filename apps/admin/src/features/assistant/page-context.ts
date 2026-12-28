import type { PageContext } from './types';

const ENTITY = {
  items: 'item',
  documents: 'document',
  customers: 'customer',
  suppliers: 'supplier',
} as const;

/** What the person is looking at: the route, and the entity when the route is `/items/:id` and friends. */
export function pageContext(pathname: string): PageContext {
  const m = /^\/(items|documents|customers|suppliers)\/([^/]+)\/?$/.exec(pathname);
  if (!m || m[2] === 'new') return { route: pathname };
  return { route: pathname, entity: ENTITY[m[1] as keyof typeof ENTITY], entity_id: decodeURIComponent(m[2]!) };
}
