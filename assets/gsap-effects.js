(() => {
  "use strict";

  // Homepage motion layer (GSAP core + ScrollTrigger, vendored in
  // assets/vendor/). Progressive enhancement only: every effect is a
  // gsap.from() tween on transform/opacity, so if GSAP fails to load, is
  // blocked, or the visitor prefers reduced motion, the page renders
  // exactly as it does without this file. Nothing here touches directory
  // state or the skeleton release timing; the only app.js coupling is the
  // one-shot data-copy-confirmed marker it sets after a resolved copy.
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
    let revealsReady = false;
    let refreshFrame = 0;

    // Directory layout changes (search/filter/sort removing cards, Load
    // more appending) move the reveal sections, so cached ScrollTrigger
    // thresholds go stale — a section pulled above the fold could stay
    // stuck at its from() opacity because its trigger point now sits past
    // the maximum scroll. Coalesce refreshes into one per frame.
    function scheduleRefresh() {
      if (!hasScrollTrigger || !revealsReady || refreshFrame) return;
      refreshFrame = window.requestAnimationFrame(() => {
        refreshFrame = 0;
        if (revealsReady) window.ScrollTrigger.refresh();
      });
    }
    cleanups.push(() => {
      revealsReady = false;
      if (refreshFrame) window.cancelAnimationFrame(refreshFrame);
      refreshFrame = 0;
      // Switching to reduced motion mid-animation reverts the tweens, but
      // the marker class is ours: leaving it behind would keep
      // transition:none on those elements for the rest of the visit.
      document.querySelectorAll(".gsap-animating")
        .forEach(el => el.classList.remove("gsap-animating"));
    });

    function introTimeline() {
      const heroBits = gsap.utils.toArray(
        ".hero .eyebrow, #hero-title, .hero-intro"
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
      const heroActions = gsap.utils.toArray(".hero-actions > *");
      if (heroActions.length) {
        // Rise only, no fade: action buttons must never look disabled
        // or lose their icons mid-entrance.
        markAnimating(heroActions);
        tl.from(heroActions, {
          y: 16, duration: 0.55, stagger: 0.06,
          clearProps: "transform",
          onComplete: unmarkAnimating, onInterrupt: unmarkAnimating
        }, 0.18);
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
      revealsReady = true;
      const refresh = () => window.ScrollTrigger.refresh();
      window.addEventListener("load", refresh);
      cleanups.push(() => window.removeEventListener("load", refresh));
    }

    // Card stagger: first render, true appends (Load more / auto-scroll)
    // and deliberate pagination turns. Search, filter and sort re-render
    // the grid with fresh card nodes and must stay instant, so appends are
    // detected by retained DOM node identity — app.js appends via
    // grid.append() but replaces via grid.replaceChildren(...new cards).
    // Code-sequence comparison cannot tell those apart (an emptied grid, or
    // a broadened filter whose results start with the previous codes, looks
    // like an append by sequence alone). Pagination also replaces, so it is
    // distinguished by the control interaction itself: a one-shot flag set
    // in the capture phase, consumed by the next grid mutation, and expired
    // on the next macrotask if that mutation never comes (no-op page turn),
    // so it can never leak into a later search/filter replacement.
    function watchCards() {
      if (!grid) return;
      let previousCards = null;
      let seenCards = false;
      let queued = false;
      let pageTurnPending = false;
      let activeBatch = [];

      const armPageTurn = () => {
        pageTurnPending = true;
        window.setTimeout(() => { pageTurnPending = false; }, 0);
      };
      const onPageControlClick = event => {
        if (event.target.closest("#previous-page, #next-page")) armPageTurn();
      };
      const onPageControlChange = event => {
        const target = event.target;
        // Page select, plus page-size / browse-mode in view preferences:
        // deliberate view changes, treated as pagination turns.
        if (target.id === "directory-page" || target.id === "view-page-size" ||
            target.name === "browse") armPageTurn();
      };
      document.addEventListener("click", onPageControlClick, true);
      document.addEventListener("change", onPageControlChange, true);

      const inspect = () => {
        queued = false;
        const cards = [...grid.querySelectorAll(":scope > .code-card")];
        // Any grid change can move the reveal sections; refresh trigger
        // positions whether or not this change animates.
        scheduleRefresh();
        if (previousCards === null) {
          // Cards already in the DOM when the watcher attached are only
          // recorded, never animated: the skeleton has already released
          // and they may already be on screen, so a late stagger would
          // flash visible content. Recording them also stops the next
          // replacement being mistaken for the first render.
          previousCards = cards;
          seenCards = cards.length > 0;
          return;
        }
        const isAppend = previousCards.length > 0 &&
          cards.length > previousCards.length &&
          previousCards.every((card, index) => cards[index] === card);
        const pageTurn = pageTurnPending;
        pageTurnPending = false;
        let batch = [];
        if (!seenCards && cards.length) {
          batch = cards.slice(0, MAX_CARD_BATCH);
          seenCards = true;
        } else if (isAppend) {
          batch = cards.slice(previousCards.length, previousCards.length + MAX_CARD_BATCH);
        } else if (pageTurn && cards.length) {
          batch = cards.slice(0, MAX_CARD_BATCH);
        }
        previousCards = cards;
        // A replacement (search/filter/sort) detaches the previous batch:
        // settle and release it instead of tweening detached nodes and
        // retaining them until the next animated batch.
        if (activeBatch.length && !activeBatch.every(card => card.isConnected)) {
          gsap.killTweensOf(activeBatch);
          activeBatch.forEach(el => el.classList.remove("gsap-animating"));
          activeBatch = [];
        }
        if (!batch.length) return;
        context.add(() => {
          // Rapid page turns: settle any previous batch instantly instead
          // of stacking tweens or stranding cards below full opacity.
          if (activeBatch.length) {
            gsap.killTweensOf(activeBatch);
            gsap.set(activeBatch, { clearProps: "transform,opacity" });
            activeBatch.forEach(el => el.classList.remove("gsap-animating"));
          }
          activeBatch = batch;
          markAnimating(batch);
          const releaseBatch = function () {
            unmarkAnimating.call(this);
            if (activeBatch === batch) activeBatch = [];
          };
          gsap.from(batch, {
            y: 18, opacity: 0, duration: 0.45, stagger: 0.04,
            ease: "power2.out", overwrite: "auto",
            clearProps: "transform,opacity",
            onComplete: releaseBatch, onInterrupt: releaseBatch
          });
        });
      };

      const observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        queueMicrotask(inspect);
      });
      observer.observe(grid, { childList: true });
      // Establish the baseline now so pre-existing cards are inspected
      // instead of leaving the first-render state armed indefinitely.
      inspect();
      cleanups.push(() => {
        observer.disconnect();
        document.removeEventListener("click", onPageControlClick, true);
        document.removeEventListener("change", onPageControlChange, true);
        activeBatch = [];
        previousCards = null;
      });
    }

    // Copy success pulse: app.js sets data-copy-confirmed="true" on the
    // button only after a resolved clipboard write/fallback, immediately
    // before syncCopiedCards(). Consuming that one-shot marker pulses
    // exactly on real copies — however long the clipboard took — while
    // cross-tab data-copied re-syncs (which never set the marker) and
    // failed copies stay quiet.
    function watchCopy() {
      if (!grid) return;
      const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          const button = mutation.target;
          if (button.dataset.copyConfirmed !== "true") continue;
          delete button.dataset.copyConfirmed;
          if (button.dataset.copied !== "true") continue;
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
        attributes: true, attributeFilter: ["data-copy-confirmed"], subtree: true
      });
      cleanups.push(() => observer.disconnect());
    }

    function start() {
      // Re-check the query: start() is reached from observers/timers that
      // can fire after the visitor switches to reduced motion, and the
      // tweens must be created inside the matchMedia context so a later
      // revert kills them instead of leaving reveals stranded.
      if (started ||
          !window.matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
      started = true;
      context.add(() => {
        introTimeline();
        scrollReveals();
      });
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
