<h1 align="center">Dream Creator</h1>

<p align="center">
  An interactive installation: visitors speak their dreams into a microphone,<br>
  and a shared 3D dream world slowly materializes what they describe.
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-FastAPI-3776ab?logo=python&logoColor=white">
  <img alt="three.js" src="https://img.shields.io/badge/three.js-WebGL-000000?logo=threedotjs&logoColor=white">
  <img alt="Claude API" src="https://img.shields.io/badge/Claude%20API-structured%20output-d97757">
  <img alt="fal.ai" src="https://img.shields.io/badge/fal.ai-FLUX%20%7C%20TRELLIS.2%20%7C%20SFX-7c5cff">
  <img alt="Whisper" src="https://img.shields.io/badge/Whisper-local%20(MLX)-555555">
  <img alt="Web Audio" src="https://img.shields.io/badge/Web%20Audio-generative%20sound-2f9e88">
</p>

<p align="center">
  <img src="docs/demo.gif" width="900" alt="Spoken dreams forming in the world: a whale over a night sea, a horse in a desert and an owl in a thunderstorm, each condensing from particles into a solid model">
</p>

## The idea

Dreams are hard to share. You wake up with a few fragments, like a whale in the sky, a piano in the desert, or a feeling of fear, and they fade within minutes. **Dream Creator** turns those fragments into a space that people can walk around in together.

Several visitors step up to a single microphone, one after another, and describe something from a dream. The system listens, understands what they said and lets it appear in a projected dream world. **Every dream lands in the same world.** One person's whale swims past another person's piano, and when someone says *"a crow sat on the piano"*, it lands on exactly that piano.

The project was inspired by *ReVerie* (Ars Electronica 2024), which turned whispered dream objects into point clouds. Dream Creator uses current models to go further:

- **Realistic, textured 3D objects** instead of abstract point clouds.
- **The world itself reacts:** place, weather, light and ground follow what people describe.
- **Feelings change everything:** colors, how particles move, how long objects stay solid, and the music.
- **There is no text on screen.** The world speaks only through image, motion and sound.

The interface and code comments are in German, because the installation was built for a German-speaking audience.

## How a dream becomes an object

Generating a 3D model takes about 20 seconds. Instead of hiding that wait, the installation turns it into the performance: every object finds its shape in stages. New objects appear close to the camera, in the middle of the view, and the camera slows down and turns toward them while they form.

<p align="center">
  <img src="docs/forming.jpg" width="440" alt="Particle swarms rising and forming shapes">
  &nbsp;
  <img src="docs/night-sea.jpg" width="440" alt="The same objects condensed into solid textured models">
</p>

1. **Swarm (instantly):** particles rise from the ground and gather in the colors of the dream's emotion.
2. **Silhouette (≈3 s):** an AI-generated image arrives, its subject is cut out locally, and the swarm arranges itself into its exact outline and colors.
3. **Surface (≈20 s):** the 3D model arrives, and the particles settle onto its surface, colored by its texture.
4. **Condensing:** from time to time the particles condense into the solid, textured model and then dissolve again. Calm and wondering dreams stay solid for a long time. Fearful and confused ones only flicker into shape.
5. **Roaming:** once formed, animals and walking things leave their spot and wander calmly through the world, avoid each other and sometimes stop to look at the audience. Resting objects stay where they are.

Something that was dreamed before does not need to be generated again: a whale that already exists skips the image and 3D generation and takes shape right away, with only a short pause between the stages.

<p align="center">
  <img src="docs/owl-particles.jpg" width="440" alt="An owl made of particles in a storm">
  &nbsp;
  <img src="docs/owl-storm.jpg" width="440" alt="The owl condensed into a solid model, rain falling">
</p>

## Features

- **Speech to world:** speech is transcribed locally. Claude splits each utterance into objects, scene changes and mood, using a strict schema.
- **A ring that listens:** the only sign on screen is a small ring of light. It swings with the voice while someone speaks, breathes while the sentence is recognized and glows mint green once it is accepted. The particles in the world tremble very slightly along with the voice.
- **The voice leaves its mark:** how something is said shapes what appears. Whispered things are smaller and stay translucent, loud ones are larger and restless, and fast speech makes the particles move faster. Everything is measured relative to the last sentences in the room.
- **Spatial understanding:** *"a tree next to me"*, *"a fox running around the tree"*, *"an owl above me"* and *"a crow on the piano"* are placed accordingly. "Me" is the camera's position at the moment of speaking.
- **Living objects without a skeleton:** a vertex shader deforms each model according to its body type and its actual movement. Four-legged animals move their legs in a diagonal gait, birds beat their wings and glide, fish swim with a wave that grows toward the tail, whales beat their fluke up and down, plants sway and jellyfish pulse. Bodies bend into turns, stop moving when they stand still and tremble when the dream is fearful. Anything that walks gets legs, so a walking piano really walks.
- **Creatures react to each other:** when the dream says so, they chase, follow or flee ("a fox chased a hare", "the horse followed me"), also between things that were already there. Without being told, small animals keep clear of much larger moving things at their height, animals of the same kind walk together in the leader's trail, and something new appearing nearby gets a curious look. Chasers come in bursts and never catch up.
- **Transformations:** *"the horse turned into a whale"* makes the horse pause, and then its own particles drift into the shape of the whale. Things can also change their material or size, or dissolve into water or fog. Whatever sat on them, chased them or followed them keeps doing so. A mere comparison ("the tree looked like a person") changes nothing.
- **Dream rules:** *"everything floated"* takes the weight off the whole world: horses, pianos and trees lift off, drift and lean slowly. *"Time slowed down"* puts every movement into slow motion, including the ground and the weather. The camera is not affected. A rule fades in softly and lasts about 90 seconds, or until someone says that everything fell back down. Single things can take off too (*"the piano floated"*), along with whatever sits on them.
- **Environment:** a generated 360° sky panorama, a particle ground (water, grass, sand, snow, stone), fog and light. New places blend with the old ones instead of replacing them.
- **Weather as particles:** rain, thunderstorms with lightning, snow, fireflies, ash and embers.
- **Emotions:** nine emotional palettes (fear, joy, sadness, calm, wonder, anger, longing, confusion, neutral) drive particle colors, turbulence, light and music.
- **Generative soundscape:** an evolving drone with a slow chord progression per emotion, a choir layer and cinematic swells. It stays in the background, and the objects sound in front of it.
- **Spatial sound:** objects are heard when they appear, condense and fade, and each can have its own AI sound effect (whale song, a horse snorting). A sound moves with its object, gets quieter and duller with distance and can also come from beside or behind the camera. A new object is heard as soon as its shape can be made out. After that all objects take turns, one at a time, and the newest is heard most often.
- **Cinematic look:** bloom, particle depth of field, film grain, vignette, a subtle chromatic edge and rim light in the emotion's color.
- **Forgetting:** objects live for 5 to 8 minutes. In the last minute they lose their color, their edges blur, and finally they blow away upward as dust. If someone mentions a fading object by name, it comes back and stays for at least 5 more minutes. After a long silence the world drifts back to an empty dream space.
- **Model library:** the parser gives every object a short look key (`owl`, `glass whale`). Models and sounds are stored by that key and reused, so the world gets faster with every visitor. Models made at a lower quality setting are regenerated once.
- **Content filter:** offensive or harmful descriptions are turned into something harmless and dreamlike, because the installation runs in public. If Claude is unreachable, the fallback parser has no filter, so its objects stay particle swarms and nothing is generated.

<p align="center">
  <img src="docs/desert-forming.jpg" width="440" alt="A horse and a piano forming out of particles in a desert at dusk">
  &nbsp;
  <img src="docs/desert-solid.jpg" width="440" alt="The piano condensed into a solid model in the desert">
</p>

## Architecture

```mermaid
flowchart LR
    Mic[Microphone] --> VAD[Voice activity<br>detection]
    VAD --> STT[Whisper<br>local, MLX]
    STT --> Parser[Claude API<br>objects · scene · mood]
    Parser --> World[World state<br>placement · memory]
    World --> Lib[Model library<br>by look]
    Lib -- new --> Img[FLUX<br>image]
    Img --> Cut[Cutout<br>Apple Vision]
    Cut --> Mesh[TRELLIS.2<br>3D model]
    Lib -- known --> Client
    World --> SFX[Sound effect]
    World --> Sky[FLUX<br>360° sky]
    World -- WebSocket --> Client[three.js client<br>particles · weather · audio]
    Cut -.-> Client
    Mesh -.-> Client
    SFX -.-> Client
    Sky -.-> Client
```

- **Server (Python, FastAPI):** records and transcribes speech, calls the parser, keeps the shared world state, places objects in space, runs the generation queue and caches every result on disk.
- **Client (three.js, Vite):** renders the world in a browser in fullscreen on a projector. All particle motion runs on the GPU in custom GLSL shaders. Solid models reuse the same deformation code, so particles and meshes move identically.
- **Audio (Web Audio API):** the music and most sounds are synthesized in the browser, only the objects' own sound effects are generated files. The camera is the listener. By default the sound is panned for two speakers beside the picture, and headphones get full 3D sound.

## Tech stack

| Area | Technology |
|---|---|
| Speech recognition | `mlx-whisper` (Whisper large-v3 turbo, runs locally on Apple Silicon), energy-based voice activity detection |
| Language understanding | Claude API with structured output (Pydantic schema) |
| Image generation | FLUX schnell via fal.ai |
| Background removal | Apple Vision (`VNGenerateForegroundInstanceMaskRequest`), local and free |
| 3D generation | TRELLIS.2 via fal.ai (image to textured GLB, resolution 1024) |
| Sound effects | ElevenLabs Sound Effects via fal.ai |
| Backend | Python 3.12, FastAPI, WebSockets, asyncio, `uv` |
| Frontend | three.js, custom GLSL shaders, `EffectComposer` post-processing, Vite |
| Audio | Web Audio API (synthesis, convolution reverb, stereo panning for speakers, HRTF for headphones) |

## Project structure

```
server/
  app.py            FastAPI app, WebSocket, pipeline orchestration, forgetting
  audio.py          microphone, speech detection, local transcription
  voice.py          how something was said: loudness, whispering, pace, melody
  dream_parser.py   Claude prompt and schema (objects, scene, mood, transformations, dream rules, content filter)
  world.py          shared world state, spatial placement, mood blending
  generator.py      fal.ai calls (image, 3D model, sky, sound) with disk cache, cutout
  library.py        reusable models and sounds by look key
  tools/cutout.swift  background removal with Apple Vision (compiled on first use)
  tests/            parser, speech and 3D model comparison scripts
client/
  src/main.js       connection to the server, render loop
  src/listen.js     the ring that shows the installation is listening
  src/scene.js      sky, ground, fog, light, camera, post-processing
  src/objects.js    particle objects, stages, motion, solid models
  src/weather.js    rain, snow, fireflies, ash, lightning
  src/audio.js      generative soundscape and spatial sound effects
  src/voices.js     which object is heard when
  src/rules.js      dream rules: weightlessness and slow motion
  src/palette.js    emotion palettes
```

## Running it locally

Requirements: a Mac with Apple Silicon (for local Whisper), the Xcode command line tools (for the cutout tool), [uv](https://docs.astral.sh/uv/), Node.js, and API keys for [Anthropic](https://console.anthropic.com/) and [fal.ai](https://fal.ai/).

```bash
# Server
cd server
cp .env.example .env          # add your API keys
uv sync
uv run uvicorn app:app --port 8000

# with microphone input
MIC=1 uv run uvicorn app:app --port 8000
```

```bash
# Client (in a second terminal)
cd client
npm install
npm run dev                   # http://localhost:5181
```

Open the client in a browser and click once to enable sound. The keys **+** and **−** change the volume. For headphones, add `?kopfhoerer` to the URL. Add `?debug` to the URL, or press **T**, to type dreams instead of speaking them. In debug mode, **R** resets the world on every connected screen.

Without API keys the app still runs. A simple keyword parser takes over, and objects stay particle swarms.

**Demo mode:** with `DEMO_LIBRARY=1` in `server/.env`, only models that are already in the cache are used and nothing new is generated. Claude still parses each sentence (about 1 cent). Good for rehearsals and presentations.

**Costs:** a new object costs about $0.30 on fal.ai (mostly the 3D model), plus about 1 cent for parsing and 1 cent for the sound effect. Objects from the library are free. Higher quality is a setting away: `MESH_TEXTURE=2048` gives sharper textures for about 10 seconds more per object.

## Credits

- Inspired by *ReVerie* by Pinyao Liu and Keon Ju Lee (Ars Electronica 2024).
- 3D models: TRELLIS.2 by Microsoft. Images: FLUX by Black Forest Labs. Sound effects: ElevenLabs. All are accessed through fal.ai.
