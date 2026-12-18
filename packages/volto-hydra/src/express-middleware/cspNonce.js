/**
 * The page's scripts carry the nonce of the Content Security Policy the proxy
 * in front of the admin sends.
 *
 * Volto writes two inline scripts into every page (`window.env` and
 * `window.__data`), so without a nonce the admin's policy has to allow
 * `'unsafe-inline'` scripts, and then it allows an injected one too. A proxy
 * that adds a policy with a fresh `'nonce-…'` per request also sends that
 * policy to the admin, as the request's own `Content-Security-Policy` header,
 * the way Next.js takes its nonce. This reads the nonce from there, and the
 * Html shadow (customizations/volto/helpers/Html/Html.jsx) puts it on each
 * script it writes. With `'strict-dynamic'` in the policy, the chunks those
 * scripts load are allowed too.
 *
 * The nonce is kept for the rest of the request in an AsyncLocalStorage, since
 * Volto's server renders Html with props of its own, and no request. Html
 * reads it through requestNonce.js, which this sets up when it loads. A
 * request without the header has no nonce, and its scripts none.
 */
import { AsyncLocalStorage } from 'async_hooks';
import { setNonceSource } from './requestNonce';

const requestNonce = new AsyncLocalStorage();

// A nonce is base64 (or base64url), as the CSP spec writes it; nginx's
// $request_id is hex, which is a subset.
const NONCE = /^'nonce-([A-Za-z0-9+/_=-]+)'$/;

/**
 * The nonce in a policy's script-src, or its default-src when it has no
 * script-src, as Next.js reads one. Undefined when there is none.
 */
export function nonceFromPolicy(policy) {
  if (typeof policy !== 'string') return undefined;
  const directives = new Map();
  for (const directive of policy.split(';')) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name && !directives.has(name.toLowerCase())) {
      directives.set(name.toLowerCase(), sources);
    }
  }
  const sources =
    directives.get('script-src') ?? directives.get('default-src') ?? [];
  for (const source of sources) {
    const match = NONCE.exec(source);
    if (match) return match[1];
  }
  return undefined;
}

/** The nonce of the request being rendered, if its policy has one. */
export function currentNonce() {
  return requestNonce.getStore()?.nonce;
}
setNonceSource(currentNonce);

export function cspNonce(req, res, next) {
  const nonce = nonceFromPolicy(req.headers['content-security-policy']);
  requestNonce.run({ nonce }, next);
}
cspNonce.id = 'inka-csp-nonce';
