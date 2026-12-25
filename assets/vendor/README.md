# Vendored GSAP

Homepage-only animation library, self-hosted so PR previews and production
serve identical bytes with relative paths (no CDN dependency).

| File | Version | Source |
| --- | --- | --- |
| `gsap.min.js` | GSAP 3.15.1 | https://cdn.jsdelivr.net/npm/gsap@3.15.1/dist/gsap.min.js |
| `ScrollTrigger.min.js` | ScrollTrigger 3.15.1 | https://cdn.jsdelivr.net/npm/gsap@3.15.1/dist/ScrollTrigger.min.js |

Files are byte-for-byte the official npm package builds, license headers
intact. Since GSAP 3.13 the whole toolset, including formerly Club-only
plugins such as ScrollTrigger, is free for everyone including commercial
use under the standard GSAP license (https://gsap.com/standard-license).

Combined size: ~118 KB minified, ~46 KB gzip. Loaded with `defer` only on
the homepage (`index.html`); generated code detail pages do not load GSAP.

## Updating

1. Pick the new stable version from the `gsap` npm package.
2. Download `dist/gsap.min.js` and `dist/ScrollTrigger.min.js` for that exact
   version from jsDelivr (URLs above with the version replaced) and replace
   both files together — core and plugin versions must match.
3. Update the version in this file, then verify the homepage desktop/mobile,
   reduced-motion, and GSAP-blocked fallback before merging.
