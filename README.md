# CoasterForge

[**Play CoasterForge**](https://logicalmind.github.io/coaster-forge/) · [Game and technical specification](docs/SPEC.md)

CoasterForge is a browser-based theme park builder with a toy-box diorama look. Shape the terrain, build paths and rides, and manage a park as guests explore it. The game runs in a WebGL-capable browser without an account or backend.

## What you can do

- Sculpt terrain, build ground and elevated paths, and decorate the park.
- Design a coaster piece by piece or start from a blueprint, then test it and ride it in first person.
- Build flat rides and shops; manage staff, finances, research, and marketing.
- Play a scenario or build freely in the sandbox. Save to your browser or export a JSON save file to keep a backup.

On desktop, use **WASD** or right-drag to pan, **Q/E** to rotate the camera, the mouse wheel to zoom, and **R** to rotate the active build item. The onboarding guide introduces the building tools.

## Run locally

Requires Node.js 24 and npm.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. To test the production build:

```sh
npx playwright install chromium
./run-checks.sh
```

This runs TypeScript checks, Vitest, the Vite production build, and Playwright's Chromium/WebGL tests. `./run-checks.sh --unit-only` skips the production build and browser tests.

## Deployment

The [GitHub Actions workflow](.github/workflows/pages.yml) builds and tests pushes to `main`, then publishes `dist/` to GitHub Pages. The production build uses relative asset URLs so it works under the repository's `/coaster-forge/` path.

## License

CoasterForge is available under the [MIT License](LICENSE).
