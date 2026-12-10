// Sift site interactions. Progressive enhancement: with no JS every page reads
// in full and shows final numbers. Served from this site (CSP script-src 'self').
(function () {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function replay(el, cls, ms) {
    el.classList.remove(cls);
    void el.getBoundingClientRect();
    el.classList.add(cls);
    setTimeout(function () { el.classList.remove(cls); }, ms);
  }

  // The Sift mark: the dot drops in on load; a sieve shake and a hop on hover.
  document.querySelectorAll("svg.sm").forEach(function (svg) {
    if (!reduce) replay(svg, "load", 1100);
    var busy = false;
    (svg.closest("a") || svg).addEventListener("mouseenter", function () {
      if (busy || reduce) return;
      busy = true;
      replay(svg, "hp", 1050);
      setTimeout(function () { busy = false; }, 1050);
    });
  });

  // The heyife mark: folds to "hi" on hover, as on heyife.io.
  document.querySelectorAll("svg.hm").forEach(function (svg) {
    var busy = false;
    (svg.closest("a") || svg).addEventListener("mouseenter", function () {
      if (busy || reduce) return;
      busy = true;
      replay(svg, "hp", 1550);
      setTimeout(function () { busy = false; }, 1550);
    });
  });

  // Home only: the headline rises
  // word by word, and sections fade up as they arrive. Nothing is hidden
  // without JS or with reduced motion.
  // Every page: the top bar turns solid once you scroll.
  var hdr = document.querySelector(".hdr");
  if (hdr) {
    var solid = function () { hdr.classList.toggle("solid", window.scrollY > 8); };
    solid();
    window.addEventListener("scroll", solid, { passive: true });
  }
  if (document.body.classList.contains("home")) {
    if (!reduce) {
      document.querySelectorAll("[data-words]").forEach(function (h) {
        h.setAttribute("aria-label", h.textContent);
        var tail = h.querySelector(".dot");
        if (tail) h.removeChild(tail);
        var words = h.textContent.split(" ");
        h.textContent = "";
        words.forEach(function (word, i) {
          var w = document.createElement("span");
          w.className = "w";
          w.setAttribute("aria-hidden", "true");
          var inner = document.createElement("span");
          inner.style.setProperty("--i", i);
          inner.textContent = word;
          w.appendChild(inner);
          h.appendChild(w);
          if (i < words.length - 1) h.appendChild(document.createTextNode(" "));
          else if (tail) inner.appendChild(tail);
        });
      });
      if ("IntersectionObserver" in window) {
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
    }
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
    // so it reads as a count: the answer in orange, the other matches in
    // grey, the rows that didn't match left dark.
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
      var css = getComputedStyle(document.body);
      var cLine = css.getPropertyValue("--line").trim() || "#232327";
      var cRead = css.getPropertyValue("--line2").trim() || "#34343a";
      var cText = css.getPropertyValue("--dim").trim() || "#7c7b75";
      var cAcc = css.getPropertyValue("--accent").trim() || "#ff7a45";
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
      if (runBtn) runBtn.textContent = sess ? "Replay" : "Played";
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
    buttons.forEach(function (b) {
      b.addEventListener("click", function () {
        var which = b.getAttribute("data-show");
        buttons.forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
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
    var spy = new IntersectionObserver(function (entries) {
      var hit = entries.filter(function (e) { return e.isIntersecting; })[0];
      if (!hit) return;
      links.forEach(function (a) {
        var on = a.getAttribute("href") === "#" + hit.target.id;
        a.classList.toggle("on", on);
        if (on) a.setAttribute("aria-current", "location"); else a.removeAttribute("aria-current");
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
