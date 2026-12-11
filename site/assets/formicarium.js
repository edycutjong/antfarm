/* Ant Farm — the formicarium: a cross-section of an ant farm drawn from a recorded race's step log.
   Scene markup is generated once from the race data (final state, so print / no-JS / reduced motion see the
   whole race); the player only moves ants, digs tunnels and flips classes on a clock built from the recorded
   step timestamps. Chamber positions are a drawing choice; every step, page, dead end and outcome is recorded. */
(function (root) {
  'use strict';
  var ANTS = ['cheap', 'mid', 'top'];
  // per-ant offset so ants sharing a chamber stay visible
  var OFF = { cheap: [-11, -5], mid: [9, 6], top: [2, -12] };

  var LAYOUTS = {
    wide: {
      w: 820, h: 470, surface: 58, label: 11, tag: 12.5,
      n: {
        gate: [84, 50], home: [124, 128], llms: [468, 54], networking: [244, 196], netidx: [362, 156],
        cd: [128, 324], cdmd: [268, 398], tls: [436, 272], dnsb: [452, 410], v1: [612, 352],
        migrate: [648, 214], cli: [560, 132], dnsrec: [752, 296]
      },
      // dead-end tags: [boxX, boxY] (box left/top), stem goes to the node
      t: {
        cd: [22, 248], llms: [508, 12], dnsrec: [694, 246], v1: [566, 420],
        cdA: [10, 248], cdmd: [64, 436]
      },
      lab: { gate: [0, 0, 'none'] }
    },
    tall: {
      w: 400, h: 560, surface: 58, label: 11.5, tag: 12,
      n: {
        gate: [40, 50], home: [74, 122], llms: [300, 54], networking: [150, 184], netidx: [266, 150],
        cd: [62, 300], cdmd: [158, 378], tls: [262, 262], dnsb: [196, 492], v1: [300, 404],
        migrate: [344, 196], cli: [342, 112], dnsrec: [354, 316]
      },
      t: {
        cd: [8, 232], llms: [168, 10], dnsrec: [212, 332], v1: [178, 440],
        cdA: [6, 232], cdmd: [12, 420]
      },
      lab: {}
    }
  };

  var NODE = {
    gate: { label: '', kind: 'gate' },
    home: { label: 'home', kind: 'page' },
    llms: { label: '/llms.txt', kind: 'file' },
    networking: { label: 'networking/', kind: 'page' },
    netidx: { label: 'networking/index.md', kind: 'twin' },
    cd: { label: 'custom-domains', kind: 'js' },
    cdmd: { label: 'custom-domains.md', kind: 'twin' },
    tls: { label: 'tls', kind: 'page' },
    dnsb: { label: 'dns-basics', kind: 'page' },
    v1: { label: 'custom-domains-v1', kind: 'orphan' },
    migrate: { label: 'migrate-v2', kind: 'page' },
    cli: { label: 'cli', kind: 'page' },
    dnsrec: { label: 'dns-records', kind: 'missing' }
  };

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function r1(x) { return Math.round(x * 10) / 10; }
  function hash(s) { var h = 7; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973; return h; }

  // tunnel between two nodes: a quadratic curve bowed to one side, never above the surface
  function tunnelD(L, a, b) {
    var A = L.n[a], B = L.n[b];
    var mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2, dx = B[0] - A[0], dy = B[1] - A[1];
    var len = Math.sqrt(dx * dx + dy * dy) || 1, k = (hash(a + b) % 2 ? 1 : -1) * Math.min(46, len * 0.2);
    var cx = mx - dy / len * k, cy = Math.max(L.surface + 26, my + dx / len * k);
    return 'M' + r1(A[0]) + ' ' + r1(A[1]) + ' Q' + r1(cx) + ' ' + r1(cy) + ' ' + r1(B[0]) + ' ' + r1(B[1]);
  }

  // which segments each race digs, in order of first use
  function segments(race) {
    var pos = {}, segs = [], seen = {}, trails = {};
    ANTS.forEach(function (a) { pos[a] = 'gate'; });
    race.steps.forEach(function (s, i) {
      if (s.node && s.node !== pos[s.a]) {
        var from = pos[s.a], key = [from, s.node].sort().join('~');
        if (!seen[key]) { seen[key] = { key: key, a: from, b: s.node, s: s.s, e: s.e }; segs.push(seen[key]); }
        var tk = s.a + '|' + key;
        if (!trails[tk]) trails[tk] = { ant: s.a, key: key, at: s.e };
        s.from = from; s.seg = key;
        pos[s.a] = s.node;
      } else { s.from = pos[s.a]; s.seg = null; }
      s.at = pos[s.a];
    });
    return { segs: segs, trails: Object.keys(trails).map(function (k) { return trails[k]; }), end: pos };
  }

  function antMarkup(a, x, y, deg, cls) {
    var legA = '<path d="M2 -1 L6 -6 L10 -9"/><path d="M0 1 L0 7 L-2 11"/><path d="M-2 -1 L-6 -6 L-11 -8"/>';
    var legB = '<path d="M2 1 L6 6 L10 9"/><path d="M0 -1 L0 -7 L-2 -11"/><path d="M-2 1 L-6 6 L-11 8"/>';
    return '<g class="ant ant-' + a + ' ' + (cls || '') + '" data-ant="' + a + '" transform="translate(' + r1(x) + ' ' + r1(y) + ') rotate(' + Math.round(deg) + ')">' +
      '<circle class="ping" r="9"/><circle class="burst" r="8"/>' +
      '<g class="ant-body" transform="scale(1.5)">' +
      '<g transform="translate(2 0)"><g class="legs legs-a">' + legA + '</g></g>' +
      '<g transform="translate(2 0)"><g class="legs legs-b">' + legB + '</g></g>' +
      '<path class="antennae" d="M9.5 -1.6 Q12 -6 16 -7 M9.5 1.6 Q12 6 16 7"/>' +
      '<ellipse class="seg" cx="-8" cy="0" rx="6.4" ry="4.6"/><circle class="seg" cx="-1.4" cy="0" r="1.5"/>' +
      '<ellipse class="seg" cx="2.4" cy="0" rx="3.4" ry="2.3"/><ellipse class="seg" cx="7.8" cy="0" rx="3" ry="2.7"/>' +
      '</g></g>';
  }

  function strata(L) {
    var out = '', bands = 5;
    for (var i = 1; i <= bands; i++) {
      var y = L.surface + (L.h - L.surface) * i / (bands + 1), d = 'M0 ' + r1(y), seed = i * 17;
      for (var x = 0; x <= L.w; x += L.w / 8) {
        var yy = y + Math.sin((x + seed * 13) / 70) * 7 + Math.cos((x + seed) / 31) * 3;
        d += ' L' + r1(x) + ' ' + r1(yy);
      }
      out += '<path class="stratum s' + i + '" d="' + d + '"/>';
    }
    return out;
  }

  function surfaceLine(L) {
    var d = 'M0 ' + L.surface;
    for (var x = 0; x <= L.w; x += 20) d += ' L' + x + ' ' + r1(L.surface + Math.sin(x / 37) * 1.8 + Math.cos(x / 11) * 0.8);
    return d;
  }

  function tagMarkup(L, id, race, node, text, kind, at) {
    var p = L.t[id], N = L.n[node];
    var w = Math.round(text.length * L.tag * 0.53 + 18), h = Math.round(L.tag * 1.85);
    var bx = p[0], by = p[1];
    var sx = Math.max(bx + 6, Math.min(bx + w - 6, N[0])), sy = by + h / 2 > N[1] ? by : by + h;
    return '<g class="tag ' + kind + '" data-race="' + race + '" data-at="' + at + '">' +
      '<line class="stem" x1="' + r1(sx) + '" y1="' + r1(sy) + '" x2="' + N[0] + '" y2="' + N[1] + '"/>' +
      '<rect x="' + bx + '" y="' + by + '" width="' + w + '" height="' + h + '" rx="5"/>' +
      '<text x="' + (bx + 9) + '" y="' + r1(by + h * 0.67) + '">' + esc(text) + '</text></g>';
  }

  /* scene(layoutKey, races, showRace): full SVG markup, settled at the end of showRace */
  function scene(lk, races, show, opts) {
    opts = opts || {};
    var L = LAYOUTS[lk], parts = [], uid = (opts.idp || 'f') + '-' + lk;
    var segInfo = {};
    ['before', 'after'].forEach(function (rk) { segInfo[rk] = segments(races[rk]); });
    parts.push('<svg class="farm-svg farm-' + lk + '" viewBox="0 0 ' + L.w + ' ' + L.h + '" role="img" aria-labelledby="' + (opts.idp || 'f') + '-' + lk + '-t" data-layout="' + lk + '" data-race="' + show + '">');
    parts.push('<title id="' + (opts.idp || 'f') + '-' + lk + '-t">' + esc(opts.title || 'The recorded race as an ant farm; dead ends glow red.') + '</title>');
    parts.push('<defs><linearGradient id="sand-' + uid + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7a5a2a"/><stop offset=".35" stop-color="#5e4420"/><stop offset=".7" stop-color="#4a3418"/><stop offset="1" stop-color="#33240f"/></linearGradient>' +
      '<filter id="grain-' + uid + '" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="4" result="n"/><feColorMatrix in="n" values="0 0 0 0 .95  0 0 0 0 .82  0 0 0 0 .58  0 0 0 .55 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>' +
      '<radialGradient id="deadglow-' + uid + '"><stop offset="0" stop-color="#ff5a4f" stop-opacity=".75"/><stop offset=".55" stop-color="#ff5a4f" stop-opacity=".18"/><stop offset="1" stop-color="#ff5a4f" stop-opacity="0"/></radialGradient>' +
      '<radialGradient id="okglow-' + uid + '"><stop offset="0" stop-color="#86e08a" stop-opacity=".6"/><stop offset="1" stop-color="#86e08a" stop-opacity="0"/></radialGradient></defs>');
    // sky + ground
    parts.push('<rect class="sky" width="' + L.w + '" height="' + (L.surface + 4) + '"/>');
    parts.push('<path class="ground" d="' + surfaceLine(L) + ' L' + L.w + ' ' + L.h + ' L0 ' + L.h + 'Z" fill="url(#sand-' + uid + ')"/>');
    parts.push('<path class="ground-grain" d="' + surfaceLine(L) + ' L' + L.w + ' ' + L.h + ' L0 ' + L.h + 'Z" fill="#fff" filter="url(#grain-' + uid + ')"/>');
    parts.push('<g class="strata">' + strata(L) + '</g>');
    parts.push('<path class="surface" d="' + surfaceLine(L) + '"/>');
    // tunnels, per race (hidden unless that race is shown)
    ['before', 'after'].forEach(function (rk) {
      var g = '<g class="tunnels" data-race="' + rk + '">';
      segInfo[rk].segs.forEach(function (sg) {
        var d = tunnelD(L, sg.a, sg.b);
        g += '<path class="rim" d="' + d + '"/><path class="tun" pathLength="1" data-key="' + sg.key + '" data-a="' + sg.a + '" data-b="' + sg.b + '" data-s="' + sg.s + '" data-e="' + sg.e + '" d="' + d + '"/>';
      });
      segInfo[rk].trails.forEach(function (tr) {
        var sg = segInfo[rk].segs.filter(function (x) { return x.key === tr.key; })[0], o = OFF[tr.ant];
        g += '<path class="trail trail-' + tr.ant + '" data-at="' + tr.at + '" transform="translate(' + o[0] * 0.35 + ' ' + o[1] * 0.35 + ')" d="' + tunnelD(L, sg.a, sg.b) + '"/>';
      });
      parts.push(g + '</g>');
    });
    // chambers
    var hits = { before: {}, after: {} };
    ['before', 'after'].forEach(function (rk) {
      races[rk].steps.forEach(function (s) {
        if (s.dead && s.node && hits[rk][s.node] === undefined) hits[rk][s.node] = s.e;
      });
    });
    var used = { before: {}, after: {} };
    ['before', 'after'].forEach(function (rk) { races[rk].steps.forEach(function (s) { if (s.node) used[rk][s.node] = 1; }); used[rk].gate = 1; });
    Object.keys(NODE).forEach(function (id) {
      var N = L.n[id], nd = NODE[id], cls = 'ch k-' + nd.kind;
      var inB = used.before[id] ? 1 : 0, inA = used.after[id] ? 1 : 0;
      if (id === 'llms') { inB = 1; inA = 1; }
      if (!inB && !inA) return;
      var g = '<g class="' + cls + '" data-node="' + id + '" data-in-before="' + inB + '" data-in-after="' + inA + '"' +
        (hits.before[id] !== undefined ? ' data-hit-before="' + hits.before[id] + '"' : '') +
        (hits.after[id] !== undefined ? ' data-hit-after="' + hits.after[id] + '"' : '') + '>';
      if (nd.kind === 'gate') {
        g += '<ellipse class="hole" cx="' + N[0] + '" cy="' + (N[1] + 6) + '" rx="13" ry="6"/>';
        g += '<g class="sign" transform="translate(' + (N[0] - 30) + ' ' + (N[1] - 34) + ')"><line x1="8" y1="10" x2="8" y2="30"/><rect width="44" height="14" rx="2"/><text x="22" y="10.5">/acme/</text></g>';
      } else if (id === 'llms') {
        g += '<circle class="glow-dead" cx="' + N[0] + '" cy="' + N[1] + '" r="34" fill="url(#deadglow-' + uid + ')"/>';
        g += '<circle class="glow-ok" cx="' + N[0] + '" cy="' + N[1] + '" r="30" fill="url(#okglow-' + uid + ')"/>';
        g += '<ellipse class="pit" cx="' + N[0] + '" cy="' + (N[1] + 4) + '" rx="15" ry="7"/>';
        g += '<rect class="file" x="' + (N[0] - 8) + '" y="' + (N[1] - 7) + '" width="16" height="16" rx="2" transform="rotate(45 ' + N[0] + ' ' + (N[1] + 1) + ')"/>';
        g += '<g class="sign" transform="translate(' + (N[0] - 36) + ' ' + (N[1] - 40) + ')"><line x1="36" y1="14" x2="36" y2="34"/><rect width="72" height="15" rx="2"/><text x="36" y="11">/llms.txt</text></g>';
      } else {
        g += '<circle class="glow-dead" cx="' + N[0] + '" cy="' + N[1] + '" r="40" fill="url(#deadglow-' + uid + ')"/>';
        g += '<circle class="glow-ok" cx="' + N[0] + '" cy="' + N[1] + '" r="36" fill="url(#okglow-' + uid + ')"/>';
        g += '<ellipse class="rimc" cx="' + N[0] + '" cy="' + N[1] + '" rx="24" ry="15.5"/>';
        g += '<ellipse class="cav" cx="' + N[0] + '" cy="' + N[1] + '" rx="21" ry="13"/>';
        if (nd.kind === 'twin') g += '<rect class="twin" x="' + (N[0] - 5) + '" y="' + (N[1] - 5) + '" width="10" height="10" rx="1.5"/>';
        var lx = N[0], ly = N[1] + 30, anchor = 'middle';
        g += '<text class="lab" x="' + lx + '" y="' + ly + '" text-anchor="' + anchor + '">' + esc(nd.label) + '</text>';
      }
      parts.push(g + '</g>');
    });
    // tags
    var bt = races.before, at = races.after;
    function firstHit(r, node) { var s = r.steps.filter(function (x) { return x.node === node && x.dead; })[0]; return s ? s.e : r.dur; }
    var tags = '<g class="tags">';
    tags += tagMarkup(L, 'cd', 'before', 'cd', '0 words without JavaScript', 'dead', firstHit(bt, 'cd'));
    tags += tagMarkup(L, 'llms', 'before', 'llms', '/llms.txt: 404, does not exist', 'dead', firstHit(bt, 'llms'));
    tags += tagMarkup(L, 'dnsrec', 'before', 'dnsrec', '404: dead link', 'dead', firstHit(bt, 'dnsrec'));
    tags += tagMarkup(L, 'v1', 'before', 'v1', 'outdated page: old values copied', 'dead', bt.firstWrong);
    tags += tagMarkup(L, 'cdA', 'after', 'cd', '0 words without JavaScript · twin added', 'muted', firstHit(at, 'cd'));
    tags += tagMarkup(L, 'cdmd', 'after', 'cdmd', 'solved here: 3 of 3 cited this twin', 'ok', at.firstSolve);
    parts.push(tags + '</g>');
    // ants at their settled positions for the shown race
    var R = races[show], end = segInfo[show].end, last = {};
    R.steps.forEach(function (s) { if (s.seg) last[s.a] = s; });
    parts.push('<g class="ants">');
    ANTS.forEach(function (a) {
      var N = L.n[end[a]], o = OFF[a], ls = last[a], deg = 0;
      if (ls) { var A = L.n[ls.from], B = L.n[ls.node]; deg = Math.atan2(B[1] - A[1], B[0] - A[0]) * 180 / Math.PI; }
      var outcome = R.ants.filter(function (x) { return x.ant === a; })[0].outcome;
      parts.push(antMarkup(a, N[0] + o[0], N[1] + o[1], deg, outcome === 'solved' ? 'solved' : 'dead'));
    });
    parts.push('</g></svg>');
    return parts.join('');
  }

  /* ---------------- player (browser only) ---------------- */
  function Player(svg, races, opts) {
    this.svg = svg; this.races = races; this.opts = opts || {};
    this.L = LAYOUTS[svg.getAttribute('data-layout')];
    this.ants = {}; var self = this;
    ANTS.forEach(function (a) { self.ants[a] = { el: svg.querySelector('.ant-' + a), deg: 0 }; });
    this.paths = {};
    ['before', 'after'].forEach(function (rk) {
      self.paths[rk] = {};
      [].forEach.call(svg.querySelectorAll('.tunnels[data-race="' + rk + '"] .tun'), function (p) { self.paths[rk][p.getAttribute('data-key')] = { el: p, len: p.getTotalLength(), a: p.getAttribute('data-a') }; });
    });
    this.fitTags();
  }
  Player.prototype.fitTags = function () {
    [].forEach.call(this.svg.querySelectorAll('.tag'), function (g) {
      var t = g.querySelector('text'), r = g.querySelector('rect'), ln = g.querySelector('line');
      try { var bb = t.getBBox(); if (bb.width > 0) r.setAttribute('width', Math.round(bb.width + 18)); } catch (e) { /* not rendered */ }
      var x = +r.getAttribute('x'), w = +r.getAttribute('width'), nx = +ln.getAttribute('x2');
      ln.setAttribute('x1', Math.max(x + 6, Math.min(x + w - 6, nx)));
    });
  };
  Player.prototype.at = function (rk, t) {
    var R = this.races[rk], svg = this.svg, self = this, L = this.L;
    svg.setAttribute('data-race', rk);
    // tunnels
    var P = this.paths[rk];
    Object.keys(P).forEach(function (k) {
      var el = P[k].el, s = +el.getAttribute('data-s'), e = +el.getAttribute('data-e');
      var p = t >= e ? 1 : t <= s ? 0 : (t - s) / (e - s);
      el.style.strokeDashoffset = String(1 - p);
    });
    [].forEach.call(svg.querySelectorAll('.tunnels[data-race="' + rk + '"] .trail'), function (el) { el.classList.toggle('on', t >= +el.getAttribute('data-at')); });
    [].forEach.call(svg.querySelectorAll('.tag[data-race="' + rk + '"]'), function (el) { el.classList.toggle('on', t >= +el.getAttribute('data-at')); });
    [].forEach.call(svg.querySelectorAll('.ch'), function (el) {
      var h = el.getAttribute('data-hit-' + rk);
      el.classList.toggle('hit', h !== null && t >= +h);
      el.classList.toggle('fresh', h !== null && t >= +h && t < +h + 1400);
      el.classList.toggle('dug', el.getAttribute('data-in-' + rk) === '1');
    });
    var solveNode = svg.querySelector('.ch[data-node="cdmd"]');
    if (solveNode) solveNode.classList.toggle('win', rk === 'after' && t >= R.firstSolve);
    // ants
    ANTS.forEach(function (a) {
      var A = self.ants[a], steps = R.steps.filter(function (s) { return s.a === a; }), cur = null;
      for (var i = 0; i < steps.length; i++) if (steps[i].s <= t) cur = steps[i];
      var node = cur ? (t >= cur.e ? cur.at : cur.from) : 'gate', x, y, moving = false, searching = false;
      var N = L.n[node]; x = N[0]; y = N[1];
      if (cur && t < cur.e && cur.seg) {
        var path = P[cur.seg], f = (t - cur.s) / (cur.e - cur.s); f = f < .5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2;
        var fwd = path.a === cur.from, u = fwd ? f : 1 - f, u2 = Math.max(0, Math.min(1, u + (fwd ? .02 : -.02)));
        var p1 = path.el.getPointAtLength(u * path.len), p2 = path.el.getPointAtLength(u2 * path.len);
        x = p1.x; y = p1.y; moving = true;
        if (Math.abs(p2.x - p1.x) + Math.abs(p2.y - p1.y) > .01) A.deg = Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180 / Math.PI;
      } else if (cur && t < cur.e && (cur.tool === 'search' || cur.tool === 'answer')) searching = true;
      var o = OFF[a], meta = R.ants.filter(function (m) { return m.ant === a; })[0];
      var done = steps.length && t >= steps[steps.length - 1].e;
      A.el.setAttribute('transform', 'translate(' + r1(x + o[0]) + ' ' + r1(y + o[1]) + ') rotate(' + Math.round(A.deg) + ')');
      A.el.classList.toggle('walk', moving);
      A.el.classList.toggle('search', searching);
      A.el.classList.toggle('dead', done && meta.outcome !== 'solved');
      A.el.classList.toggle('solved', done && meta.outcome === 'solved');
      A.el.classList.toggle('flash', !!(cur && cur.dead && t >= cur.e && t < cur.e + 900));
    });
  };

  // a race clock shared by several players (wide + tall drawings, deck slides)
  function Clock(players, races, opts) {
    this.players = players; this.races = races; this.opts = opts || {};
    this.speed = this.opts.speed || 3; this.rk = 'before'; this.t = 0; this.raf = 0; this.playing = false;
  }
  Clock.prototype.render = function () {
    var self = this;
    this.players.forEach(function (p) { p.at(self.rk, self.t); });
    if (this.opts.onFrame) this.opts.onFrame(this.rk, this.t, this.races[this.rk]);
  };
  Clock.prototype.settle = function (rk) { this.stop(); this.rk = rk; this.t = this.races[rk].dur + 1; this.render(); };
  Clock.prototype.stop = function () { cancelAnimationFrame(this.raf); this.playing = false; };
  Clock.prototype.play = function (rk, from) {
    var self = this; this.stop(); this.rk = rk; this.t = from || 0; this.playing = true;
    var last = performance.now(), dur = this.races[rk].dur;
    function tick(now) {
      self.t += (now - last) * self.speed; last = now;
      if (self.t >= dur + 600) { self.t = dur + 1; self.render(); self.playing = false; if (self.opts.onEnd) self.opts.onEnd(rk); return; }
      self.render(); self.raf = requestAnimationFrame(tick);
    }
    this.render(); this.raf = requestAnimationFrame(tick);
  };

  var api = { scene: scene, segments: segments, Player: Player, Clock: Clock, LAYOUTS: LAYOUTS, NODE: NODE, ANTS: ANTS };
  root.Formicarium = api;
})(typeof window !== 'undefined' ? window : globalThis);
