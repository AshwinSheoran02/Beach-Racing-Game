# Beach Racing Game

### Suncoast Sprint

A complete desktop-browser tropical arcade racer made with Three.js, TypeScript and Vite. Scenery, particles and sound are generated in code, and the cars and palms are original Blender models; no external art, fonts or audio services are required.

link for the Game: https://beach-racing-game.vercel.app/

## Screenshots

![Racing along the tropical shoreline](docs/images/beach-racing.png)

![Starting grid and race countdown](docs/images/race-start.png)

## Play

Double-click **Play Game.command**, then open the local address printed in Terminal. Keep that Terminal window running while playing. Alternatively:

```sh
npm install
npm run dev
```

Open http://127.0.0.1:5173 in a desktop browser with WebGL 2 support.

- **W / Up:** accelerate
- **S / Down:** brake, then reverse
- **A / D or Left / Right:** steer
- **Space + steer:** drift. Steer into the bend to tighten the slide, away to widen it, let go to straighten with a small boost. Space alone is the handbrake
- **R:** recover to the last validated section
- **Escape:** pause / resume
- **Sound button:** mute / unmute

Brake before the tight rocky turns, release the brake as you turn, then accelerate out. The wooden boardwalk has more grip than the sand. A race lasts about two minutes. The player has a higher top speed than the rivals, but corner exits matter more than holding full throttle.

## Features

One closed circuit, six cars, three laps, twelve ordered checkpoints, live standings, lap timing, minimap, countdown, restart, pause, finish results, chase camera, generated engine/ocean/skid/impact sounds, sand trails, animated sea, beach festival, palms, umbrellas, lifeguard stations, boats and an elevated boardwalk. Rivals use the same integration and collision model as the player, with individual lanes, corner braking and traffic avoidance. No teleporting or extreme rubber-banding.

## Realistic effects

All in `src/effects.ts`, generated in code with no image files.

- **Procedural noise:** sand colour, clouds, foam, and the source of every texture
- **Normal and roughness maps:** sand, wood, rock, leaf, cloth and painted surfaces, projected from three sides
- **Ambient occlusion:** half resolution, computed from the depth buffer
- **Soft directional shadows:** sharp at the point of contact, wider with distance
- **Subsurface scattering:** palm leaves, umbrellas, flags and sails, using thickness read from the shadow map
- **Planar reflection:** the scene is mirrored in the sea
- **Water caustics:** on the sloping seabed, and flickering on hulls and buoys
- **Fresnel rim light:** strongest on cars
- **Emissive bloom:** headlights, brake lights, the start sign and the sun
- **ACES filmic tone mapping:** applied last, on an HDR image

Macs and phones are capped at a steady 30 fps so the spare power goes into picture quality; other machines are not capped. Resolution drops automatically only if a machine keeps missing its target. In development, open `/?test=1` and set, for example, `__race.fx.uCaustic.value = 0` in the console to compare with an effect off.

## Models

The lifted beach racer and the coconut palms are made in Blender. Editable files are `blender/car.blend` and `blender/palms.blend`. The game loads `public/models/car.glb` and `public/models/palms.glb`.

To rebuild from the scripts: `pip install bpy scipy`, then `python3 blender/car.py` and `python3 blender/palm.py`. The shipped GLB files were then compressed with `npx @gltf-transform/cli meshopt in.glb out.glb`.

## Build

`npm run build` checks TypeScript and creates `dist/`. `npm run preview` serves that production build locally. Opening index.html directly is unsupported because browser modules need an HTTP server.

## Verification

See TESTING.md for the completed test runs and development-only controls. The project is designed for keyboard play on desktop, not touch devices. Audio starts after the Play button is clicked. Lost window focus pauses the race.
