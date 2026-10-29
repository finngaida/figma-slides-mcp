const API_ORIGIN = 'https://api.figma.com';

export class CommentsError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function parseFileKey(value) {
  let key = typeof value === 'string' ? value.trim() : '';
  if (key.startsWith('https://')) {
    let url;
    try { url = new URL(key); } catch { /* rejected below */ }
    const parts = url?.pathname.split('/').filter(Boolean) || [];
    if (!url || !['figma.com', 'www.figma.com'].includes(url.hostname) ||
        url.port || url.username || url.password ||
        !['slides', 'design', 'file', 'board'].includes(parts[0])) {
      throw new CommentsError('INVALID_FILE_KEY', 'Use a Figma file key or an https://www.figma.com file URL.');
    }
    key = parts[2] === 'branch' ? parts[3] : parts[1];
  }
  if (!key || !/^[A-Za-z0-9_-]+$/.test(key)) {
    throw new CommentsError('INVALID_FILE_KEY', 'Use a Figma file key or an https://www.figma.com file URL.');
  }
  return key;
}

export class CommentsClient {
  constructor({ env = process.env, fetch = globalThis.fetch, timeoutMs = 15000 } = {}) {
    this.env = env;
    this.fetch = fetch;
    this.timeoutMs = timeoutMs;
  }

  async getComments(fileKey, { asMarkdown = true } = {}) {
    const key = parseFileKey(fileKey);
    const personalToken = this.env.FIGMA_ACCESS_TOKEN?.trim();
    const oauthToken = this.env.FIGMA_OAUTH_TOKEN?.trim();
    if (!personalToken && !oauthToken) {
      throw new CommentsError('COMMENTS_AUTH_REQUIRED',
        'Set FIGMA_ACCESS_TOKEN (personal access token) or FIGMA_OAUTH_TOKEN in the MCP server environment with file_comments:read access, then restart the server. The canvas bridge does not provide REST authentication. Do not paste tokens into tool arguments.');
    }

    const headers = { Accept: 'application/json' };
    if (personalToken) headers['X-Figma-Token'] = personalToken;
    else headers.Authorization = `Bearer ${oauthToken}`;

    const url = new URL(`/v1/files/${encodeURIComponent(key)}/comments`, API_ORIGIN);
    url.searchParams.set('as_md', String(asMarkdown));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetch(url, {
        method: 'GET', headers, signal: controller.signal, redirect: 'error'
      });
      if (response.status === 401 || response.status === 403) {
        throw new CommentsError('COMMENTS_FORBIDDEN',
          'Figma denied comment access. Check token expiry, file_comments:read scope, and access to this file.');
      }
      if (response.status === 404) {
        throw new CommentsError('COMMENTS_NOT_FOUND', 'Figma could not find this file or the token cannot access it.');
      }
      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        throw new CommentsError('COMMENTS_RATE_LIMITED', 'Figma rate limit reached. Retry after the indicated delay.',
          retryAfter ? { retryAfter } : {});
      }
      if (!response.ok) {
        throw new CommentsError('COMMENTS_API_ERROR', `Figma comment request failed (HTTP ${response.status}).`);
      }
      let data;
      try { data = await response.json(); } catch (error) {
        if (controller.signal.aborted) throw error;
        throw new CommentsError('COMMENTS_INVALID_RESPONSE', 'Figma returned an invalid comment response.');
      }
      if (!Array.isArray(data?.comments) || data.comments.some(c =>
        !c || typeof c.id !== 'string' || typeof c.message !== 'string' ||
        (c.parent_id != null && typeof c.parent_id !== 'string'))) {
        throw new CommentsError('COMMENTS_INVALID_RESPONSE', 'Figma returned an invalid comment response.');
      }
      return data.comments;
    } catch (error) {
      if (error instanceof CommentsError) throw error;
      // Never echo fetch errors or response bodies: either may contain credentials.
      if (controller.signal.aborted) {
        throw new CommentsError('COMMENTS_TIMEOUT', 'Figma comment request timed out. Please retry.');
      }
      throw new CommentsError('COMMENTS_NETWORK_ERROR', 'Could not reach the Figma comments API. Check network connectivity.');
    } finally {
      clearTimeout(timer);
    }
  }
}

function chronological(a, b) {
  return (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0) ||
    a.id.localeCompare(b.id, 'en', { numeric: true });
}

export function groupCommentThreads(comments) {
  const threads = new Map();
  for (const comment of comments) {
    if (!comment.parent_id) {
      threads.set(comment.id, {
        ...comment,
        resolved: Boolean(comment.resolved_at),
        nodeId: comment.client_meta?.node_id || null,
        missingRoot: false,
        replies: []
      });
    }
  }
  for (const comment of comments) {
    if (!comment.parent_id) continue;
    if (!threads.has(comment.parent_id)) {
      // Keep replies whose root was not returned, without inventing its text/status.
      threads.set(comment.parent_id, {
        id: comment.parent_id, resolved: null, nodeId: null, missingRoot: true, replies: []
      });
    }
    threads.get(comment.parent_id).replies.push(comment);
  }
  for (const thread of threads.values()) thread.replies.sort(chronological);
  return [...threads.values()].sort((a, b) => {
    if (a.order_id != null && b.order_id != null) {
      const order = Number(a.order_id) - Number(b.order_id);
      if (Number.isFinite(order) && order) return order;
    }
    return chronological(a, b);
  });
}
