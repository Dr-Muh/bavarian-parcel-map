const ATLAS_SEARCH = 'https://services.atlas.bayern.de/search/type/cp/searchText/';
const DEFAULT_ORIGINS = ['https://dr-muh.github.io', 'http://localhost:8765'];

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS.join(','))
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function corsHeaders(origin, allowed) {
  if (!allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin',
  };
}

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

async function searchAtlas(term) {
  let upstream;
  try {
    upstream = await fetch(`${ATLAS_SEARCH}${encodeURIComponent(term)}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error('BayernAtlas search could not be reached.');
  }
  if (!upstream.ok) throw new Error(`BayernAtlas search returned HTTP ${upstream.status}.`);

  let candidates;
  try {
    candidates = await upstream.json();
  } catch {
    throw new Error('BayernAtlas returned invalid JSON.');
  }
  if (!Array.isArray(candidates)) throw new Error('BayernAtlas returned an invalid result.');
  return candidates;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = allowedOrigins(env);
    const headers = corsHeaders(origin, allowed);
    const url = new URL(request.url);

    if (!allowed.includes(origin)) return json({ error: 'Origin not allowed.' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const isHealthCheck = request.method === 'GET' && url.pathname === '/health';
    const isParcelCheck = request.method === 'POST' && url.pathname === '/check';
    if (!isHealthCheck && !isParcelCheck) {
      return json({ error: 'Not found.' }, 404, headers);
    }
    if (!env.PASSPHRASE || env.PASSPHRASE.length < 16) {
      return json({ error: 'Worker passphrase is not configured.' }, 503, headers);
    }
    if (request.headers.get('Authorization') !== `Bearer ${env.PASSPHRASE}`) {
      return json({ error: 'Unauthorized.' }, 401, headers);
    }

    if (isHealthCheck) {
      try {
        await searchAtlas('healthcheck');
        return json({ worker: 'ok', bayernAtlasSearch: 'ok' }, 200, headers);
      } catch (err) {
        return json({ error: err.message }, 502, headers);
      }
    }

    let input;
    try {
      input = await request.json();
    } catch {
      return json({ error: 'Expected a JSON request body.' }, 400, headers);
    }
    const gemarkung = typeof input?.gemarkung === 'string' ? input.gemarkung.trim() : '';
    const flurstueck = typeof input?.flurstueck === 'string' ? input.flurstueck.trim() : '';
    if (!gemarkung || !flurstueck || gemarkung.length > 100 || flurstueck.length > 32
      || /[\u0000-\u001f]/.test(gemarkung + flurstueck)) {
      return json({ error: 'Enter a Gemarkung and a valid-length Flurstück number.' }, 400, headers);
    }

    const term = `${gemarkung} ${flurstueck.replace(/\s*\/\s*/g, ' ')}`;
    let candidates;
    try {
      candidates = await searchAtlas(term);
    } catch (err) {
      return json({ error: err.message }, 502, headers);
    }

    return json(candidates.slice(0, 30).map((candidate) => ({
      id: String(candidate?.id ?? ''),
      attrs: {
        label: String(candidate?.attrs?.label ?? ''),
        coordinate: Array.isArray(candidate?.attrs?.coordinate) ? candidate.attrs.coordinate.slice(0, 2) : null,
      },
    })), 200, headers);
  },
};
