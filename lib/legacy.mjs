const endpoint = 'https://snezhny-byudzhet-wyn055.vercel.app/api/budget';

export function forward(authorization, method, body) {
  const headers = { Authorization: authorization };
  if (method === 'POST') headers['Content-Type'] = 'application/json';
  return fetch(endpoint, { method, headers, body, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(18000) });
}
