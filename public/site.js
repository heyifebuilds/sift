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
    var steps = ["Reading crm_companies.csv and product_accounts.csv", "Matching on customer_id", "Checking last orders against 90 days"];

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
        } else if (el < read + count) {
          status.textContent = "Counting";
          pct.textContent = "";
          bar.style.width = "100%";
          box.style.opacity = "1";
          show((el - read) / count);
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
      status.textContent = doneText;
      pct.textContent = "";
      bar.style.width = "100%";
      box.style.opacity = "1";
      if (runs > 1 && caption) caption.textContent = "Run " + runs + ": same file, same answer.";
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

  // The comparison switch: both sides stay in the page; the switch picks one.
  document.querySelectorAll("[data-compare]").forEach(function (wrap) {
    var buttons = wrap.querySelectorAll("[data-show]");
    var panels = wrap.querySelectorAll("[data-panel]");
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
      if (ref) { try { refHost = new URL(ref).host; } catch (e) { refHost = ""; } }
      var ua = siftUa(navigator.userAgent || "");
      var tz = null;
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { /* old browser */ }
      var props = {
        $browser: ua.browser,
        $browser_version: ua.browserVersion,
        $os: ua.os,
        $device_type: ua.deviceType,
        $timezone: tz,
        $current_url: loc.href,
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
