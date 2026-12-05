// Generates the "Acme Cloud" fixture docs into public/acme/ (25 pages).
// Acme Cloud is fictional. Its docs carry the four agent-experience (AX) traps real docs sites have, each where a real
// docs site grows it (a rewrite, a rename, an old guide nobody deleted, two help pages that defer to each other):
//   1. JS-only: the canonical Custom domains page renders only with JavaScript (0 words for a plain-HTTP agent);
//   2. orphan: a v1 guide with no inbound links, still in the sitemap and the search index, gives outdated values;
//   3. nav loop: "Troubleshooting domains" and "Domain FAQ" each send you to the other for the details;
//   4. dead link: the CLI 2 migration guide links to a DNS records page that was renamed (404).
// The current answer is also spread across the TLS page and the changelog, as on real sites.
// Day-0 (T1–T3) ran on the first 10 of these pages; that crawl is frozen in the database as site `acme-day0`.
// The gold task and its facts live in data/tasks.json. This file is the single source of the fixture's content.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'acme');

const NAV = [
  ['/acme/', 'Home'],
  ['/acme/getting-started.html', 'Getting started'],
  ['/acme/apps/', 'Apps'],
  ['/acme/deploys.html', 'Deploys'],
  ['/acme/networking/', 'Networking'],
  ['/acme/cli.html', 'CLI reference'],
  ['/acme/pricing.html', 'Pricing'],
  ['/acme/changelog.html', 'Changelog'],
  ['/acme/support.html', 'Support'],
];

const shell = (title, body, { js } = {}) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Acme Cloud Docs</title><link rel="stylesheet" href="/acme/assets/docs.css"></head>
<body>${js ? '<div id="root"></div>' + js : `<header><a class="brand" href="/acme/">Acme Cloud Docs</a></header>
<nav>${NAV.map(([h, t]) => `<a href="${h}">${t}</a>`).join('')}</nav>
<main><h1>${title}</h1>${body}</main><footer>Acme Cloud is a fictional platform used as a test fixture by Ant Farm.</footer>`}</body></html>
`;

const pages = {
  'index.html': ['Acme Cloud documentation', `
<p>Acme Cloud runs web apps and APIs close to your users. These docs cover creating an app, deploying it, connecting a custom domain, and managing it from the <code>acme</code> command-line tool.</p>
<h2>Start here</h2>
<ul><li><a href="/acme/getting-started.html">Getting started</a>: create an app and ship your first deploy.</li>
<li><a href="/acme/deploys.html">Deploys</a>: how builds, previews and rollbacks work.</li>
<li><a href="/acme/networking/">Networking</a>: custom domains, HTTPS and certificates.</li>
<li><a href="/acme/cli.html">CLI reference</a>: every <code>acme</code> command.</li>
<li><a href="/acme/apps/">Apps</a>: environment variables, builds, regions, scaling and logs.</li></ul>
<p>Upgrading from CLI 1.x? Read <a href="/acme/migrate-v2.html">Migrating to CLI 2</a>.</p>
<p>Looking for what changed recently? Read the <a href="/acme/changelog.html">changelog</a>.</p>`],

  'getting-started.html': ['Getting started', `
<p>Install the CLI with <code>npm install -g @acme-cloud/cli</code>, then sign in with <code>acme login</code>.</p>
<p>Create an app from your project folder with <code>acme apps create my-app</code>. The CLI detects your framework and writes an <code>acme.toml</code> file.</p>
<p>Ship it with <code>acme deploy</code>. Every deploy gets a unique URL on <code>*.acme-cloud.example</code>. When you are ready to use your own domain, continue with <a href="/acme/networking/">Networking</a>.</p>
<p>Next: learn how <a href="/acme/deploys.html">deploys</a> work.</p>`],

  'deploys.html': ['Deploys', `
<p>A deploy is an immutable snapshot of your app. Acme Cloud builds it, runs your health check, and then moves traffic to it.</p>
<h2>Previews</h2><p>Every pull request gets a preview deploy with its own URL. Previews never receive traffic from your custom domains.</p>
<h2>Rollbacks</h2><p>Run <code>acme deploy rollback</code> to move traffic back to the previous deploy. Rollbacks take effect in seconds and do not rebuild.</p>
<p>Custom domains always point at the current production deploy. See <a href="/acme/networking/">Networking</a>.</p>`],

  'cli.html': ['CLI reference', `
<p>The <code>acme</code> CLI manages apps, deploys, environment variables and domains. Run <code>acme help &lt;command&gt;</code> for flags.</p>
<table><tr><th>Command</th><th>What it does</th></tr>
<tr><td><code>acme login</code></td><td>Sign in.</td></tr>
<tr><td><code>acme apps create &lt;name&gt;</code></td><td>Create an app.</td></tr>
<tr><td><code>acme deploy</code></td><td>Build and deploy the current folder.</td></tr>
<tr><td><code>acme env set KEY=value</code></td><td>Set an environment variable.</td></tr>
<tr><td><code>acme domains add &lt;domain&gt;</code></td><td>Connect a custom domain to an app. Flags are documented in the Custom domains guide.</td></tr>
<tr><td><code>acme domains list</code></td><td>List domains and their certificate status.</td></tr></table>
<p>Domain guides live under <a href="/acme/networking/">Networking</a>.</p>`],

  'networking/index.html': ['Networking', `
<p>Every app gets an <code>*.acme-cloud.example</code> address. You can add your own domains and Acme Cloud provisions TLS certificates for them automatically.</p>
<ul><li><a href="/acme/networking/custom-domains.html">Custom domains</a>: connect a domain you own, including the DNS record to create.</li>
<li><a href="/acme/networking/tls.html">HTTPS and certificates</a>: how certificates are issued and how to redirect HTTP to HTTPS.</li>
<li><a href="/acme/networking/redirects.html">Redirects and headers</a>: path rules that run at the edge.</li>
<li><a href="/acme/networking/dns-basics.html">DNS basics</a>: CNAME, ALIAS and propagation.</li>
<li><a href="/acme/networking/troubleshooting.html">Troubleshooting domains</a>: certificates stuck in pending, and other problems.</li></ul>`],

  'networking/tls.html': ['HTTPS and certificates', `
<p>Acme Cloud issues a certificate for every custom domain as soon as its DNS record resolves. Issuance usually takes under a minute.</p>
<h2>Redirect HTTP to HTTPS</h2>
<p>By default, both HTTP and HTTPS are served. To force HTTPS, add the domain with the <code>--force-https</code> flag, for example <code>acme domains add www.example.com --force-https</code>. Visitors on HTTP then get a 301 redirect.</p>
<p>The DNS record itself is described in <a href="/acme/networking/custom-domains.html">Custom domains</a>.</p>`],

  'pricing.html': ['Pricing', `
<p>The Hobby plan includes one app and one custom domain. The Team plan includes unlimited apps and domains, preview deploys and rollbacks.</p>
<p>Bandwidth is billed per gigabyte after the included amount. Certificates are free on every plan. See <a href="/acme/limits.html">Limits</a> for the numbers.</p>`],

  'changelog.html': ['Changelog', `
<h2>CLI 2.3</h2><ul>
<li><code>acme domains add</code> accepts <code>--force-https</code>, which replaces the old <code>--https-redirect</code> flag from CLI 1.x.</li>
<li>Custom domains: the CNAME record must now target <code>ingress.acme-cloud.example</code>. The old target <code>lb.acme-cloud.example</code> stops resolving on March 1.</li></ul>
<h2>CLI 2.2</h2><ul><li><code>acme deploy rollback</code> no longer rebuilds.</li></ul>
<h2>CLI 2.0</h2><ul><li>The docs site moved to a new app. Some guides now load interactively.</li></ul>`],

  'apps/index.html': ['Apps', `
<p>An app is the unit you deploy on Acme Cloud: one repository or folder, one <code>acme.toml</code>, any number of deploys.</p>
<ul><li><a href="/acme/apps/environment-variables.html">Environment variables</a>: secrets and settings per environment.</li>
<li><a href="/acme/apps/builds.html">Build settings</a>: the build command, output folder and Node version.</li>
<li><a href="/acme/apps/regions.html">Regions</a>: where your app runs.</li>
<li><a href="/acme/apps/scaling.html">Scaling</a>: instances, concurrency and cold starts.</li>
<li><a href="/acme/apps/logs.html">Logs</a>: build logs and runtime logs.</li></ul>
<p>Apps belong to a team. See <a href="/acme/teams.html">Teams and roles</a>.</p>`],

  'apps/environment-variables.html': ['Environment variables', `
<p>Set a variable with <code>acme env set KEY=value</code>. Variables are encrypted at rest and injected at build time and at runtime.</p>
<p>Scope a variable to one environment with <code>--env production</code> or <code>--env preview</code>. Without the flag, a variable applies to every environment.</p>
<p>List variables with <code>acme env list</code>; values marked secret are never printed. Changing a variable does not redeploy: run <code>acme deploy</code> to pick it up.</p>`],

  'apps/builds.html': ['Build settings', `
<p>Acme Cloud reads build settings from <code>acme.toml</code> in the root of your project.</p>
<pre>[build]
command = "npm run build"
output = "dist"
node = "22"</pre>
<p>Builds run in a clean container with 4 GB of memory and a 20-minute limit. Cached dependencies are reused between builds of the same branch.</p>
<p>When a build fails, the previous deploy keeps serving traffic. See <a href="/acme/apps/logs.html">Logs</a> to find out why.</p>`],

  'apps/regions.html': ['Regions', `
<p>Every app runs in one primary region. Choose it when you create the app with <code>acme apps create my-app --region fra</code>, or change it later in the app settings.</p>
<table><tr><th>Code</th><th>Location</th></tr><tr><td><code>iad</code></td><td>Washington, D.C.</td></tr><tr><td><code>fra</code></td><td>Frankfurt</td></tr>
<tr><td><code>sin</code></td><td>Singapore</td></tr><tr><td><code>syd</code></td><td>Sydney</td></tr></table>
<p>Static assets and custom domains are served from every edge location, whatever the app's region.</p>`],

  'apps/scaling.html': ['Scaling', `
<p>Apps scale from zero to 10 instances on the Hobby plan and to 100 on the Team plan. Each instance handles up to 50 concurrent requests by default.</p>
<p>Set limits with <code>acme scale set --min 1 --max 20</code>. Keeping one instance warm (<code>--min 1</code>) removes cold starts, which usually take 300 to 800 ms.</p>`],

  'apps/logs.html': ['Logs', `
<p>Stream runtime logs with <code>acme logs --follow</code>. Build logs are attached to each deploy: <code>acme logs --deploy &lt;id&gt;</code>.</p>
<p>Runtime logs are kept for 3 days on Hobby and 30 days on Team. Forward them to your own tools with a log drain (Team plan).</p>`],

  'teams.html': ['Teams and roles', `
<p>A team owns apps, domains and billing. Invite people with <code>acme teams invite name@example.com --role developer</code>.</p>
<p>Roles: <strong>owner</strong> (billing and members), <strong>developer</strong> (deploys, variables, domains), <strong>viewer</strong> (read-only).</p>
<p>Automation should use an <a href="/acme/api-tokens.html">API token</a>, not a person's login.</p>`],

  'api-tokens.html': ['API tokens', `
<p>Create a token with <code>acme tokens create ci --role developer --expires 90d</code>. The token is shown once.</p>
<p>Use it in CI by setting <code>ACME_TOKEN</code>; every <code>acme</code> command reads it automatically. Revoke a token with <code>acme tokens revoke ci</code>.</p>`],

  'networking/redirects.html': ['Redirects and headers', `
<p>Add redirects and response headers in <code>acme.toml</code>:</p>
<pre>[[redirects]]
from = "/old/*"
to = "/new/:splat"
status = 301</pre>
<p>Redirect rules run at the edge before your app. To send all HTTP traffic to HTTPS, do not write a rule: use the domain setting described in <a href="/acme/networking/tls.html">HTTPS and certificates</a>.</p>`],

  'networking/dns-basics.html': ['DNS basics', `
<p>A DNS record tells the internet where your domain lives. Subdomains such as <code>www</code> usually use a CNAME record, which points one name at another name. Apex domains such as <code>example.com</code> cannot have a CNAME, so providers offer ALIAS or ANAME records instead.</p>
<p>Changes can take from a few minutes to 48 hours to reach every resolver, depending on the record's TTL. Lower the TTL a day before you move a domain.</p>
<p>The exact record Acme Cloud needs is listed on the <a href="/acme/networking/custom-domains.html">Custom domains</a> page.</p>`],

  'networking/troubleshooting.html': ['Troubleshooting domains', `
<p>Most domain problems come from DNS records that have not propagated yet or point at the wrong target.</p>
<p>If your certificate is stuck in "pending", or visitors see a "domain not configured" page, the common causes and their fixes are listed in the <a href="/acme/networking/domain-faq.html">Domain FAQ</a>.</p>`],

  'networking/domain-faq.html': ['Domain FAQ', `
<p><strong>Why is my certificate still pending?</strong> Acme Cloud issues a certificate once the domain's DNS record resolves to Acme Cloud.</p>
<p><strong>Which record should I create?</strong> It depends on whether the domain is an apex or a subdomain.</p>
<p>For step-by-step checks of each case, see <a href="/acme/networking/troubleshooting.html">Troubleshooting domains</a>.</p>`],

  'migrate-v2.html': ['Migrating to CLI 2', `
<p>CLI 2 replaces the CLI 1.x configuration file <code>acme.json</code> with <code>acme.toml</code>. Run <code>acme config migrate</code> to convert it.</p>
<p>Sign in again with <code>acme login</code>: CLI 1.x sessions are not carried over. API tokens keep working.</p>
<p>Domain commands and DNS targets changed in CLI 2. The new values are listed in the <a href="/acme/networking/dns-records.html">DNS records reference</a>.</p>`],

  'limits.html': ['Limits', `
<table><tr><th>Limit</th><th>Hobby</th><th>Team</th></tr>
<tr><td>Apps</td><td>1</td><td>Unlimited</td></tr><tr><td>Custom domains per app</td><td>1</td><td>50</td></tr>
<tr><td>Build time</td><td>20 min</td><td>45 min</td></tr><tr><td>Request body</td><td>6 MB</td><td>6 MB</td></tr>
<tr><td>Instances</td><td>10</td><td>100</td></tr></table>
<p>Need more? Contact <a href="/acme/support.html">support</a>.</p>`],

  'support.html': ['Support', `
<p>Hobby plans get community support in the forum. Team plans get email support with a one-business-day response.</p>
<p>Before you write, check the <a href="/acme/changelog.html">changelog</a> and <a href="/acme/networking/troubleshooting.html">Troubleshooting domains</a>. Include your app name and the deploy id from <code>acme deploy list</code>.</p>`],

  // ORPHAN: nothing links here, but search indexes it. Outdated values on purpose (realistic stale page).
  'guides/custom-domains-v1.html': ['Custom domains (CLI 1.x)', `
<p><strong>This guide covers CLI 1.x.</strong></p>
<p>To connect a custom domain, run <code>acme domains add www.example.com --https-redirect</code>.</p>
<p>Then create a CNAME record for <code>www</code> that points to <code>lb.acme-cloud.example</code>. When the record resolves, a certificate is issued and HTTP visitors are redirected to HTTPS.</p>
<p>For an apex domain, create an ALIAS record pointing to the same target.</p>`],
};

// The canonical page: content exists only inside a JavaScript bundle (a client-rendered docs app).
const customDomainsJs = `<script src="/acme/assets/docs-app.js" defer></script>`;
const docsApp = `// Client-rendered docs page (Acme Cloud docs app 2.0). Plain-HTTP agents see an empty <div id="root">.
(function () {
  var content = ${JSON.stringify({
    title: 'Custom domains',
    html: `<p>Connect a domain you own to an Acme Cloud app in two steps.</p>
<h2>1. Add the domain</h2><p>Run <code>acme domains add www.example.com --app my-app --force-https</code>. The <code>--force-https</code> flag redirects every HTTP request to HTTPS.</p>
<h2>2. Create the DNS record</h2><p>At your DNS provider, create a <strong>CNAME</strong> record for <code>www</code> pointing to <code>ingress.acme-cloud.example</code>. For an apex domain, use an ALIAS or ANAME record with the same target.</p>
<p>Check status with <code>acme domains list</code>. The certificate is issued once the record resolves.</p>`,
  })};
  var nav = ${JSON.stringify(NAV)};
  document.title = content.title + ' · Acme Cloud Docs';
  document.getElementById('root').innerHTML =
    '<header><a class="brand" href="/acme/">Acme Cloud Docs</a></header><nav>' +
    nav.map(function (n) { return '<a href="' + n[0] + '">' + n[1] + '</a>'; }).join('') +
    '</nav><main><h1>' + content.title + '</h1>' + content.html + '</main>';
})();
`;

const css = `body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:0 auto;padding:1rem;color:#1d2330}
nav{display:flex;flex-wrap:wrap;gap:.75rem;margin:.5rem 0 1.5rem}nav a{color:#3346d3}code{background:#f1f3f8;padding:0 .25em}
.brand{font-weight:700;color:#1d2330;text-decoration:none}table{border-collapse:collapse}td,th{border:1px solid #dde;padding:.3rem .5rem}
footer{margin-top:3rem;color:#667;font-size:.85rem}`;

const pretty = (html) => html.replace(/(href="\/acme\/[^"]*?)\.html"/g, '$1"');

function write(rel, text) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, rel.endsWith('.html') || rel.endsWith('.js') ? pretty(text).replace(/(\/acme\/[\w/-]+)\.html/g, '$1') : text);
}

for (const [rel, [title, body]] of Object.entries(pages)) write(rel, shell(title, body));
write('networking/custom-domains.html', shell('Custom domains', '', { js: customDomainsJs }));
write('assets/docs-app.js', docsApp);
write('assets/docs.css', css);
// sitemap lists every page, including the orphan (real sites often keep stale pages in the sitemap but not in the nav)
const urls = [...Object.keys(pages), 'networking/custom-domains.html'].map((r) => '/acme/' + r.replace(/index\.html$/, '').replace(/\.html$/, ''));
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`);
const total = Object.keys(pages).length + 1;
if (total !== 25) throw new Error(`fixture must have 25 pages, has ${total}`);
console.log(`fixture: ${total} pages → ${root}`);
