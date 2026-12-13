// Guides library filter: client-side search + category chips.
// Progressive enhancement, with no JS every section and link is visible.
// Served same-origin so it satisfies the strict CSP (script-src 'self').
(function () {
  "use strict";

  var search = document.getElementById("guide-search");
  var chipsWrap = document.getElementById("guide-chips");
  var noResults = document.getElementById("guide-noresults");
  var clearBtn = document.getElementById("guide-clear");
  if (!search || !chipsWrap) return;

  var sections = Array.prototype.slice.call(document.querySelectorAll(".guide-section"));
  var chips = Array.prototype.slice.call(chipsWrap.querySelectorAll(".chip"));
  var activeCat = "all";
  // The steel bar under the active topic (site.js makes it).
  var move = window.SIFT_BAR ? window.SIFT_BAR(chipsWrap, 6) : null;

  function apply() {
    var q = (search.value || "").trim().toLowerCase();
    var anyVisible = false;

    sections.forEach(function (section) {
      var catOk = activeCat === "all" || section.getAttribute("data-cat") === activeCat;
      var links = Array.prototype.slice.call(section.querySelectorAll(".related a"));
      var shown = 0;

      links.forEach(function (a) {
        var text = (a.textContent || "").toLowerCase();
        var hit = catOk && (q === "" || text.indexOf(q) !== -1);
        a.hidden = !hit;
        if (hit) shown++;
      });

      var showSection = catOk && shown > 0;
      section.hidden = !showSection;
      if (showSection) anyVisible = true;
    });

    if (noResults) noResults.hidden = anyVisible;
  }

  function setActive(cat) {
    activeCat = cat || "all";
    chips.forEach(function (c) {
      var on = c.getAttribute("data-cat") === activeCat;
      c.classList.toggle("is-active", on);
      c.setAttribute("aria-pressed", on ? "true" : "false");
      if (on && move) move(c);
      if (on && chipsWrap && chipsWrap.scrollWidth > chipsWrap.clientWidth) chipsWrap.scrollTo({ left: c.offsetLeft - 20, behavior: "smooth" });
    });
  }

  search.addEventListener("input", apply);

  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      setActive(chip.getAttribute("data-cat"));
      apply();
    });
  });

  if (clearBtn) {
    clearBtn.addEventListener("click", function () {
      search.value = "";
      setActive("all");
      apply();
      search.focus();
    });
  }

  setActive(activeCat);
  apply();
})();
