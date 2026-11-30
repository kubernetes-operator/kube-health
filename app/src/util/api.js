// Same-origin JSON API helper. State-changing calls carry the CSRF header the server requires.
export async function api(method, path, body) {
  const r = await fetch('api/v1/' + path, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'x-kh-csrf': '1' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok) throw Object.assign(new Error(data?.error || 'HTTP ' + r.status), { status: r.status, data });
  return data;
}
