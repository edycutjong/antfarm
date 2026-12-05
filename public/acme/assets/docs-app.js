// Client-rendered docs page (Acme Cloud docs app 2.0). Plain-HTTP agents see an empty <div id="root">.
(function () {
  var content = {"title":"Custom domains","html":"<p>Connect a domain you own to an Acme Cloud app in two steps.</p>\n<h2>1. Add the domain</h2><p>Run <code>acme domains add www.example.com --app my-app --force-https</code>. The <code>--force-https</code> flag redirects every HTTP request to HTTPS.</p>\n<h2>2. Create the DNS record</h2><p>At your DNS provider, create a <strong>CNAME</strong> record for <code>www</code> pointing to <code>ingress.acme-cloud.example</code>. For an apex domain, use an ALIAS or ANAME record with the same target.</p>\n<p>Check status with <code>acme domains list</code>. The certificate is issued once the record resolves.</p>"};
  var nav = [["/acme/","Home"],["/acme/getting-started","Getting started"],["/acme/apps/","Apps"],["/acme/deploys","Deploys"],["/acme/networking/","Networking"],["/acme/cli","CLI reference"],["/acme/pricing","Pricing"],["/acme/changelog","Changelog"],["/acme/support","Support"]];
  document.title = content.title + ' · Acme Cloud Docs';
  document.getElementById('root').innerHTML =
    '<header><a class="brand" href="/acme/">Acme Cloud Docs</a></header><nav>' +
    nav.map(function (n) { return '<a href="' + n[0] + '">' + n[1] + '</a>'; }).join('') +
    '</nav><main><h1>' + content.title + '</h1>' + content.html + '</main>';
})();
