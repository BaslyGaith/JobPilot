export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch avec délai maximum, en-têtes de navigateur, et limite de taille. */
export async function fetchText(url, { timeoutMs = 12000, method = 'GET', body, headers = {}, maxBytes = 2_000_000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      body,
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.5',
        ...headers,
      },
    });
    const type = res.headers.get('content-type') || '';
    const finalUrl = res.url || url;
    if (!res.ok) return { ok: false, status: res.status, url: finalUrl, text: '' };
    if (!/text|json|xml/i.test(type)) return { ok: false, status: res.status, url: finalUrl, text: '', type };
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: true, status: res.status, url: finalUrl, type, text: buf.subarray(0, maxBytes).toString('utf8') };
  } catch (err) {
    return { ok: false, status: 0, url, text: '', error: err.name === 'AbortError' ? 'délai dépassé' : err.message };
  } finally {
    clearTimeout(timer);
  }
}
