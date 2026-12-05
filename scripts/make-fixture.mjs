// Generates the "Acme Cloud" fixture docs into public/acme/.
// Acme Cloud is fictional. Its docs carry the agent-experience (AX) traps real docs sites have:
//   - the canonical Custom domains page renders only with JavaScript (0 words for a plain-HTTP agent);
//   - an orphan v1 page (no inbound links, still indexed by search) gives outdated values;
//   - the current answer is spread across the TLS page and the changelog.
// The gold task and its facts live in data/tasks.json. This file is the single source of the fixture's content.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'acme');

const NAV = [
  ['/acme/', 'Home'],
  ['/acme/getting-started.html', 'Getting started'],
  ['/acme/deploys.html', 'Deploys'],
  ['/acme/cli.html', 'CLI reference'],
  ['/acme/networking/', 'Networking'],
  ['/acme/pricing.html', 'Pricing'],
  ['/acme/changelog.html', 'Changelog'],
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
<li><a href="/acme/cli.html">CLI reference</a>: every <code>acme</code> command.</li></ul>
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
<li><a href="/acme/networking/tls.html">HTTPS and certificates</a>: how certificates are issued and how to redirect HTTP to HTTPS.</li></ul>`],

  'networking/tls.html': ['HTTPS and certificates', `
<p>Acme Cloud issues a certificate for every custom domain as soon as its DNS record resolves. Issuance usually takes under a minute.</p>
<h2>Redirect HTTP to HTTPS</h2>
<p>By default, both HTTP and HTTPS are served. To force HTTPS, add the domain with the <code>--force-https</code> flag, for example <code>acme domains add www.example.com --force-https</code>. Visitors on HTTP then get a 301 redirect.</p>
<p>The DNS record itself is described in <a href="/acme/networking/custom-domains.html">Custom domains</a>.</p>`],

  'pricing.html': ['Pricing', `
<p>The Hobby plan includes one app and one custom domain. The Team plan includes unlimited apps and domains, preview deploys and rollbacks.</p>
<p>Bandwidth is billed per gigabyte after the included amount. Certificates are free on every plan.</p>`],

  'changelog.html': ['Changelog', `
<h2>CLI 2.3</h2><ul>
<li><code>acme domains add</code> accepts <code>--force-https</code>, which replaces the old <code>--https-redirect</code> flag from CLI 1.x.</li>
<li>Custom domains: the CNAME record must now target <code>ingress.acme-cloud.example</code>. The old target <code>lb.acme-cloud.example</code> stops resolving on March 1.</li></ul>
<h2>CLI 2.2</h2><ul><li><code>acme deploy rollback</code> no longer rebuilds.</li></ul>
<h2>CLI 2.0</h2><ul><li>The docs site moved to a new app. Some guides now load interactively.</li></ul>`],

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
console.log(`fixture: ${Object.keys(pages).length + 1} pages → ${root}`);
