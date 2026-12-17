import { createHash } from 'node:crypto';
import { BlobPreconditionFailedError, get, put } from '@vercel/blob';
import { changeData } from '../lib/change-budget.mjs';
import { forward } from '../lib/legacy.mjs';
import { validate } from '../public/model.js';

const storageOptions = { access: 'private' };
const maxBytes = 2_000_000;

function reply(status, data) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function readBlob(path) {
  // Compressed responses carry a weak ETag that conditional writes reject.
  return get(path, { ...storageOptions, useCache: false, headers: { 'Accept-Encoding': 'identity' } });
}

async function readLegacy(authorization) {
  const response = await forward(authorization, 'GET');
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Legacy read failed');
  return validate(await response.json());
}

async function readChange(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) return { error: reply(413, { error: 'size' }) };
    chunks.push(chunk);
  }
  try {
    return { change: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { error: reply(400, { error: 'invalid' }) };
  }
}

async function save(path, authorization, change) {
  let blob = await readBlob(path);
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = blob ? validate(await new Response(blob.stream).json()) : await readLegacy(authorization);
    let updated;
    try {
      updated = changeData(current, change);
    } catch {
      return reply(400, { error: 'invalid' });
    }
    if (!updated) return reply(404, { error: 'missing' });
    const body = JSON.stringify(updated);
    if (Buffer.byteLength(body) > maxBytes) return reply(413, { error: 'size' });
    if (blob && body === JSON.stringify(current)) return reply(200, updated);

    try {
      await put(path, body, {
        ...storageOptions,
        contentType: 'application/json',
        addRandomSuffix: false,
        ...(blob ? { ifMatch: blob.blob.etag } : { allowOverwrite: false })
      });
      return reply(200, updated);
    } catch (error) {
      const latest = await readBlob(path);
      if (!(error instanceof BlobPreconditionFailedError) && (!latest || latest.blob.etag === blob?.blob.etag)) throw error;
      blob = latest;
    }
  }
  return reply(409, { error: 'conflict' });
}

export default {
  async fetch(request) {
    if (!['GET', 'POST'].includes(request.method)) return reply(405, { error: 'method' });
    const authorization = request.headers.get('authorization');
    if (!/^Bearer [0-9a-f]{48}$/.test(authorization ?? '')) return reply(401, { error: 'code' });
    const id = createHash('sha256').update(authorization.slice(7)).digest('hex');
    const path = 'budgets/' + id + '.json';
    try {
      if (request.method === 'GET') {
        const blob = await readBlob(path);
        const data = blob ? validate(await new Response(blob.stream).json()) : await readLegacy(authorization);
        return data ? reply(200, data) : reply(404, { error: 'missing' });
      }
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply(415, { error: 'content-type' });
      const { change, error } = await readChange(request);
      return error ?? await save(path, authorization, change);
    } catch (error) {
      console.error('Budget storage request failed', error.name);
      return reply(502, { error: 'unavailable' });
    }
  }
};
