// Sift site interactions. Progressive enhancement: with no JS every page reads
// in full and shows final numbers. Served from this site (CSP script-src 'self').
(function () {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var hover = window.matchMedia && window.matchMedia("(hover: hover)").matches;
  var F = window.FORGE;
  var NS = "http://www.w3.org/2000/svg";
  function tool(box, k, o) { o = o || {}; if (reduce) o.instant = true; return F.melter(box, k, o); }
  function forged(k, cls) {
    var g = document.createElementNS(NS, "svg");
    g.setAttribute("viewBox", "0 0 100 100");
    g.setAttribute("aria-hidden", "true");
    g.setAttribute("class", "fg" + (cls ? " " + cls : ""));
    F.fill(g, k);
    return g;
  }

  if (F) {
    // The heyife mark in the footer: still, flat steel.
    document.querySelectorAll(".wm .lgo").forEach(function (l) {
      l.innerHTML = '<span class="mk"></span><span class="tx">heyife</span>';
      tool(l.querySelector(".mk"), "hi", { instant: true });
    });
    // Arrows are forged tools. On a button the arrow melts on hover
    // (arrow to check, out to arrow); everywhere else it stays still.
    var MAP = [["M3 8h10M9 4l4 4-4 4", "arrow", "check"], ["M5 11 11 5M6 5h5v5", "out", "arrow"]];
    document.querySelectorAll('svg[viewBox="0 0 16 16"]').forEach(function (s) {
      var p = s.querySelector("path"), d = p && p.getAttribute("d");
      var hit = MAP.filter(function (x) { return x[0] === d; })[0];
      if (!hit) return;
      var b = s.closest(".btn, .ghost");
      if (b) {
        var box = document.createElement("span");
        box.className = "fx";
        s.replaceWith(box);
        var m = tool(box, hit[1], { instant: true, dur: 800, max: 6, sheen: b.classList.contains("btn") ? "light" : "dark" });
        if (hover) F.hoverPair(b, m, hit[1], hit[2]);
        return;
      }
      s.replaceWith(forged(hit[1]));
    });
    // Library rows carry a still arrow.
    document.querySelectorAll(".related a").forEach(function (a) { a.appendChild(forged("arrow")); });
    // Verdicts: the forged check for a pass, the close for a fail, the minus for stale.
    var mark = function (i, v) { if (!i || i.firstChild) return; i.appendChild(forged(v === "ok" ? "check" : v === "old" ? "minus" : "close")); };
    document.querySelectorAll(".sv").forEach(function (sv) { mark(sv.querySelector("i"), sv.classList.contains("ok") ? "ok" : "bad"); });
    document.querySelectorAll("[data-verdict]").forEach(function (t) { mark(t.querySelector(".v i"), t.getAttribute("data-verdict")); });
  }

  // The steel bar: sits under the active item and slides, stopping sharply.
  function steelBar(wrap, gap) {
    var bar = document.createElement("span");
    bar.className = "sbar";
    bar.setAttribute("aria-hidden", "true");
    wrap.appendChild(bar);
    var cur = null, moved = false;
    var place = function () {
      if (!cur || !cur.offsetWidth) { bar.style.width = "0"; return; }
      var r = wrap.getBoundingClientRect(), c = cur.getBoundingClientRect();
      bar.style.width = c.width + "px";
      bar.style.transform = "translate(" + (c.left - r.left + wrap.scrollLeft) + "px," + (c.bottom - r.top + wrap.scrollTop - gap) + "px)";
    };
    window.addEventListener("resize", place);
    if (document.fonts) document.fonts.ready.then(place);
    return function (el) {
      cur = el;
      if (moved && !reduce) bar.style.transition = "transform .45s var(--snap), width .45s var(--snap)";
      place();
      moved = true;
    };
  }
  window.SIFT_BAR = steelBar;

  // Header: solid once scrolled, and the bar under the current page.
  var hdr = document.getElementById("hdr");
  if (hdr) {
    var solid = function () { hdr.classList.toggle("sc", window.scrollY > 8); };
    solid();
    window.addEventListener("scroll", solid, { passive: true });
  }
  var nav = document.querySelector(".fd-r");
  var here = nav && nav.querySelector('[aria-current="page"]');
  if (nav && here) steelBar(nav, 10)(here);

  // Phone menu: three bars melt into a close.
  var rg = document.getElementById("rg"), pn = document.getElementById("pn");
  if (rg && pn) {
    var mt = F ? tool(rg.querySelector(".fx"), "menu", { instant: true, dur: 800, max: 6 }) : null;
    var set = function (open) { pn.hidden = !open; rg.setAttribute("aria-expanded", String(open)); if (mt) mt.to(open ? "close" : "menu"); };
    rg.addEventListener("click", function (e) { e.stopPropagation(); set(pn.hidden); });
    document.addEventListener("click", function (e) { if (!pn.hidden && !pn.contains(e.target)) set(false); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !pn.hidden) { set(false); rg.focus(); } });
  }

  // Home and agents: sections slide in as they arrive. Nothing is hidden
  // without JS, with reduced motion, or for what is already on screen.
  if (document.body.classList.contains("home") && !reduce && "IntersectionObserver" in window) {
    var rv = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add("in"); rv.unobserve(e.target); }
      });
    }, { rootMargin: "0px 0px -8% 0px" });
    document.querySelectorAll("[data-rv]").forEach(function (el) {
      if (el.getBoundingClientRect().top < window.innerHeight) return;
      el.classList.add("rv");
      rv.observe(el);
    });
  }

  // Home: small forged marks in the typed session.
  if (F) document.querySelectorAll("[data-ic]").forEach(function (i) { i.appendChild(forged(i.getAttribute("data-ic"))); });

  // The typed agent session: lines type in once, when it comes into view.
  var tsb = document.getElementById("tsb");
  if (tsb && !reduce && "IntersectionObserver" in window) {
    tsb.classList.add("arm");
    var tio = new IntersectionObserver(function (es) {
      if (es[0].isIntersecting) { tsb.classList.add("go"); tio.disconnect(); }
    }, { threshold: 0.3 });
    tio.observe(tsb);
  }

  // The walkthrough: one step at a time. Tabs carry Sift's verdict, the bar
  // slides to the open one, Back and Next step through. It steps on by itself
  // once, only while on screen, and stops for good when the reader takes over.
  document.querySelectorAll("[data-walk]").forEach(function (sec) {
    var ol = sec.querySelector(".wk");
    if (!ol) return;
    var steps = Array.prototype.slice.call(ol.children);
    var tabs = document.createElement("div");
    tabs.className = "wk-t";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Steps");
    var foot = document.createElement("div");
    foot.className = "wk-f";
    foot.innerHTML = '<span class="n"></span><div><button type="button" class="ghost small" data-d="-1">Back</button><button type="button" class="ghost small" data-d="1">Next</button></div>';
    var cur = 0, auto = null, taken = false;
    var btns = steps.map(function (li, i) {
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "tab");
      var ic = document.createElement("i");
      var v = li.getAttribute("data-verdict");
      if (F) ic.appendChild(forged(v === "ok" ? "check" : "close"));
      var no = document.createElement("span");
      no.className = "no";
      no.textContent = String(i + 1).padStart(2, "0");
      b.appendChild(no);
      b.appendChild(ic);
      b.appendChild(document.createTextNode(li.querySelector(".wk-n").textContent));
      b.addEventListener("click", function () { stop(); go(i); });
      li.setAttribute("role", "tabpanel");
      tabs.appendChild(b);
      return b;
    });
    ol.classList.add("js");
    ol.before(tabs);
    ol.after(foot);
    var move = steelBar(tabs, 3);
    var back = foot.querySelectorAll("button")[0], next = foot.querySelectorAll("button")[1];
    function go(i) {
      cur = Math.max(0, Math.min(steps.length - 1, i));
      steps.forEach(function (s, k) { s.classList.toggle("on", k === cur); });
      btns.forEach(function (t, k) { t.setAttribute("aria-selected", String(k === cur)); t.tabIndex = k === cur ? 0 : -1; });
      foot.querySelector(".n").textContent = (cur + 1) + " of " + steps.length;
      back.disabled = cur === 0;
      next.disabled = cur === steps.length - 1;
      move(btns[cur]);
      // Instant: in Chrome a smooth scroll here cancels a smooth page scroll.
      if (tabs.scrollWidth > tabs.clientWidth) tabs.scrollLeft = Math.max(0, btns[cur].offsetLeft - 20);
    }
    function stop() { taken = true; if (auto) { clearInterval(auto); auto = null; } }
    foot.addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) { stop(); go(cur + Number(b.getAttribute("data-d"))); } });
    tabs.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      stop(); go(cur + (e.key === "ArrowRight" ? 1 : -1)); btns[cur].focus();
    });
    var hold = function () {
      ol.style.minHeight = "";
      steps.forEach(function (s) { s.classList.add("on"); });
      var m = Math.max.apply(null, steps.map(function (s) { return s.offsetHeight; }));
      steps.forEach(function (s, k) { s.classList.toggle("on", k === cur); });
      ol.style.minHeight = m + "px";
    };
    go(0);
    hold();
    window.addEventListener("resize", hold);
    if (document.fonts) document.fonts.ready.then(hold);
    var tick = function () { if (cur >= steps.length - 1) { stop(); return; } go(cur + 1); };
    // Play from the first step, whatever happened before. "Watch a session"
    // links here, so the session always plays when someone asks to watch it.
    function play() {
      if (auto) clearInterval(auto);
      auto = null;
      taken = false;
      go(0);
      if (!reduce) auto = setInterval(tick, 4200);
    }
    document.querySelectorAll('a[href="#' + sec.id + '"]').forEach(function (a) {
      a.addEventListener("click", function (e) {
        e.preventDefault();
        play();
        var hdr = document.getElementById("hdr");
        // On a phone the heading fills the screen, so land on the step tabs
        // and show the first step; wider screens show the whole section.
        var phone = window.matchMedia("(max-width: 860px)").matches;
        var target = phone ? tabs : sec;
        var y = target.getBoundingClientRect().top + window.scrollY - (hdr ? hdr.offsetHeight : 0) - (phone ? 12 : 0);
        window.scrollTo({ top: Math.max(0, y), behavior: reduce ? "auto" : "smooth" });
        // If the smooth scroll did not start (Chrome sometimes drops it), jump.
        var from = window.scrollY;
        setTimeout(function () { if (Math.abs(window.scrollY - from) < 4 && Math.abs(y - from) > 4) window.scrollTo(0, Math.max(0, y)); }, 700);
        if (history.replaceState) history.replaceState(null, "", "#" + sec.id);
        btns[0].focus({ preventScroll: true });
      });
    });
    if (!reduce && "IntersectionObserver" in window) {
      var wio = new IntersectionObserver(function (es) {
        var on = es[0].isIntersecting;
        if (on && !auto && !taken && cur < steps.length - 1) {
          auto = setInterval(tick, 4200);
        } else if (!on && auto) { clearInterval(auto); auto = null; }
      }, { threshold: 0.25 });
      wio.observe(ol);
    }
  });

  // Timeline: the first step is current; pointing at another makes it current.
  document.querySelectorAll(".tl").forEach(function (tl) {
    var items = Array.prototype.slice.call(tl.children);
    var set = function (li) { items.forEach(function (x) { x.classList.toggle("on", x === li); }); };
    set(items[0]);
    items.forEach(function (li) {
      li.addEventListener("mouseenter", function () { set(li); });
      li.addEventListener("focusin", function () { set(li); });
    });
  });

  // Offcuts on a rack, once, quietly, behind the closing call.
  var start = document.getElementById("start");
  if (start && document.body.classList.contains("home")) {
    var sv = document.createElementNS(NS, "svg");
    sv.setAttribute("class", "pat");
    sv.setAttribute("viewBox", "0 0 600 260");
    sv.setAttribute("preserveAspectRatio", "xMidYMid slice");
    sv.setAttribute("aria-hidden", "true");
    var pth = "";
    for (var row = 0; row < 9; row++) {
      var y = row * 30, x = -40 + (row % 2) * 22, n = 0;
      while (x < 640) {
        var lg = ((n * 7 + row * 5) % 11) === 0, L = lg ? 96 : 30;
        pth += '<path d="M' + x + " " + (y + 14) + "L" + (x + 9) + " " + y + "H" + (x + L) + "L" + (x + L - 9) + " " + (y + 14) + 'Z" opacity="' + (lg ? 0.85 : 0.16) + '"/>';
        x += L + 14; n++;
      }
    }
    sv.innerHTML = '<g fill="#f4f4f6">' + pth + "</g>";
    start.insertBefore(sv, start.firstChild);
  }

  // The demo: a short run, then the numbers count up to the same answer.
  var demo = document.querySelector("[data-demo]");
  if (demo) {
    var nums = Array.prototype.slice.call(demo.querySelectorAll("[data-to]"));
    var status = demo.querySelector("[data-status]");
    var pct = demo.querySelector("[data-pct]");
    var bar = demo.querySelector("[data-bar]");
    var box = demo.querySelector(".nums");
    var btn = demo.querySelector("[data-run]");
    var caption = demo.querySelector("[data-caption]");
    var doneText = status ? status.textContent : "";
    var runs = 0;
    var running = false;
    var steps = ["Reading accounts.csv and invoices.csv", "Matching on account_id", "Checking due dates"];

    // The band under the numbers: one square per row read, filled in order,
    // so it reads as a count: the answer in off-white, the other matches in
    // muted steel, the rows that didn't match left dark.
    var cv = demo.querySelector("canvas[data-rows]");
    var ROWS = 2350, MATCHED = 1010, ANSWER = 64;
    var readP = 1, countT = 1;
    function paint() {
      if (!cv) return;
      var w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1;
      if (!w || !h) return;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      var ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // Steel only: unread rows faint, read rows graphite, matches muted,
      // the answer off-white.
      var cs = getComputedStyle(cv);
      var cLine = cs.getPropertyValue("--c0").trim() || "#1c1c20";
      var cRead = cs.getPropertyValue("--c1").trim() || "#4a4f57";
      var cText = cs.getPropertyValue("--c2").trim() || "#a8a8b0";
      var cAcc = cs.getPropertyValue("--c3").trim() || "#f4f4f6";
      var rows = Math.max(1, Math.floor(h / Math.sqrt((w * h) / ROWS)));
      var cols = Math.ceil(ROWS / rows);
      while (cols * (h / rows) > w) { rows += 1; cols = Math.ceil(ROWS / rows); }
      var sx = w / cols, sy = h / rows;
      var size = Math.max(1, Math.floor(Math.min(sx, sy) * 0.5));
      var readN = Math.round(readP * ROWS);
      for (var i = 0; i < ROWS; i++) {
        var c = cLine;
        if (i < readN) c = cRead;
        if (countT > 0 && i < MATCHED * countT) c = cText;
        if (countT > 0 && i < ANSWER * countT) c = cAcc;
        ctx.fillStyle = c;
        ctx.fillRect(Math.round(Math.floor(i / rows) * sx), Math.round((i % rows) * sy), size, size);
      }
    }
    if (cv) {
      paint();
      var rz;
      window.addEventListener("resize", function () { clearTimeout(rz); rz = setTimeout(paint, 100); });
    }

    function show(t) {
      var e = 1 - Math.pow(1 - t, 3);
      nums.forEach(function (n) {
        var to = parseFloat(n.getAttribute("data-to"));
        var dp = parseInt(n.getAttribute("data-dp") || "0", 10);
        var v = to * e;
        var text = dp ? v.toFixed(dp) : Math.round(v).toLocaleString("en-GB");
        n.firstChild.nodeValue = text + (n.getAttribute("data-suffix") || "");
      });
    }

    function run() {
      if (running) return;
      running = true;
      runs += 1;
      if (btn) { btn.disabled = true; btn.textContent = "Running"; }
      if (reduce) { finish(); return; }
      var read = 1100, count = 800, start = performance.now();
      show(0);
      function frame(now) {
        var el = now - start;
        if (el < read) {
          var p = el / read;
          status.textContent = steps[p < 0.4 ? 0 : p < 0.75 ? 1 : 2];
          pct.textContent = Math.round(p * 100) + "%";
          bar.style.width = Math.round(p * 100) + "%";
          box.style.opacity = "0.35";
          readP = p; countT = 0; paint();
        } else if (el < read + count) {
          status.textContent = "Counting";
          pct.textContent = "";
          bar.style.width = "100%";
          box.style.opacity = "1";
          show((el - read) / count);
          readP = 1; countT = (el - read) / count; paint();
        } else {
          finish();
          return;
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }

    function finish() {
      show(1);
      readP = 1; countT = 1; paint();
      status.textContent = doneText;
      pct.textContent = "";
      bar.style.width = "100%";
      box.style.opacity = "1";
      if (runs > 1 && caption) caption.textContent = "Run " + runs + ": same files, same answer.";
      if (btn) { btn.disabled = false; btn.textContent = "Run it again"; }
      running = false;
    }

    if (btn) btn.addEventListener("click", run);
    if ("IntersectionObserver" in window && !reduce) {
      var io = new IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) { io.disconnect(); run(); }
      }, { threshold: 0.4 });
      io.observe(demo);
    }
  }

  // The session: click a step to see what Sift did with it, or play the
  // session and each one gets its verdict in turn. Everything shown is in the page.
  document.querySelectorAll("[data-check]").forEach(function (box) {
    var figs = Array.prototype.slice.call(box.querySelectorAll("[data-fig]"));
    var traces = box.querySelectorAll("[data-trace]");
    var status = box.querySelector("[data-check-status]");
    var runBtn = box.querySelector("[data-check-run]");
    var verdictOf = function (f) {
      var t = box.querySelector('[data-trace="' + f.getAttribute("data-fig") + '"]');
      return t ? t.getAttribute("data-verdict") : "";
    };
    var show = function (f) {
      var key = f.getAttribute("data-fig");
      figs.forEach(function (x) { x.setAttribute("aria-pressed", String(x === f)); });
      traces.forEach(function (t) {
        var on = t.getAttribute("data-trace") === key;
        t.hidden = !on;
        if (on) { t.classList.remove("tick"); void t.offsetWidth; t.classList.add("tick"); }
      });
      var v = verdictOf(f);
      f.classList.add(v);
      var label = box.querySelector('[data-trace="' + key + '"] .v');
      if (label) f.setAttribute("title", label.textContent);
      tally();
    };
    var tally = function () {
      var seen = figs.filter(function (f) { return /\b(ok|bad|old)\b/.test(f.className); });
      if (!status) return;
      if (seen.length < figs.length) { status.textContent = seen.length + " of " + figs.length + " checked."; return; }
      status.textContent = status.getAttribute("data-done") || "All " + figs.length + " checked.";
    };
    // Without this script every record stays open and the page reads in full.
    traces.forEach(function (t) { t.hidden = t.getAttribute("data-trace") !== "none"; });
    figs.forEach(function (f) {
      f.setAttribute("aria-pressed", "false");
      f.addEventListener("click", function () { show(f); });
    });
    // Playing: each line arrives, Sift's verdict follows it, and the record
    // opens beside it. A click on a step, or reduced motion, skips to the end.
    var sess = box.querySelector("[data-sess]");
    var lines = sess ? Array.prototype.slice.call(sess.children) : [];
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var timers = [];
    var playing = false;
    var at = function (ms, fn) { timers.push(setTimeout(fn, ms)); };
    var finish = function () {
      timers.forEach(clearTimeout); timers = []; playing = false;
      if (sess) sess.classList.remove("armed");
      figs.forEach(function (f) { f.classList.add(verdictOf(f)); });
      tally();
      if (runBtn) runBtn.textContent = sess ? "Replay" : "Run it again";
    };
    var play = function () {
      if (playing) return;
      timers.forEach(clearTimeout); timers = [];
      if (still || !sess) {
        finish();
        var w = figs.filter(function (x) { return verdictOf(x) === "bad"; })[0];
        if (w) show(w);
        return;
      }
      playing = true;
      figs.forEach(function (f) { f.classList.remove("ok", "bad", "old"); f.setAttribute("aria-pressed", "false"); });
      lines.forEach(function (l) { l.classList.remove("in"); });
      traces.forEach(function (t) { t.hidden = t.getAttribute("data-trace") !== "none"; });
      sess.classList.add("armed");
      if (runBtn) runBtn.textContent = "Playing";
      if (status) status.textContent = "Playing. " + figs.length + " steps.";
      var t = 150;
      lines.forEach(function (l) {
        var isStep = l.hasAttribute("data-fig");
        at(t, function () { l.classList.add("in"); });
        if (isStep) at(t + 750, function () { show(l); });
        t += isStep ? 1650 : 1100;
      });
      at(t + 300, function () {
        var wrong = figs.filter(function (x) { return verdictOf(x) === "bad"; })[0];
        if (wrong) show(wrong);
        finish();
      });
    };
    figs.forEach(function (f) { f.addEventListener("click", function () { if (playing) finish(); }, true); });
    if (runBtn) runBtn.addEventListener("click", function () { if (playing) finish(); else play(); });
    // "Find the wrong number" links here: glide to the check, then run it.
    if (box.id) document.querySelectorAll('a[href="#' + box.id + '"]').forEach(function (a) {
      a.addEventListener("click", function (e) {
        e.preventDefault();
        var hdr = document.getElementById("hdr");
        var y = Math.max(0, box.getBoundingClientRect().top + window.scrollY - (hdr ? hdr.offsetHeight : 0));
        window.scrollTo({ top: y, behavior: still ? "auto" : "smooth" });
        var from = window.scrollY;
        setTimeout(function () { if (Math.abs(window.scrollY - from) < 4 && Math.abs(y - from) > 4) window.scrollTo(0, y); }, 700);
        if (history.replaceState) history.replaceState(null, "", "#" + box.id);
        setTimeout(function () { if (!playing) play(); }, still ? 0 : 800);
      });
    });
    // Plays once by itself when the session scrolls into view.
    if (sess && !still && "IntersectionObserver" in window) {
      sess.classList.add("armed");
      var seen = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) { seen.disconnect(); play(); }
        });
      }, { threshold: 0.35 });
      seen.observe(sess);
    }
  });

  // The comparison switch: both sides stay in the page; the switch picks one.
  document.querySelectorAll("[data-compare]").forEach(function (wrap) {
    var buttons = wrap.querySelectorAll("[data-show]");
    var panels = wrap.querySelectorAll("[data-panel]");
    panels.forEach(function (p, i) { p.hidden = i > 0; });
    var seg = wrap.querySelector(".seg");
    var move = seg ? steelBar(seg, 6) : null;
    if (move) move(wrap.querySelector('[data-show][aria-pressed="true"]') || buttons[0]);
    buttons.forEach(function (b) {
      b.addEventListener("click", function () {
        var which = b.getAttribute("data-show");
        buttons.forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
        if (move) move(b);
        panels.forEach(function (p) {
          var on = p.getAttribute("data-panel") === which;
          p.hidden = !on;
          if (on) { p.classList.remove("tick"); void p.offsetWidth; p.classList.add("tick"); }
        });
      });
    });
  });

  // Copy buttons.
  document.querySelectorAll("[data-copy]").forEach(function (b) {
    var label = b.textContent;
    b.addEventListener("click", function () {
      var target = document.getElementById(b.getAttribute("data-copy"));
      if (!target) return;
      var done = function () {
        b.textContent = "Copied";
        setTimeout(function () { b.textContent = label; }, 1600);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(target.textContent).then(done, done);
      else done();
    });
  });

  // The docs contents rail follows the section you are reading.
  var rail = document.querySelector(".rail");
  if (rail && "IntersectionObserver" in window) {
    var links = Array.prototype.slice.call(rail.querySelectorAll('a[href^="#"]'));
    var railBar = steelBar(rail, 4);
    var spy = new IntersectionObserver(function (entries) {
      var hit = entries.filter(function (e) { return e.isIntersecting; })[0];
      if (!hit) return;
      links.forEach(function (a) {
        var on = a.getAttribute("href") === "#" + hit.target.id;
        a.classList.toggle("on", on);
        if (on) { a.setAttribute("aria-current", "location"); railBar(a); if (rail.scrollWidth > rail.clientWidth) rail.scrollTo({ left: a.offsetLeft - 24, behavior: reduce ? "auto" : "smooth" }); }
        else a.removeAttribute("aria-current");
      });
    }, { rootMargin: "0px 0px -65% 0px" });
    links.forEach(function (a) {
      var el = document.getElementById(a.getAttribute("href").slice(1));
      if (el) spy.observe(el);
    });
  }

  // One anonymous page view, so we can tell which pages search and AI
  // assistants send people to. Same posture as the cleaner app: cookieless
  // (PostHog counts visitors by a server-side hash), nothing written to
  // cookies or storage, no autocapture, no recording. Off when the build has
  // no PostHog key (self-hosters) and in the cleaner's private mode.
  var PH_KEY = "__SIFT_POSTHOG_KEY__";

  // Browser, OS and device in the names the cleaner app's PostHog library
  // uses, so both kinds of page view group together. PostHog does not read
  // the user agent of a raw event, and cookieless mode drops the IP before any
  // location lookup, so the time zone stands in for where a visitor is.
  function siftUa(ua) {
    var b = "Other", o = "Other", d = "Desktop", m;
    if (/Edg(e|A|iOS)?\//.test(ua)) b = "Microsoft Edge";
    else if (/OPR\/|Opera/.test(ua)) b = "Opera";
    else if (/SamsungBrowser\//.test(ua)) b = "Samsung Internet";
    else if (/CriOS\//.test(ua)) b = "Chrome iOS";
    else if (/FxiOS\//.test(ua)) b = "Firefox iOS";
    else if (/Firefox\//.test(ua)) b = "Firefox";
    else if (/Chrome\//.test(ua)) b = "Chrome";
    else if (/Safari\//.test(ua)) b = /Mobile\//.test(ua) ? "Mobile Safari" : "Safari";
    m = ua.match(/(?:Edg\w*|OPR|SamsungBrowser|CriOS|FxiOS|Firefox|Chrome|Version)\/(\d+)/);
    if (/iPhone|iPad|iPod/.test(ua)) o = "iOS";
    else if (/Android/.test(ua)) o = "Android";
    else if (/CrOS/.test(ua)) o = "Chrome OS";
    else if (/Windows/.test(ua)) o = "Windows";
    else if (/Mac OS X|Macintosh/.test(ua)) o = "Mac OS X";
    else if (/Linux/.test(ua)) o = "Linux";
    if (/iPad|Tablet/.test(ua) || (o === "Android" && !/Mobile/.test(ua))) d = "Tablet";
    else if (/Mobi|iPhone|iPod/.test(ua)) d = "Mobile";
    return { browser: b, browserVersion: m ? Number(m[1]) : null, os: o, deviceType: d };
  }

  if (PH_KEY.indexOf("phc_") === 0 && window.fetch) {
    var priv = false;
    try { priv = localStorage.getItem("sift.privateMode") === "1"; } catch (e) { /* no storage */ }
    if (!priv) {
      var loc = window.location;
      var ref = document.referrer || "";
      var refHost = "$direct";
      // The page someone came from, without its query string: a search or a
      // private link's token stays where it was.
      if (ref) { try { var ru = new URL(ref); refHost = ru.host; ref = ru.origin + ru.pathname; } catch (e) { refHost = ""; ref = ""; } }
      var ua = siftUa(navigator.userAgent || "");
      var tz = null;
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { /* old browser */ }
      var props = {
        $browser: ua.browser,
        $browser_version: ua.browserVersion,
        $os: ua.os,
        $device_type: ua.deviceType,
        $timezone: tz,
        $current_url: loc.origin + loc.pathname,
        $host: loc.host,
        $pathname: loc.pathname,
        $referrer: ref || "$direct",
        $referring_domain: refHost,
        $raw_user_agent: navigator.userAgent.slice(0, 1000),
        $screen_width: window.screen.width,
        $screen_height: window.screen.height,
        $viewport_width: window.innerWidth,
        $viewport_height: window.innerHeight,
        $browser_language: navigator.language,
        $lib: "sift-site",
        $cookieless_mode: true,
        site_page: true
      };
      var q = new URLSearchParams(loc.search);
      ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "gclid", "msclkid"].forEach(function (k) {
        var v = q.get(k);
        if (v) props[k] = v;
      });
      fetch("https://eu.i.posthog.com/i/v0/e/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: PH_KEY,
          event: "$pageview",
          distinct_id: "$posthog_cookieless",
          properties: props,
          timestamp: new Date().toISOString()
        }),
        credentials: "omit",
        keepalive: true
      }).catch(function () { /* best effort */ });
    }
  }
})();
