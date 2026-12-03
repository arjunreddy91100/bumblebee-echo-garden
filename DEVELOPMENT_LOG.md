# Development log — Bumblebee: Echo Garden

Written by the model that built the project. Where something was not verified,
it says so.

## 1. Experiment facts

| | |
|---|---|
| AI model | Claude Fable 5.2 — model ID `claude-fable-5-2` |
| Harness | Claude Code, desktop app (Code tab), Claude Agent SDK |
| Date | 11 November 2026 |
| Machine | An ordinary laptop with **Intel Iris Xe integrated graphics** (no dedicated GPU) |
| Wall-clock | A single day. The session was interrupted and resumed three times; active working time was not measured. |
| Cost | Not available to the model. No paid services, APIs or assets were used. |
| Size | ~7,400 lines of TypeScript/CSS in `src/`, ~780 lines of tests (`wc -l`) |

## 2. Tools

**Used**

- Node 24.21, npm 11.19, TypeScript 7.0.2, Vite 8.3, Vitest 5.1
- three.js 0.187 (renderer, maths, `EffectComposer` / `UnrealBloomPass` / `OutputPass`, `BufferGeometryUtils`)
- `@fontsource-variable/fraunces` and `@fontsource-variable/outfit` (bundled fonts, SIL Open Font License)
- Claude Code built-in tools: file write/edit, Bash, and the built-in Browser pane
  (screenshots, JavaScript evaluation, console reading)

**Checked and not used**

- Blender — not installed. Not needed: all geometry is procedural.
- Playwright — not installed. Not installed on purpose: it downloads several hundred MB of
  browsers, and the built-in Browser pane already gave screenshots, scripting and console access.
- No AI image, video, voice or 3D-model generators were used. No generated or downloaded
  media is in the project.
- React / React Three Fiber, Rapier, IndexedDB — see decisions below.

**External assets:** two open-licensed font families. Nothing else. No models, textures,
images, audio samples or third-party game code.

## 3. Changes I made to the brief

1. **Crop rotation instead of reinforcement.** As specified, the garden would only ever
   reinforce the line you already fly, so decisions would disappear. Every rule now pushes
   back: harvested nectar tires and rested nectar ripens; an unused shortcut closes; an
   unused path overgrows; a torn web is rebuilt. The fastest line moves from race to race.
2. **Sunflowers follow you instead of the sun.** "Flowers bend toward routes" became a
   single image that reads from any distance: heads swing from the sun to the racing line.
3. **Event sourcing.** The garden is `fold(evolve, pristine, history)`. This made
   determinism testable and made the timeline and before/after comparison nearly free.
4. **Drifting plants your own future.** Drift pollen blooms as wildflowers next race, and
   skimming them trickles nectar — a second reason to drift, and visible proof of where you did.
5. **A web you hit is a sacrifice.** It stays torn for two races.

## 4. Technical decisions

| Decision | Why |
|---|---|
| Vanilla TypeScript + DOM for UI, not React | The UI is a handful of screens and a HUD updated every frame. A framework would add bundle size and a second render loop next to WebGL for no benefit. |
| Plain three.js, not React Three Fiber | Thousands of instanced plants are re-posed imperatively; a reconciler would be in the way. |
| Custom arcade physics, not Rapier | The bee flies in a corridor defined by splines. Collision is a nearest-point query, and the same code must run headless in tests. Rigid-body physics would make flight worse, not better. |
| Track as arc-length-resampled splines | Nearest-point and progress queries become cheap index scans. Branches are separate splines whose progress is mapped onto the main lap. |
| Fixed 120 Hz simulation, interpolated rendering | Identical behaviour at any frame rate; ghosts sampled on the same clock. |
| Ghosts as recordings (30 Hz pose samples), not input replays | Replay stays exact even though the garden has changed since the run, and does not depend on floating-point determinism across browsers. |
| `evolve` uses only arithmetic, values rounded | Same history → same garden on any machine. |
| localStorage, not IndexedDB | One race ≈ 72 KB serialised (ghost ~51 KB + summary). Ten ghosts fit comfortably; a synchronous API keeps saving simple. |
| The autopilot flies the real sim through the same `InputFrame` as the keyboard | It doubles as test harness, attract mode, victory glide and showcase data generator without any special-case physics. |
| One instanced mesh per (species, lap sector) + sphere frustum culling | Whole stretches of garden cull with one test; instance matrices are the only thing re-posed when the garden changes. |
| No backdrop blur on the in-race HUD | Blur over a WebGL canvas is expensive on integrated GPUs. Kept only on menus. |
| Adaptive render scale | Fill rate is the bottleneck on integrated graphics, so resolution is the cheapest quality knob. It ignores hidden/throttled tabs. |

## 5. Milestones

| # | Milestone | State |
|---|---|---|
| 1 | Playable racing: bee, track, camera, checkpoints, timer, restart | Done |
| 2 | Ghost racing: record, store, replay, up to 5 | Done |
| 3 | Living environment: persistent reactions | Done |
| 4 | Gameplay-changing evolution: Lily Gate shortcut, vines, nectar yields, webs | Done |
| 5 | Visuals, audio, menus, HUD | Done (audio unverified by ear — see §7) |
| 6 | Testing, optimisation, production build | Done |
| — | Showcase mode | Done |

## 6. What was verified, and how

### Automated — `npm test`, 53 tests, all passing

- **Track:** closed loop, uniform sampling, nearest-point accuracy, hinted vs global search
  agreement, no self-overlap, minimum corner radius, branches join and separate cleanly.
- **Simulation:** autopilot completes the lap with all 16 checkpoints in order; same inputs
  give a bit-identical race; the bee never leaves a corridor under erratic input; flying
  backwards cannot register checkpoints; the closed gate cannot be entered and the open one
  is faster; vines slow but never block; boosts matter.
- **Always completable:** five different pilots finish through twelve consecutive
  generations, and in a hand-built worst-case garden.
- **Ghosts:** 30 Hz sampling for the full race; base64 round-trip is bit-exact; replay hits
  recorded samples exactly and interpolates without jumps; ends on the finish line;
  progress→time lookup matches the lap timer.
- **Persistence:** ghosts, history and settings survive a simulated reload; the recomputed
  garden equals the pre-reload garden; corrupt saves are tolerated; retention keeps the
  fastest ghost.
- **Evolution:** purity, determinism through a JSON round trip, every rule individually,
  value bounds over a 60-race hostile history, every change carries a cause.
- **Showcase data:** six real finished races, gate opens by generation 2, reproducible.

### In the browser (built-in Browser pane, Chromium, this machine)

The pane was not on screen for most of the session, so the browser throttled
`requestAnimationFrame`. To keep checks honest I added a debug hook, `__bee.step(seconds)`,
that advances **the real game loop** (`update` then `render`) without waiting for the
display. Checks below were made that way, then inspected by screenshot and by reading state.

- World builds and renders; no console errors after the one fixed in §8.
- Full race through the real loop: countdown → race → finish at 0:53.333 → results →
  ghost and summary written to localStorage.
- Second race shows the first race's ghost beside the bee (screenshot).
- After reload: generation, ghosts and garden restored.
- Garden reached generation 4: gate brushed open by generation 2, shortcut flown, vines
  cleared, wildflowers visible on the track.
- Garden memory: timeline scrub and gate view at generation 0 vs 4; before/after split.
- Showcase: ran start to finish without errors; the echo, time-lapse, gate and before/after
  shots were inspected by screenshot; the hand-over into a real race was confirmed.
- Keyboard path: synthetic `KeyboardEvent`s for W, A, D, ↑, ↓, F, Space+D, Esc drove
  acceleration, steering, climb/dive, boost, drift and menu navigation, and advanced the
  tutorial's first three steps.
- Production build (`npm run preview`): loads, runs a race, no console errors.

### Performance — measured, not estimated

Measured with `EXT_disjoint_timer_query_webgl2` (true GPU time per frame), plus CPU time
around update + render submission. Intel Iris Xe, "medium" detail.

| Scene | Resolution | GPU avg | GPU worst | CPU avg | Draw calls | Triangles |
|---|---|---|---|---|---|---|
| Mid-race, dev build | 1280×720 | **9.4 ms** | 12.0 ms | 2.8 ms | 348 | 647 k |
| Results view, production build | 492×838 | 5.1 ms | 7.4 ms | 1.5 ms | 215 | 371 k |

Triangle and call counts include the shadow pass. About 12 ms per frame at 720p fits a
60 fps budget (16.7 ms) on this integrated GPU.

Before/after split renders the scene twice: 28.6 ms per frame at 1280×720 by a
synchronous-readback measurement (which is vsync-limited, so read it as an upper bound).

**Not measured:** a sustained on-screen frame rate. The pane was throttled, so any fps
counter reading taken there would have been meaningless, and I am not reporting one.

## 7. Not verified — please treat as unknown

- **Audio.** It is implemented (synthesised buzz, wind, drift, 19 one-shots, generative
  music) and the code runs without errors, but I cannot hear. Balance and pleasantness are untested.
- **Feel and difficulty.** No human has played it. Speeds, turn rates, drift thresholds and
  shortcut payoffs were tuned from autopilot results, not from hands on keys.
- **Motion.** Screenshots are stills. CSS transitions, camera easing and particle motion were
  never watched in real time.
- **Other browsers.** Only Chromium. Firefox and Safari are untested.
- **"Low" and "High" detail tiers,** window sizes other than 1280×720 and a narrow portrait
  pane, and the later tutorial steps (nectar, boost, drift) were not exercised end to end.
- **Long sessions,** storage-quota exhaustion, and behaviour over hundreds of races.

## 8. Defects found and fixed during development

| Defect | Fix |
|---|---|
| World failed to build: merging indexed and non-indexed geometry | Give polyhedron primitives a trivial index before merging |
| Rounding produced `-0`, breaking save/load equality | Normalise to `0` |
| Autopilot flew into webs when changing line across one | Check current position and the path between, not just the target |
| Autopilot never earned drift turbos; unreliable gate brushing | New hold/release logic; longer run-up |
| The key that dismissed the title also pressed the focused menu button | `preventDefault` on that key |
| Render statistics showed only the final post-processing pass | Accumulate over the whole frame |
| Bunting hung at ground level on the finish arch | Restrict to the top of the arch |
| Boost glow hid the bee | Dimmer, thinner trail and particles |
| Ghost trails filled the screen near the camera; cameras sat inside flowers | Shorter trails faded with the ghost; cameras moved onto clear-air rails |
| "GO!" depended on a CSS animation to disappear | Cleared from game time |
| Adaptive resolution reacted to tab throttling | Ignore hidden tabs and long frames |
| The game did not start when its tab was opened in the background | Boot from a timer instead of an animation frame |

## 9. Known limitations

- No gamepad. Touch controls and a phone layout were added later (see section 13); they have
  been played on one real phone only.
- One track.
- Sunflowers are rigid (heads and stems re-aim between races but do not sway in the wind).
- Chunk culling uses padded spheres; a shadow from a plant just outside the view can pop.
- The game is designed for landscape. Upright phones get a wider camera and a stacked HUD,
  plus a hint to turn the phone sideways.
- Ghost recordings are faithful but ghosts are not re-simulated, so a ghost recorded when
  the Lily Gate was open will fly through it even if it has since closed.
- The world builds synchronously at start-up (several seconds on this machine) behind a loading screen.
- Changing the detail level reloads the page.

## 10. Human interventions

- The original brief.
- "Try again" twice, after the session was interrupted.
- "finish it quickly", once.
- A request to publish the game to GitHub Pages with a README and screenshots.

No design direction, code, assets or debugging help came from the human.

## 11. Showcase plan for X (20–30 seconds)

Use the in-game **Showcase** (main menu), which runs these beats on its own, or capture them
by hand in your own garden:

1. **0–4 s** — the pristine garden; every sunflower faces the sun.
2. **4–9 s** — one bee, first race.
3. **9–14 s** — second race: last run's ghost flies alongside.
4. **14–19 s** — five ghosts and the bee from above.
5. **19–24 s** — time-lapse: heads turn to the racing line, wildflowers bloom on it.
6. **24–28 s** — the Lily Gate's iris opens and a bee flies through.
7. **28–33 s** — before/after wipe down the Sunflower Mile.
8. **End** — "Your turn": press a key and fly, on camera, to show it is live.

The strongest single clip is the **Garden memory** screen: drag the timeline slider and the
whole garden morphs while your own ghosts fly through it. Record that in a garden you have
raced yourself — the showcase's data is labelled as sample data for a reason.

## 12. Self-assessment

| Area | Score | Honest reasoning |
|---|---|---|
| Originality | 8 / 10 | Ghosts are familiar; a world that is a deterministic fold of your race history, with rules that keep the best line moving, is not something I know from an existing racer. |
| Technical quality | 8 / 10 | Clean separation between a pure, tested core and rendering; real determinism; measured performance. Deductions: a 900-line `game.ts`, no end-to-end browser tests in CI, synchronous start-up. |
| Visuals | 7 / 10 | Cohesive and surprisingly lush for zero assets. Still low-poly primitives: no hand-authored hero art, rigid sunflowers, simple water. |
| Gameplay | 6 / 10, unproven | Every system works and the strategy loop is sound on paper. It has never been played by a person, so feel is a guess. |
| Performance | 7 / 10 | ~12 ms per frame at 720p on integrated graphics, measured. Not confirmed as a sustained on-screen 60 fps; 1080p will rely on the adaptive scaler. |
| Autonomy | 8 / 10 | Designed, built, tested and debugged without human design input. Needed three restarts after interruptions, and could not listen to its own audio or watch its own motion. |

## 13. Phone and tablet support (added after release, 3 December 2026)

Phones could not play: the title screen waited for a key press, and racing needed a keyboard.

| Change | Detail |
|---|---|
| Touch controls | Left half: a floating stick (left/right steers, up/down climbs and dives; a wider vertical dead zone so hard steering does not also climb). Right side: Boost, Drift (hold) and Brake. A pause button. The bee flies forward on its own while these show. |
| Tap to start | A tap or click on the title, or at the end of the showcase, does what a key press does. The showcase has an Exit button. |
| Touch wording | Title, tutorial, pause and settings show touch instructions instead of keys. The page switches to touch mode on a touch and back on a game key, so touch laptops work both ways. |
| Phone layout | Compact menu, panels and HUD for short landscape screens and narrow portrait ones; long panels keep their buttons pinned at the bottom. Safe-area insets for notched phones. |
| Phone graphics | Phones default to the light garden (2K textures, no MSAA) at up to 1.5× resolution, and adaptive resolution backs off from there. |
| Full screen | On Android Chrome, the first tap on the title goes full screen and locks landscape. iPhone Safari does not allow this. |
| Pause on leave | Leaving the page mid-race (a call, another app) pauses it. |
| Fix | The tutorial card was off-centre on every screen: its fade-in animation overrode the centring transform. |

Tested in the browser pane emulating 740×360 (landscape) and 375×812 (portrait) touch
screens: simulated touches steered, climbed, boosted, braked, and drifted into a turbo. The
keyboard version was re-checked and is unchanged. The author then played it on their own
phone over Wi-Fi and reported that it works. **Not tested:** other phones, iPhone Safari
(unless that was the phone), measured frame rate on phone GPUs, and audio on mobile.
