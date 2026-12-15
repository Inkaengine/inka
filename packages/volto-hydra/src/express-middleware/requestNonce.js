/**
 * The nonce of the request being rendered, for the Html shadow
 * (customizations/volto/helpers/Html/Html.jsx).
 *
 * Html is in the client bundle too (Volto's helpers barrel exports it), so it
 * can't import the middleware, which uses Node's async_hooks. The middleware
 * (cspNonce.js), loaded on the server only, sets where the nonce comes from.
 * Elsewhere there is none.
 */
let source = () => undefined;

export function setNonceSource(getNonce) {
  source = getNonce;
}

export function requestNonce() {
  return source();
}
