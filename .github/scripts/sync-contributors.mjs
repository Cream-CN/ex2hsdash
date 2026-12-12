// Sync `.all-contributorsrc` with real contributors of the project repository.
//
// Why not `/contributors`: that endpoint only counts commits reachable from the
// DEFAULT branch, so anyone who lands work on `dev` (including squash merges from
// pull requests) never shows up. Here we walk the commit list of every configured
// branch and aggregate commit authors instead, which is both branch-agnostic and
// squash-safe (a squash merge keeps the pull request author).
//
// Run by .github/workflows/contributors.yml on push and on a daily schedule.

import { readFile, writeFile } from 'node:fs/promises';

const RC_PATH = '.all-contributorsrc';
const MAX_PAGES = 5; // 5 × 100 commits per branch is plenty for this project

const rc = JSON.parse(await readFile(RC_PATH, 'utf8'));

const source = rc.source ?? {};
const owner = source.owner ?? rc.projectOwner ?? process.env.GITHUB_REPOSITORY_OWNER;
const repo = source.repo ?? rc.projectName ?? process.env.GITHUB_REPOSITORY?.split('/')[1];
const branches = Array.isArray(source.branches) && source.branches.length
  ? source.branches
  : ['main'];

if (!owner || !repo) {
  console.error('Cannot determine owner/repo: set source/projectOwner/projectName in .all-contributorsrc.');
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

async function fetchBranchCommits(branch) {
  const commits = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `https://api.github.com/repos/${owner}/${repo}/commits`
      + `?sha=${encodeURIComponent(branch)}&per_page=100&page=${page}`;
    const res = await fetch(url, { headers });
    if (res.status === 404 || res.status === 409) return commits; // empty repo / branch gone
    if (!res.ok) throw new Error(`GitHub API ${res.status} ${res.statusText} for ${url}`);
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    commits.push(...batch);
    if (batch.length < 100) break;
  }
  return commits;
}

const isBot = (login) => /\[bot\]$/i.test(login ?? '');
const skip = new Set((rc.skipContributors ?? []).map((s) => s.toLowerCase()));

// De-duplicate by sha: dev/other branches usually contain the main history too.
const unique = new Map();
for (const branch of branches) {
  for (const commit of await fetchBranchCommits(branch)) {
    if (commit?.sha && !unique.has(commit.sha)) unique.set(commit.sha, commit);
  }
}

const counts = new Map(); // login -> { count, author }
const anonymous = new Set();
for (const commit of unique.values()) {
  const login = commit.author?.login;
  if (!login) {
    const name = commit.commit?.author?.name;
    if (name) anonymous.add(name);
    continue;
  }
  const info = counts.get(login) ?? { count: 0, author: commit.author };
  info.count += 1;
  counts.set(login, info);
}

const current = new Map((rc.contributors ?? []).map((c) => [c.login.toLowerCase(), c]));
const defaultContributions = rc.defaultContributions ?? ['code'];
const log = [];

for (const [login, info] of counts) {
  if (isBot(login) || skip.has(login.toLowerCase())) continue;
  const existing = current.get(login.toLowerCase());
  const author = info.author;

  if (existing) {
    const avatar = author.avatar_url ?? existing.avatar_url;
    current.set(login.toLowerCase(), {
      ...existing,
      login: author.login ?? existing.login,
      avatar_url: avatar,
      profile: existing.profile ?? `https://github.com/${login}`,
    });
    if (existing.avatar_url !== avatar) log.push(`~ ${login} (avatar refreshed)`);
  } else {
    const created = {
      login,
      name: existing?.name ?? login,
      avatar_url: author.avatar_url ?? `https://github.com/${login}.png`,
      profile: `https://github.com/${login}`,
      contributions: defaultContributions,
    };
    current.set(login.toLowerCase(), created);
    log.push(`+ ${login} (${info.count} commit${info.count > 1 ? 's' : ''})`);
  }
}

// Commit count first (most active on top), then any extra entries only declared by hand.
const ordered = [];
const seen = new Set();
for (const login of counts.keys()) {
  const key = login.toLowerCase();
  if (!current.has(key) || seen.has(key) || isBot(login) || skip.has(key)) continue;
  ordered.push(current.get(key));
  seen.add(key);
}
for (const [key, c] of current) {
  if (!seen.has(key)) ordered.push(c);
}

const next = { ...rc, contributors: ordered };
const before = `${JSON.stringify(rc)}\n`;
const after = `${JSON.stringify(next)}\n`;

if (before === after) {
  console.log('Contributors already up to date.');
} else {
  await writeFile(RC_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(log.length ? log.join('\n') : 'Contributor metadata updated.');
  if (anonymous.size) {
    console.log(`Skipped commits without a linked GitHub account: ${[...anonymous].join(', ')}`);
  }
}
