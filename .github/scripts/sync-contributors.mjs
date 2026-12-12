// Sync `.all-contributorsrc` with the repository's contributor list from the GitHub REST API.
// Adds newly detected humans (bots are skipped), refreshes avatar URLs, then lets
// `all-contributors-cli generate` re-render the README table.
//
// Run by .github/workflows/contributors.yml on push and on a daily schedule.

import { readFile, writeFile } from 'node:fs/promises';

const RC_PATH = '.all-contributorsrc';

const rc = JSON.parse(await readFile(RC_PATH, 'utf8'));
const owner = rc.projectOwner ?? process.env.GITHUB_REPOSITORY_OWNER;
const repo = rc.projectName ?? process.env.GITHUB_REPOSITORY?.split('/')[1];

if (!owner || !repo) {
  console.error('Cannot determine owner/repo: set projectOwner/projectName in .all-contributorsrc.');
  process.exit(1);
}

const headers = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'ex2hsdash-contributors-sync',
};
if (process.env.GITHUB_TOKEN) {
  headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
}

// Page through /contributors; the endpoint caps at 100 per page.
async function fetchContributors() {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const url = `https://api.github.com/repos/${owner}/${repo}/contributors?per_page=100&page=${page}`;
    const res = await fetch(url, { headers });
    if (res.status === 204) break; // empty repository
    if (!res.ok) {
      throw new Error(`GitHub API ${res.status} ${res.statusText} for ${url}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

const isBot = (c) => c.type === 'Bot' || /\[bot\]$/i.test(c.login ?? '');
const skip = new Set((rc.skipContributors ?? []).map((s) => s.toLowerCase()));

const contributors = await fetchContributors();
const current = new Map((rc.contributors ?? []).map((c) => [c.login.toLowerCase(), c]));
const defaultContributions = rc.defaultContributions ?? ['code'];

const log = [];
for (const c of contributors) {
  if (!c.login || isBot(c) || skip.has(c.login.toLowerCase())) continue;

  const existing = current.get(c.login.toLowerCase());
  const fresh = {
    login: c.login,
    name: existing?.name ?? c.login,
    avatar_url: c.avatar_url,
    profile: `https://github.com/${c.login}`,
    contributions: existing?.contributions ?? defaultContributions,
  };

  if (!existing) {
    log.push(`+ ${c.login} (${c.contributions} commits, ${defaultContributions.join(', ')})`);
  } else if (existing.avatar_url !== fresh.avatar_url) {
    log.push(`~ ${c.login} (avatar refreshed)`);
  } else {
    fresh.avatar_url = existing.avatar_url;
    fresh.profile = existing.profile ?? fresh.profile;
    fresh.name = existing.name ?? fresh.name;
  }
  current.set(c.login.toLowerCase(), { ...existing, ...fresh });
}

// Keep the API order (most commits first); contributors only declared in the rc file go last.
const ordered = [];
const seen = new Set();
for (const c of contributors) {
  const key = c.login?.toLowerCase();
  if (!key || !current.has(key) || seen.has(key)) continue;
  ordered.push(current.get(key));
  seen.add(key);
}
for (const [key, c] of current) {
  if (!seen.has(key)) ordered.push(c);
}

const next = { ...rc, contributors: ordered };
const before = JSON.stringify(rc);
const after = JSON.stringify(next);

if (before === after) {
  console.log('Contributors already up to date.');
} else {
  await writeFile(RC_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(log.length ? log.join('\n') : 'Contributor metadata updated.');
}
