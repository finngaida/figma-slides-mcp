import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerCommentTools } from '../server/comment-tools.js';
import { CommentsClient } from '../server/comments.js';
import { registerTools } from '../server/tools.js';

const comments = [
  { id: '11', parent_id: '10', message: 'Keep this reply', created_at: '2026-10-29T10:01:00Z' },
  { id: '10', parent_id: '', message: 'Update slide 1', created_at: '2026-10-29T10:00:00Z',
    resolved_at: null, client_meta: { node_id: '2166:414', node_offset: { x: 1, y: 2 } } },
  { id: '21', parent_id: '20', message: 'Resolved reply', created_at: '2026-10-29T09:01:00Z' },
  { id: '20', parent_id: '', message: 'Completed request', created_at: '2026-10-29T09:00:00Z', resolved_at: '2026-10-29T09:30:00Z' }
];

async function setup(t, { env = { FIGMA_ACCESS_TOKEN: 'test' }, bridge = {
  isConnected: () => false, send: () => assert.fail('Canvas bridge should not be used')
}, fetch = async () => Response.json({ comments }) } = {}) {
  const server = new McpServer({ name: 'comments-test', version: '1.0.0' });
  registerCommentTools(server, bridge, new CommentsClient({ env, fetch }));
  const client = new Client({ name: 'comments-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  return client;
}

async function call(client, name, args) {
  const response = await client.callTool({ name, arguments: args });
  return { response, data: JSON.parse(response.content[0].text) };
}

describe('native comment MCP tools', () => {
  it('advertises read-only tools and validates inputs over an actual MCP transport', async t => {
    const client = await setup(t);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['get_comments', 'get_comment_thread']);
    for (const tool of tools) {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.annotations.destructiveHint, false);
      assert.equal(tool.inputSchema.properties.token, undefined);
    }
    const invalid = await client.callTool({ name: 'get_comment_thread', arguments: { fileKey: 'abc123' } });
    assert.equal(invalid.isError, true);
  });

  it('includes resolved threads and all replies by default without the canvas bridge', async t => {
    const client = await setup(t);
    const { response, data } = await call(client, 'get_comments', { fileKey: 'https://www.figma.com/slides/abc123' });
    assert.equal(response.isError, undefined);
    assert.equal(data.fileKey, 'abc123');
    assert.equal(data.totalComments, 4);
    assert.equal(data.commentCount, 4);
    assert.equal(data.threadCount, 2);
    assert.equal(data.threads.find(thread => thread.id === '10').nodeId, '2166:414');
    assert.equal(data.threads.find(thread => thread.id === '10').replies[0].message, 'Keep this reply');
  });

  it('filters resolved threads together with their replies and reports counts', async t => {
    const client = await setup(t);
    const { data } = await call(client, 'get_comments', { fileKey: 'abc123', includeResolved: false });
    assert.equal(data.totalThreads, 2);
    assert.equal(data.totalComments, 4);
    assert.equal(data.threadCount, 1);
    assert.equal(data.commentCount, 2);
    assert.equal(data.threads[0].id, '10');
    assert.equal(data.threads[0].replies[0].id, '11');
  });

  it('keeps orphan replies when unresolved-only filtering is requested', async t => {
    const client = await setup(t, { fetch: async () => Response.json({ comments: [comments[0]] }) });
    const { data } = await call(client, 'get_comments', { fileKey: 'abc123', includeResolved: false });
    assert.equal(data.commentCount, 1);
    assert.equal(data.threads[0].missingRoot, true);
    assert.equal(data.threads[0].resolved, null);
  });

  it('retrieves complete threads from either a root ID or reply ID', async t => {
    const client = await setup(t);
    for (const commentId of ['10', '11']) {
      const { data } = await call(client, 'get_comment_thread', { fileKey: 'abc123', commentId });
      assert.equal(data.thread.id, '10');
      assert.equal(data.thread.replies[0].id, '11');
      assert.equal(data.requestedCommentId, commentId);
    }
  });

  it('returns MCP errors for missing threads', async t => {
    const client = await setup(t);
    const { response, data } = await call(client, 'get_comment_thread', { fileKey: 'abc123', commentId: 'missing' });
    assert.equal(response.isError, true);
    assert.equal(data.error.code, 'COMMENT_NOT_FOUND');
  });

  it('uses the configured default file, with explicit input taking precedence', async t => {
    const seen = [];
    const client = await setup(t, { env: { FIGMA_ACCESS_TOKEN: 'test', FIGMA_FILE_KEY: 'default123' },
      fetch: async url => { seen.push(url.pathname); return Response.json({ comments: [] }); } });
    await call(client, 'get_comments', {});
    await call(client, 'get_comments', { fileKey: 'explicit123' });
    assert.deepEqual(seen, ['/v1/files/default123/comments', '/v1/files/explicit123/comments']);
  });

  it('uses a private plugin file key when available', async t => {
    const client = await setup(t, { bridge: { isConnected: () => true, send: async cmd => {
      assert.equal(cmd, 'getEditorInfo');
      return { fileKey: 'private123' };
    } } });
    const { data } = await call(client, 'get_comments', {});
    assert.equal(data.fileKey, 'private123');
  });

  it('explains how to supply the key when a public/dev plugin cannot expose it', async t => {
    const client = await setup(t, { bridge: { isConnected: () => true, send: async () => ({ fileKey: null }) } });
    const { response, data } = await call(client, 'get_comments', {});
    assert.equal(response.isError, true);
    assert.equal(data.error.code, 'FILE_KEY_REQUIRED');
  });

  it('rejects missing credentials and invalid file keys as actionable MCP errors', async t => {
    const client = await setup(t, { env: {}, fetch: () => assert.fail('Unexpected request') });
    const auth = await call(client, 'get_comments', { fileKey: 'abc123' });
    assert.equal(auth.response.isError, true);
    assert.equal(auth.data.error.code, 'COMMENTS_AUTH_REQUIRED');
    const invalid = await call(client, 'get_comments', { fileKey: 'https://evil.test/slides/abc123' });
    assert.equal(invalid.response.isError, true);
    assert.equal(invalid.data.error.code, 'INVALID_FILE_KEY');
  });

  it('forwards Markdown preference and handles empty files', async t => {
    const client = await setup(t, { fetch: async url => {
      assert.equal(url.searchParams.get('as_md'), 'false');
      return Response.json({ comments: [] });
    } });
    const { data } = await call(client, 'get_comments', { fileKey: 'abc123', asMarkdown: false });
    assert.equal(data.threadCount, 0);
    assert.equal(data.commentCount, 0);
    assert.deepEqual(data.threads, []);
  });

  it('registers the tools in the production tool registry', () => {
    const names = [];
    registerTools({ registerTool: name => names.push(name) }, {});
    assert.ok(names.includes('get_comments'));
    assert.ok(names.includes('get_comment_thread'));
    assert.ok(names.includes('get_slide_grid'));
  });
});

describe('plugin editor metadata', () => {
  it('supports unavailable, restricted, and available fileKey without enabling private APIs', async () => {
    const source = readFileSync(new URL('../plugin/code.js', import.meta.url), 'utf8');
    for (const mode of ['unavailable', 'restricted', 'available']) {
      const figma = { showUI() {}, ui: {}, editorType: 'slides', root: { name: 'Test', children: [{}] } };
      if (mode === 'restricted') Object.defineProperty(figma, 'fileKey', { get() { throw new Error('restricted'); } });
      if (mode === 'available') figma.fileKey = 'private123';
      const context = { figma, __html__: '', console };
      runInNewContext(source, context);
      const info = await context.handlers.getEditorInfo();
      assert.equal(info.fileKey, mode === 'available' ? 'private123' : null);
      assert.equal(info.documentName, 'Test');
      assert.equal(info.pageCount, 1);
    }
  });
});
