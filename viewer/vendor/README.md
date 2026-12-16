# Vendored libraries

| File | Library | Version | License |
|------|---------|---------|---------|
| `three.module.min.js` | three.js, single-file ES module build (`build/three.module.min.js` from the npm package) | r170 (`three@0.170.0`) | MIT, see `three.LICENSE` |

r170 is the last release whose `three.module.min.js` is self-contained (r171+ split it into
`three.core.min.js` + `three.module.min.js`). No addons are used: `viewer/js/scene3d.js` imports only
this file, by relative path, so the viewer and the video work offline with no CDN.
