# RGVXR Workshop

This repository hosts the static ARTE 101 workshop studio and its MindAR camera test.

## Workshop flow

1. Import or draw artwork.
2. Trace artwork to SVG paths.
3. Assign textures and extrude the artwork in 3D.
4. Open the same poster and 3D model in the MindAR camera viewer.

The browser processes artwork on the device. The studio passes the poster and model through browser storage.
The preview link works only in the browser profile that created the project. Browser storage keeps up to 8 projects and 50 MB total for 7 days. It does not publish or upload artwork.

## Public site

GitHub Pages deploys the `site/` folder after each push to `main`.

Studio: https://jlicerio.github.io/rgvxr-workshop/arte101/

Live camera test: https://jlicerio.github.io/rgvxr-workshop/arte101/live-ar.html

The camera viewer compiles the current poster and loads the current model. A link on another device cannot load the project yet.
