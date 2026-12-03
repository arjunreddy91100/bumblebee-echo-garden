# 🐝 Bumblebee — Echo Garden

### ▶ [Play it in your browser](https://arjunreddy91100.github.io/bumblebee-echo-garden/)

No install, no account. Plays on a laptop with a keyboard, or on a phone or tablet with touch (turn it sideways).

![Racing through the garden with four ghosts of earlier runs](docs/screenshots/race.jpg)

A 3D aerial racer in which **the world remembers every race**.

You are a bumblebee racing through a giant garden. Finish a race and a translucent
ghost of that run flies beside you next time — up to five at once. And the garden
itself is rebuilt from your race history: sunflowers turn from the sun to follow
your racing line, nectar you harvest tires while nectar you leave ripens,
wildflowers bloom where you drifted, a lily gate opens into a shortcut if you keep
brushing it, and vines creep over the path you neglect.

Every mesh, texture and sound is generated in code. There are no model, image or
audio files in the game.

## Why I built this

I wanted to find out how far an AI coding model can go on its own.

Not "can it generate thousands of lines of code" — but can it think, design,
engineer, debug and polish a genuinely original game: challenge my idea instead of
agreeing with it, make its own design decisions, test its own work, and tell me
honestly what it could not verify. So I picked a concept I had not seen before — a
racing world that remembers you — and handed over the whole job.

## How I built it

1. **I wrote one brief.** A single long prompt describing the concept, the systems I
   wanted (racing, ghosts, a living garden, two modes, a showcase), the milestones,
   and the rules: critique the idea first, never claim something that was not
   verified, do not stop at a plan.
2. **I ran it in Claude Code** with the Claude Fable 5.2 model, on an ordinary laptop
   with integrated graphics and no dedicated GPU.
3. **The model pushed back on my design** before writing code. The main change: as I
   had written it, the garden would only ever reinforce the line you already fly.
   It added "crop rotation" — what you use wears out, what you neglect recovers — so
   the fastest line keeps moving. It also turned "flowers bend toward your route"
   into sunflowers that follow you instead of the sun.
4. **It built everything in code:** about 7,400 lines of TypeScript and CSS, with
   procedural 3D models, a painted terrain texture and synthesised audio.
5. **It tested its own work:** 53 automated tests, a play-through in a real browser,
   and measured GPU frame times rather than guessed ones.
6. **My part after the brief** was small: telling it to carry on when a session was
   interrupted, asking it to finish quickly, and asking it to publish the result
   here. I gave no code, no art and no design direction beyond the brief.

The full account — decisions, tests, measurements, and a plain list of what was
**not** verified — is in [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md).

## Screenshots

| | |
|---|---|
| ![Race start with ghosts](docs/screenshots/ghosts.jpg) | ![Results screen listing what the garden will remember](docs/screenshots/results.jpg) |
| **Ghosts.** Real recordings of your earlier races fly with you. | **Cause and effect.** Every change comes with its reason. |
| ![The Lily Gate, closed](docs/screenshots/gate-closed.jpg) | ![The Lily Gate, open](docs/screenshots/gate-open.jpg) |
| **Generation 0.** The Lily Gate is shut. | **Generation 4.** Brushed open: a shortcut across the pond. |
| ![Before and after split](docs/screenshots/before-after.jpg) | ![Main menu](docs/screenshots/menu.jpg) |
| **Before / after.** Left: sunflowers face the sun. Right: they watch the racing line. | **Menu.** The background is the live garden. |

## How to play

| Key | Action |
|---|---|
| `W` / `S` | Fly forward / brake |
| `A` `D` or `←` `→` | Steer |
| `↑` `↓` or `E` `Q` | Climb / dive |
| `Space` (hold, while steering) | Pollen drift — release for a turbo |
| `F` or `Shift` | Burn nectar to boost |
| `R` | Instant restart |
| `G` | Ghosts on / off |
| `Esc` / `P` | Pause |

On a phone or tablet the bee flies forward on its own:

| Touch | Action |
|---|---|
| Left stick (drag anywhere on the left) | Steer left/right, climb up, dive down |
| **Drift** (hold, while steering) | Pollen drift — release for a turbo |
| **Boost** | Burn nectar to boost |
| **Brake** | Slow down |
| ❚❚ | Pause, restart, menu |

**Modes:** *Echo Garden* (the world evolves between races), *Pure Time Trial* (the
pristine garden, frozen, for fair times), *Flight school* (a one-minute tutorial),
*Garden memory* (scrub a timeline of your garden, with a before/after split) and
*Showcase* (a ~33-second cinematic that ends by handing you the controls).

## How the garden remembers

The garden is never edited in place. Each finished race is reduced to a small
summary, and the garden is recomputed from the list of summaries:

```
G0 = pristine          Gn = evolve(Gn-1, summary_n)
```

`evolve` is a pure function, so the same history always gives the same garden, and
any past generation can be rebuilt for the timeline.

| What you do | What the garden does | Effect on racing |
|---|---|---|
| Fly a line | Sunflowers and border blooms turn toward it | Visual |
| Harvest a nectar bloom | It tires | As little as 35% boost |
| Leave a nectar bloom | It ripens | Up to 170% boost |
| Drift | Wildflowers bloom there next race | Skim them for free nectar |
| Brush the closed Lily Gate three times | Its petals open | A shortcut across the pond |
| Ignore the open gate for two races | It closes | Shortcut lost |
| Fly the Old Root Path | Vines are trampled back | That path gets faster |
| Neglect the Old Root Path | Vines creep across it | Up to 40% slower, never blocked |
| Fly into a spiderweb | It stays torn for two races | A clear line next time |

## Privacy

The game runs entirely in your browser. There is no account, no analytics, no
tracking and no server: after the page loads it makes no network requests. Ghosts
and race history are kept in the local storage of your own browser and never leave
your device. *Settings → Erase everything* deletes them.

## Run it locally

```bash
npm install
```

```bash
npm run dev
```

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm test` | 53 unit tests of the deterministic core |
| `npm run build` | Type-check and build to `dist/` |

Requires Node 20+ and a browser with WebGL 2. Add `?perf` to the URL (or press `F3`)
for a frame-time overlay.

## Built with

TypeScript, Vite, three.js and Vitest. Fonts: Fraunces and Outfit (SIL Open Font
License). Designed, written and tested by Claude Fable 5.2 in Claude Code, from a
brief by me.

## Honest limitations

No person had play-tested the feel when this was published, the audio was never
checked by ear, and only Chromium was tested. Touch controls were tested in a
phone-sized browser emulator and then played on one real phone; other phones and
browsers have not been tried. No gamepad.
Details in the [development log](DEVELOPMENT_LOG.md).

## License

[MIT](LICENSE)
