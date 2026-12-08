// A small GitHub REST client: read a file, commit several files as one commit. The token stays in this browser.

const API = 'https://api.github.com';
const TOKEN_KEY = 'mtl.token';

export class GitHubError extends Error {
  constructor(msg, status, moved = false) { super(msg); this.status = status; this.moved = moved; }
}

export function token() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
}
export function setToken(t) {
  try { t ? localStorage.setItem(TOKEN_KEY, t.trim()) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
}

async function call(path, opts = {}, accept = 'application/vnd.github+json') {
  const headers = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
  const t = token();
  if (t) headers.Authorization = `Bearer ${t}`;
  if (opts.body) headers['Content-Type'] = 'application/json';
  let r;
  try {
    r = await fetch(API + path, { ...opts, headers, cache: 'no-store' });
  } catch (e) {
    throw new GitHubError("Can't reach GitHub. Check the connection; your changes are kept here until they're sent.", 0);
  }
  if (r.ok) return accept.includes('raw') ? r.text() : r.json();
  let msg = '';
  try { msg = (await r.json()).message || ''; } catch (e) { /* ignore */ }
  if (r.status === 401) throw new GitHubError('GitHub refused the token. Make a new one in Settings.', 401);
  if (r.status === 403) throw new GitHubError(`GitHub said no (${msg || 'forbidden'}). The token needs Contents: read and write on this repository.`, 403);
  if (r.status === 404) throw new GitHubError('Not found: the repository is wrong or the token cannot see it.', 404);
  if (r.status === 409 || r.status === 422) throw new GitHubError(msg || 'The branch moved', r.status, /fast.?forward|reference|update/i.test(msg) || r.status === 409);
  throw new GitHubError(`GitHub error ${r.status}: ${msg}`, r.status);
}

export async function readFile(repo, branch, path) {
  try {
    return await call(`/repos/${repo}/contents/${encodeURI(path)}?ref=${encodeURIComponent(branch)}`, {}, 'application/vnd.github.raw+json');
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function repoInfo(repo) {
  return call(`/repos/${repo}`);
}

/** Commit {path: text} on top of the branch as one commit; never forces. Throws GitHubError(moved) if the branch moved. */
export async function commitFiles(repo, branch, files, message) {
  const ref = await call(`/repos/${repo}/git/ref/heads/${branch}`);
  const head = ref.object.sha;
  const commit = await call(`/repos/${repo}/git/commits/${head}`);
  const tree = await call(`/repos/${repo}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({ base_tree: commit.tree.sha, tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })) }),
  });
  if (tree.sha === commit.tree.sha) return { sha: head, unchanged: true };
  const nc = await call(`/repos/${repo}/git/commits`, {
    method: 'POST', body: JSON.stringify({ message, tree: tree.sha, parents: [head] }),
  });
  try {
    await call(`/repos/${repo}/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: nc.sha, force: false }) });
  } catch (e) {
    if (e.status === 422 || e.status === 409) throw new GitHubError('The branch moved while saving', e.status, true);
    throw e;
  }
  return { sha: nc.sha };
}
