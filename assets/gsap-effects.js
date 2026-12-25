(() => {
  "use strict";

  // Homepage motion layer (GSAP core + ScrollTrigger, vendored in
  // assets/vendor/). Progressive enhancement only: every effect is a
  // gsap.from() tween on transform/opacity, so if GSAP fails to load, is
  // blocked, or the visitor prefers reduced motion, the page renders
  // exactly as it does without this file. Nothing here touches directory
  // state, copy/save logic, or the skeleton release timing.
  const gsap = window.gsap;
  if (!gsap || typeof gsap.matchMedia !== "function") return;

  const grid = document.getElementById("code-grid");
  const MAX_CARD_BATCH = 12;

  // Add .gsap-animating while GSAP drives an element so the stylesheet's
  // own transform transitions (card/button hover) do not lag every frame.
  const markAnimating = targets => {
    gsap.utils.toArray(targets).forEach(el => el.classList.add("gsap-animating"));
  };
  const unmarkAnimating = function () {
    this.targets().forEach(el => el.classList.remove("gsap-animating"));
  };

  gsap.matchMedia().add("(prefers-reduced-motion: no-preference)", context => {
    if (window.ScrollTrigger) gsap.registerPlugin(window.ScrollTrigger);
    const hasScrollTrigger = Boolean(window.ScrollTrigger);
    const cleanups = [];
    let started = false;

    function introTimeline() {
      const heroBits = gsap.utils.toArray(
        ".hero .eyebrow, #hero-title, .hero-intro, .hero-actions > *"
      );
      const stats = gsap.utils.toArray(".overview-stat");
      const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
      if (heroBits.length) {
        markAnimating(heroBits);
        tl.from(heroBits, {
          y: 24, opacity: 0, duration: 0.7, stagger: 0.08,
          clearProps: "transform,opacity",
          onComplete: unmarkAnimating, onInterrupt: unmarkAnimating
        }, 0);
      }
      const art = document.querySelector(".hero-art");
      if (art) {
        tl.from(art, {
          y: 32, opacity: 0, duration: 0.85,
          clearProps: "transform,opacity"
        }, 0.12);
        const stars = gsap.utils.toArray(".hero-art .art-star");
        if (stars.length) {
          tl.from(stars, {
            scale: 0, opacity: 0, duration: 0.55, stagger: 0.12,
            ease: "back.out(2.2)", clearProps: "transform,opacity"
          }, 0.45);
        }
      }
      if (stats.length) {
        // Rise/fade only. The numbers are community-reported estimates and
        // are never count-up animated.
        tl.from(stats, {
          y: 16, opacity: 0, duration: 0.55, stagger: 0.07,
          clearProps: "transform,opacity"
        }, 0.3);
      }
      const note = document.querySelector(".overview > .overview-note");
      if (note) {
        tl.from(note, {
          opacity: 0, duration: 0.5, clearProps: "opacity"
        }, 0.55);
      }
    }

    function scrollReveals() {
      if (!hasScrollTrigger) return;
      gsap.utils.toArray(".directory-heading, .availability-section, .help-section")
        .forEach(section => {
          gsap.from(section, {
            y: 22, opacity: 0, duration: 0.65, ease: "power2.out",
            clearProps: "transform,opacity",
            scrollTrigger: { trigger: section, start: "top 90%", once: true }
          });
        });
      const refresh = () => window.ScrollTrigger.refresh();
      window.addEventListener("load", refresh);
      cleanups.push(() => window.removeEventListener("load", refresh));
    }

    // Card stagger: first render and pure appends (Load more / auto-scroll)
    // only. Search, filter, sort and pagination replace the grid with a
    // different sequence and must stay instant, so they never animate.
    function watchCards() {
      if (!grid) return;
      let previousCodes = [];
      let firstRender = true;
      let queued = false;

      const inspect = () => {
        queued = false;
        const cards = [...grid.querySelectorAll(":scope > .code-card")];
        const codes = cards.map(card => card.dataset.code || "");
        const isAppend = codes.length > previousCodes.length &&
          previousCodes.every((code, index) => codes[index] === code);
        let batch = [];
        if (firstRender && codes.length) {
          batch = cards.slice(0, MAX_CARD_BATCH);
          firstRender = false;
        } else if (isAppend) {
          batch = cards.slice(previousCodes.length, previousCodes.length + MAX_CARD_BATCH);
        }
        previousCodes = codes;
        if (!batch.length) return;
        context.add(() => {
          markAnimating(batch);
          gsap.from(batch, {
            y: 18, opacity: 0, duration: 0.45, stagger: 0.04,
            ease: "power2.out", overwrite: "auto",
            clearProps: "transform,opacity",
            onComplete: unmarkAnimating, onInterrupt: unmarkAnimating
          });
        });
      };

      const observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        queueMicrotask(inspect);
      });
      observer.observe(grid, { childList: true });
      cleanups.push(() => observer.disconnect());
    }

    // Copy success pulse: app.js flips data-copied to "true" only after a
    // resolved clipboard write. Pulse only when that follows a real click
    // on the same button, so cross-tab syncs stay quiet.
    function watchCopy() {
      if (!grid) return;
      let clickedButton = null;
      let clickedAt = 0;
      const onClick = event => {
        const button = event.target.closest(".card-copy");
        if (button) {
          clickedButton = button;
          clickedAt = performance.now();
        }
      };
      grid.addEventListener("click", onClick);
      const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          const button = mutation.target;
          if (button.dataset.copied !== "true") continue;
          if (button !== clickedButton || performance.now() - clickedAt > 1500) continue;
          clickedButton = null;
          context.add(() => {
            markAnimating(button);
            gsap.fromTo(button, { scale: 0.96 }, {
              scale: 1, duration: 0.38, ease: "back.out(3)",
              clearProps: "transform",
              onComplete: unmarkAnimating, onInterrupt: unmarkAnimating
            });
          });
        }
      });
      observer.observe(grid, {
        attributes: true, attributeFilter: ["data-copied"], subtree: true
      });
      cleanups.push(() => {
        grid.removeEventListener("click", onClick);
        observer.disconnect();
      });
    }

    function start() {
      if (started) return;
      started = true;
      introTimeline();
      scrollReveals();
    }

    // The full-page skeleton hides <main> until app.js releases it; starting
    // earlier would play the intro unseen and mis-measure ScrollTriggers.
    // Card/copy watchers attach immediately so the first render is caught.
    watchCards();
    watchCopy();
    if (document.documentElement.classList.contains("is-page-loading")) {
      const release = new MutationObserver(() => {
        if (!document.documentElement.classList.contains("is-page-loading")) {
          release.disconnect();
          start();
        }
      });
      release.observe(document.documentElement, {
        attributes: true, attributeFilter: ["class"]
      });
      // The inline head script force-releases the skeleton at 9s; this is a
      // last-resort guard so effects can never wait forever.
      const guard = window.setTimeout(() => { release.disconnect(); start(); }, 10000);
      cleanups.push(() => { release.disconnect(); window.clearTimeout(guard); });
    } else {
      start();
    }

    return () => cleanups.forEach(fn => fn());
  });
})();
