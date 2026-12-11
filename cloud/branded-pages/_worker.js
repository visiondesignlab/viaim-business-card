// Pages forwards the branded hostname to the existing card service with its cookies intact.
const publicOrigin = 'https://cards.viaim.pages.dev';

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin === publicOrigin) return env.CARD.fetch(request);
    if (url.origin === 'https://viaim.pages.dev') {
      return Response.redirect(publicOrigin + url.pathname + url.search, 307);
    }
    return new Response('Not found', { status: 404 });
  }
};
