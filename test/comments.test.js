import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CommentsClient, groupCommentThreads, parseFileKey } from '../server/comments.js';

const token = 'test-token-do-not-disclose';
const root = { id: '10', parent_id: '', message: 'Move the title', user: { id: 'u1', handle: 'Reviewer' },
  created_at: '2026-10-29T10:00:00Z', resolved_at: null, order_id: '1',
  client_meta: { node_id: '2166:414', node_offset: { x: 12, y: 34 }, region_width: 90, region_height: 40 } };
const reply = { id: '11', parent_id: '10', message: 'Keep the font', created_at: '2026-10-29T10:01:00Z' };
const resolved = { id: '20', parent_id: '', message: 'Already done', created_at: '2026-10-29T09:00:00Z',
  resolved_at: '2026-10-29T09:30:00Z', order_id: '2', client_meta: { x: 50, y: 60 } };

describe('Figma file keys', () => {
  it('accepts keys, Slides URLs, and branch URLs without using URL query parameters as keys', () => {
    assert.equal(parseFileKey('  abc123  '), 'abc123');
    assert.equal(parseFileKey('https://www.figma.com/slides/abc123/Deck?node-id=1-2'), 'abc123');
    assert.equal(parseFileKey('https://figma.com/design/abc123/branch/branch123/Deck'), 'branch123');
  });

  it('rejects invalid keys and destinations before any authenticated request', () => {
    for (const value of ['', '../other', 'http://figma.com/slides/abc123',
      'https://figma.com.evil.test/slides/abc123', 'https://evil.test/slides/abc123',
      'https://user:pass@figma.com/slides/abc123', 'https://figma.com:8443/slides/abc123',
      'https://figma.com/settings', 'https://figma.com/slides/abc%2F123',
      'https://figma.com/design/abc123/branch']) {
      assert.throws(() => parseFileKey(value), { code: 'INVALID_FILE_KEY' });
    }
  });
});

describe('comment threads', () => {
  it('keeps complete threads, resolution status, authors, and pin/region metadata', () => {
    const later = { ...reply, id: '12', created_at: '2026-10-29T10:02:00Z' };
    const input = [later, resolved, reply, root];
    const before = JSON.stringify(input);
    const threads = groupCommentThreads(input);
    assert.deepEqual(threads.map(t => t.id), ['10', '20']);
    assert.deepEqual(threads[0].replies.map(r => r.id), ['11', '12']);
    assert.equal(threads[0].user.handle, 'Reviewer');
    assert.deepEqual(threads[0].client_meta, root.client_meta);
    assert.equal(threads[0].nodeId, '2166:414');
    assert.equal(threads[0].resolved, false);
    assert.equal(threads[1].resolved, true);
    assert.equal(threads[1].nodeId, null);
    assert.equal(JSON.stringify(input), before);
  });

  it('preserves orphan replies and leaves missing root status unknown', () => {
    const threads = groupCommentThreads([reply]);
    assert.equal(threads[0].id, '10');
    assert.equal(threads[0].missingRoot, true);
    assert.equal(threads[0].resolved, null);
    assert.equal(threads[0].message, undefined);
    assert.deepEqual(threads[0].replies, [reply]);
  });

  it('returns an empty list for a file without comments', () => {
    assert.deepEqual(groupCommentThreads([]), []);
  });
});

describe('CommentsClient', () => {
  it('uses a server-side PAT and the official endpoint without following redirects', async () => {
    const client = new CommentsClient({ env: { FIGMA_ACCESS_TOKEN: token }, fetch: async (url, options) => {
      assert.equal(String(url), 'https://api.figma.com/v1/files/abc123/comments?as_md=true');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers['X-Figma-Token'], token);
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
      return Response.json({ comments: [root, reply] });
    } });
    assert.deepEqual(await client.getComments('abc123'), [root, reply]);
  });

  it('supports OAuth bearer tokens and plain-text comment requests', async () => {
    const client = new CommentsClient({ env: { FIGMA_OAUTH_TOKEN: token }, fetch: async (url, options) => {
      assert.equal(url.searchParams.get('as_md'), 'false');
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      assert.equal(options.headers['X-Figma-Token'], undefined);
      return Response.json({ comments: [] });
    } });
    assert.deepEqual(await client.getComments('abc123', { asMarkdown: false }), []);
  });

  it('prefers the PAT when both token variables are configured', async () => {
    const client = new CommentsClient({ env: { FIGMA_ACCESS_TOKEN: token, FIGMA_OAUTH_TOKEN: 'other' },
      fetch: async (url, options) => {
        assert.equal(options.headers['X-Figma-Token'], token);
        assert.equal(options.headers.Authorization, undefined);
        return Response.json({ comments: [] });
      } });
    await client.getComments('abc123');
  });

  it('requires credentials without making a network request', async () => {
    const client = new CommentsClient({ env: {}, fetch: () => assert.fail('Unexpected network request') });
    await assert.rejects(client.getComments('abc123'), { code: 'COMMENTS_AUTH_REQUIRED' });
  });

  for (const [status, code] of [[401, 'COMMENTS_FORBIDDEN'], [403, 'COMMENTS_FORBIDDEN'],
    [404, 'COMMENTS_NOT_FOUND'], [429, 'COMMENTS_RATE_LIMITED'], [500, 'COMMENTS_API_ERROR']]) {
    it(`reports HTTP ${status} without echoing the response body`, async () => {
      const client = new CommentsClient({ env: { FIGMA_ACCESS_TOKEN: token }, fetch: async () =>
        new Response(token, { status, headers: { 'retry-after': '30' } }) });
      await assert.rejects(client.getComments('abc123'), error => {
        assert.equal(error.code, code);
        assert.ok(!error.message.includes(token));
        if (status === 429) assert.equal(error.details.retryAfter, '30');
        return true;
      });
    });
  }

  it('does not expose credentials from network errors', async () => {
    const client = new CommentsClient({ env: { FIGMA_ACCESS_TOKEN: token }, fetch: async () => { throw new Error(token); } });
    await assert.rejects(client.getComments('abc123'), error => {
      assert.equal(error.code, 'COMMENTS_NETWORK_ERROR');
      assert.ok(!error.message.includes(token));
      return true;
    });
  });

  it('aborts stalled requests and reports a timeout', async () => {
    const client = new CommentsClient({ env: { FIGMA_ACCESS_TOKEN: token }, timeoutMs: 10,
      fetch: (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }) });
    await assert.rejects(client.getComments('abc123'), { code: 'COMMENTS_TIMEOUT' });
  });

  it('rejects malformed JSON and invalid comment lists', async () => {
    for (const body of ['not json', '{}', '{"comments":{}}', '{"comments":[null]}',
      '{"comments":[{"id":"1"}]}', '{"comments":[{"id":"1","message":"hi","parent_id":12}]}']) {
      const client = new CommentsClient({ env: { FIGMA_ACCESS_TOKEN: token }, fetch: async () => new Response(body) });
      await assert.rejects(client.getComments('abc123'), { code: 'COMMENTS_INVALID_RESPONSE' });
    }
  });
});
