// Wakes the GitHub robot when it is overdue (GitHub's own timer is unreliable for new projects).
// Needs the GH_DISPATCH_TOKEN secret (fine-grained token: Actions read & write on this repository).
export async function wakeRobot(env, everyMinutes = 120) {
  if (!env.GH_DISPATCH_TOKEN || !env.GH_REPO || !env.DB) return;
  const now = Date.now();
  const row = await env.DB.prepare("SELECT at FROM cache WHERE key = 'robot:wake'").first().catch(() => null);
  if (row && now - row.at < everyMinutes * 60e3) return;
  await env.DB.prepare("INSERT INTO cache (key, value, at) VALUES ('robot:wake', '', ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at").bind(now).run();
  await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/site.yml/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'pitchwise-site', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ ref: 'main', inputs: { auto: 'true' } }),
  }).catch(() => {});
}
