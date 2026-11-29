/**
 * Imported first by every test helper. Replaces `fetch` with a function that refuses any request to a host other than the
 * in-process app, so a test can never call a live payment gateway, even by mistake. Tests that need a gateway use the
 * in-page simulator or a fake `fetch` they pass in.
 */
const real = globalThis.fetch;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname.endsWith('.test') || url.hostname === 'localhost') return real(input, init);
  throw new Error(`Network access is blocked in tests: ${url.host}`);
}) as typeof fetch;

export const networkGuardInstalled = true;
