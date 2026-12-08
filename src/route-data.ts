import { defineRouteMiddleware } from '@astrojs/starlight/route-data';

export const onRequest = defineRouteMiddleware(({ locals }) => {
  const route = locals.starlightRoute;
  if (route.id === '404') {
    // The draft flag keeps the entry out of regular routes. Render the error document without a draft notice.
    route.entry = { ...route.entry, data: { ...route.entry.data, draft: false } };
    route.head = route.head.filter(({ attrs }) => attrs?.rel !== 'canonical' && attrs?.property !== 'og:url');
  }
});
