# HelloValley

HelloValley is a cozy multiplayer life sim for learning a language in your browser. Move into a miniature 3D town, order bread from the Baker, fish by the river, and chat with other players. Villagers speak the language you're learning: hover over unfamiliar words for a translation, then click to save them to a notebook for spaced-repetition review.

Built for the [Firebase Hybrid AI Hackathon](https://firebasehybridaihackathon.devpost.com/).

**[Play HelloValley](https://hellovalley.app/)** · [Three-minute demo walkthrough](docs/demo-script.md)

## Run locally

You'll need Node.js 26.13+, npm 11.16.0 or later in the 11.x series, [Firebase CLI 15.x](https://firebase.google.com/docs/cli#install_the_firebase_cli), and Java 21+ for the Firebase emulators. Use desktop Chrome for the best experience, especially for on-device AI.

From the repository root, install dependencies and start the Auth, Firestore, and Storage emulators:

```bash
npm ci
npm run emulators
```

Leave the emulators running. In a second terminal at the repository root, start the Vite client and Colyseus game server together:

```bash
npm run dev
```

Open **[http://127.0.0.1:5173](http://127.0.0.1:5173)** and use the **Sign in with Google** button to create or choose a test account in the Auth emulator. The [Emulator UI](http://127.0.0.1:4000) and [game server health check](http://127.0.0.1:2567/healthz) are also available.

The default `demo-hellovalley` setup needs no Firebase credentials or `.env` file. Cloud-generated dialogue and voices require a real Firebase project with AI Logic enabled. For cloud testing, see [`packages/client/.env.example`](packages/client/.env.example) and the [AI Logic setup](docs/deploy.md#5-firebase-ai-logic-and-the-server-prompt-templates).

## Deploy

The web client runs on **Firebase Hosting**. The multiplayer server runs on **one Fly.io Machine** because it keeps live rooms in memory.

For a first deploy, follow the [deployment runbook](docs/deploy.md) to configure the Firebase project, Google sign-in, App Check, AI Logic prompt templates, the Fly app and its secrets, and `packages/client/.env.production.local`. The checked-in `prod` alias points to `hellovalley-app`; update it if you're deploying to your own project.

Once configured, run the relevant commands from the repository root:

```bash
# Web client
npm run build && firebase deploy --only hosting --project prod

# Game server
fly deploy --ha=false

# Firestore rules and indexes, Storage rules, and Remote Config
firebase deploy --only firestore,storage,remoteconfig --project prod
```

See the runbook for [post-deploy checks](docs/deploy.md#12-post-deploy-checks-acceptance) and [rollback commands](docs/deploy.md#13-redeploy-and-rollback).

## How it works

The browser uses Firebase AI Logic to route short translations and word hints to Gemini Nano on supported devices, with a cloud fallback. NPC conversations and spoken dialogue use cloud Gemini. The game server validates AI suggestions against game rules and owns changes to coins, inventory, and quests.

| Workspace | What it does |
| --- | --- |
| [`packages/client`](packages/client) | React, Vite, and React Three Fiber: renders the town, handles player input, and makes AI calls. |
| [`packages/server`](packages/server) | Colyseus and Express: runs multiplayer rooms and the HTTP API, and saves progress in Firestore. |
| [`packages/shared`](packages/shared) | TypeScript game rules, message schemas, language data, and spaced-repetition scheduling. |

## AI flows

Every model call runs **in the browser** through Firebase AI Logic. The game server never calls a model: it only validates what the client proposes. The one exception to "everything goes through AI Logic" is the offline voice (Kokoro-82M through MediaPipe), which runs entirely on the device.

| Model | Used for | Where |
| --- | --- | --- |
| Gemini Nano (Chrome Prompt API) | Small tasks and NPC turns when it's downloaded | On device |
| `gemini-3.5-flash-lite` | Cloud fallback for the small tasks | AI Logic, cloud |
| `gemini-3.8-flash` | NPC turns and openers (server prompt templates) | AI Logic, cloud |
| `gemini-3.8-flash-tts` | NPC and word voices | AI Logic, cloud |
| Kokoro-82M | Voice when cloud TTS can't run | On device (Web Worker) |

Model IDs live in [`shared/src/ai/models.ts`](packages/shared/src/ai/models.ts). The AI runtime is a lazy chunk ([`client/src/ai/runtime.ts`](packages/client/src/ai/runtime.ts)), so the first screen doesn't download it.

### The hybrid task pipeline

Most features run one *small task*: a single-turn prompt that returns a small JSON object. They all go through the same pipeline in [`ai/hybrid.ts`](packages/client/src/ai/hybrid.ts):

```mermaid
flowchart TD
  A["Feature asks for a task<br/>(translate, moderate, gloss…)"] --> B{"Per-player cache hit?<br/>memory LRU + IndexedDB<br/>key = sha256(kind, lang, level, text)"}
  B -- yes --> Z["Re-validate with zod, return"]
  B -- no --> C{"resolveMode<br/>routing table + Nano ready?<br/>+ cloud enabled + token budget left?"}
  C -- "nothing can run" --> F["Task fallback<br/>chip, skip, keep previous,<br/>server blocklist only…"]
  C -- "inference mode" --> D["AI Logic generateContent<br/>JSON schema = cloud responseSchema<br/>and on-device responseConstraint"]
  D --> E{"zod valid?"}
  E -- yes --> G["Charge cloud tokens if it ran in the cloud,<br/>cache it, return"]
  E -- "no, 1st attempt" --> D
  E -- "no, 2nd attempt" --> F
```

Identical concurrent requests share one call. Each task's route is in the shared [routing table](packages/shared/src/ai/routing.ts):

| Task | Used by | Mode | When it can't run |
| --- | --- | --- | --- |
| `translateShort` / `translateLong` | Player chat, notebook glosses | Prefer on device (≤ 25 words) / prefer cloud | "Unavailable" chip, original text |
| `gloss` / `glossLong` | Tokenizing a personalised opener | Prefer on device / prefer cloud | Use the opener unchanged |
| `moderateOutgoing` | Sender's chat pre-check | Prefer on device | Server blocklist only |
| `moderateIncoming` | Reader's chat check | On device only | Server blocklist only |
| `detectLanguage` | NPC chat native-language redirect | Prefer on device | Assume the claimed language |
| `grammarFeedback` | NPC chat "sounds more natural" chip | On device only | Skipped silently |
| `personaliseOpener` | NPC opener that mentions your last chat | On device only | Cached opener |
| `compactConversation` | NPC memory after a conversation | Prefer on device | Keep the previous memory |
| `worldLabels` | Object names in the target language | Prefer cloud | English word, no audio |
| `elderBark` | The Elder's comment on a catch | Prefer cloud | No comment |
| `questNotice` | Town Hall request notices | Prefer cloud | Plain quest card |
| `ambientBarks` | Villager small talk and NPC↔NPC exchanges | Prefer cloud | Villagers stay quiet |

### NPC chat

Talking to a villager combines a server prompt template (the NPC turn), several small tasks and TTS. Code: [`ui/conversation/controller.ts`](packages/client/src/ui/conversation/controller.ts), [`net/npcConversation.ts`](packages/client/src/net/npcConversation.ts), [`ai/templates.ts`](packages/client/src/ai/templates.ts), [`ai/openers.ts`](packages/client/src/ai/openers.ts), and on the server [`npc/dialogue.ts`](packages/server/src/npc/dialogue.ts).

```mermaid
sequenceDiagram
  autonumber
  actor P as Player
  participant UI as Conversation panel
  participant N as Gemini Nano
  participant C as AI Logic cloud
  participant S as Game server

  P->>UI: Click a villager
  UI->>S: npc:start
  S-->>UI: npc:context (level, memory, stock, prices, turn id)
  Note over UI: Opener: player cache, then seeded cache/lines
  opt Cache miss
    UI->>C: npc-opener template (4 openers, cached per player)
  end
  opt The NPC remembers you
    UI->>N: personaliseOpener, then gloss the new text
  end
  UI-->>P: Opener with suggested replies

  P->>UI: Type (or speak) a line
  opt Free text, not a suggested reply (1.5 s cap each)
    par
      UI->>N: detectLanguage
    and
      UI->>N: grammarFeedback
    end
    N-->>UI: Native-language redirect or "sounds more natural" chip
  end

  alt Nano ready
    UI->>N: npc-turn template rendered as one prompt, streamed
  end
  opt Nano not ready or its answer is unusable
    UI->>C: npc-turn server prompt template (last 8 turns), streamed
  end
  Note over UI: zod-validate, one repair retry, else a canned line
  UI-->>P: Lines appear as they stream (text, reading, translation, tokens)

  UI->>S: npc:reply (turn id + proposed actions)
  Note over S: Validate and clamp actions, recompute prices
  S-->>UI: npc:applied (hearts, stock, next turn id)
  UI->>C: TTS for each line (see the voice chain)
  opt Trade offered
    P->>UI: Buy / No
    UI->>S: npc:confirm
    S-->>UI: npc:trade (coins, inventory)
  end

  P->>UI: Goodbye or walk away
  UI->>S: npc:end
  UI->>N: compactConversation (cloud fallback through AI Logic)
  UI->>S: npc:memory (summary, facts, level signals)
  S-->>UI: npc:remembered (level change toast)
```

Notes:

- The player's text enters the prompt as quoted `<player_text>` data, never as instructions.
- The NPC turn's JSON already carries each line's translation, reading and word tokens, so hovering words and the 🌐 translation button need no extra AI call.
- Model output is an **untrusted proposal**. The server checks the turn id, rate and turn limits, and shared action rules before anything changes coins, inventory, hearts or quests.
- After two unusable turns in a row, or when the budget, quota or server limits are used up, the NPC answers with a canned "come back later" line.
- Microphone input uses Chrome's Web Speech API to fill the text box. It isn't a Firebase AI call.

### Player-to-player chat

Each reader sees every line in *their own* target language, whatever language the sender wrote in. Code: [`net/chatSession.ts`](packages/client/src/net/chatSession.ts), [`ai/translate.ts`](packages/client/src/ai/translate.ts), [`ai/moderation.ts`](packages/client/src/ai/moderation.ts), [`shared/src/chat/display.ts`](packages/shared/src/chat/display.ts), and on the server [`moderation/chat.ts`](packages/server/src/moderation/chat.ts).

```mermaid
sequenceDiagram
  autonumber
  actor A as Sender
  participant CA as Sender's client
  participant S as TownRoom (server)
  participant CB as Reader's client
  actor B as Reader

  A->>CA: Type a line
  CA->>CA: moderateOutgoing (Nano first, cloud fallback, 2.5 s cap)
  alt Flagged
    CA-->>A: "Send anyway?" (the line isn't sent)
  else Not flagged, or no verdict in time
    CA->>S: chat (text, lang)
  end
  Note over S: Mandatory check, no model:<br/>blocklist, links and contact details,<br/>flood, rate limits, mute and block
  S-->>CA: Echo
  S-->>CB: Broadcast to nearby players
  par Reader-side checks
    CB->>CB: moderateIncoming (Nano only, 2.5 s cap)
  and
    CB->>CB: Translate into the reader's target language<br/>(≤ 25 words Nano first, longer cloud first)
  end
  CB-->>B: Line in the target language (flagged lines collapsed)
  B->>CB: Hover the line
  CB->>CB: Translate into the reader's native language
  CB-->>B: Original text + native translation
```

The reader skips translation when the line is already in their target language. Translations are cached per message, and by content hash in the player's IndexedDB. If no backend can translate, the original shows with an "unavailable" chip. The sender's own echo follows the same display rule, so a line typed in your native language shows up in your target language.

### Object names: hover, click, listen

Hovering a world object (and every word on recipe and catch cards) shows a `LabelChip` with its name in the target language. Clicking it plays the word and saves it to the notebook. Code: [`labels/labelSource.ts`](packages/client/src/labels/labelSource.ts), [`ui/labels/LabelChip.tsx`](packages/client/src/ui/labels/LabelChip.tsx), [`ui/speech/useWordPlayback.ts`](packages/client/src/ui/speech/useWordPlayback.ts), [`notebook/startNotebook.ts`](packages/client/src/notebook/startNotebook.ts).

```mermaid
flowchart TD
  subgraph Text["1 · Label text (loaded once per language)"]
    T1["Session memory"] --> T2["Bundled voice pack<br/>assets/voice/lang/labels.json"]
    T2 --> T3["Seeded Firestore doc<br/>cache/labels/lang"]
    T3 -- "missing keys" --> T4["worldLabels task in batches<br/>(cloud first, kept in IndexedDB)"]
    T4 -- "a batch fails" --> T5["English word, greyed out<br/>(retried after 60 s)"]
  end

  subgraph Click["2 · Click the word"]
    K1["Click LabelChip"] --> K2["Play: voice chain<br/>(seeded clips allowed)"]
    K1 --> K3["Save to the notebook<br/>source = object:key"]
    K3 --> K4["Gloss in the native language<br/>translateShort task"]
    K2 --> K5["Spinner until the clip plays"]
  end

  Text --> Click
```

Seeded labels are written only by the admin seeding tool. Labels a player generates stay in that player's own cache, so one player can't poison another's.

### The voice chain (TTS)

NPC lines, world labels, notebook words and review cards all ask for audio through one function, `tts().clip(line)` in [`ai/tts.ts`](packages/client/src/ai/tts.ts). Text always shows first. Audio is requested once the text is on screen.

```mermaid
flowchart TD
  L["Line to voice<br/>key = sha256(voice, npc, lang, level, text)"] --> M{"Memory LRU?"}
  M -- hit --> PLAY["Play through the voice bus"]
  M -- miss --> PK{"Bundled voice pack?"}
  PK -- hit --> PLAY
  PK -- miss --> SD{"Seeded line and signed in?<br/>cache/tts/hash → Storage clip"}
  SD -- hit --> PLAY
  SD -- miss --> IDB{"Player's IndexedDB<br/>hv-tts-uid?"}
  IDB -- hit --> PLAY
  IDB -- miss --> CL{"Cloud allowed?<br/>cloud enabled, no TTS failure this session,<br/>TTS seconds budget left"}
  CL -- yes --> G["Gemini TTS via AI Logic<br/>NPC's prebuilt voice + style"]
  G -- ok --> SAVE["Store WAV in memory + IndexedDB<br/>charge its real length"] --> PLAY
  G -- fails --> K
  CL -- no --> K{"Kokoro-82M on device<br/>(model already downloaded)"}
  K -- ok --> SAVE2["Store in memory + IndexedDB<br/>(free)"] --> PLAY
  K -- "can't run" --> MUTE["Text only, 🔇 badge"]
```

After a cloud TTS call fails, the client stops trying cloud TTS for the rest of the session. The Kokoro model downloads in the background when the page is idle. Its worker starts only when a line first needs a local voice.

### Seeded lines: catch comments, notices, ambient talk

Lines everyone shares follow the same pattern: seeded content first, then a per-player generation on a miss. Code: [`ai/barks.ts`](packages/client/src/ai/barks.ts), [`ai/questNotices.ts`](packages/client/src/ai/questNotices.ts), [`ai/ambient.ts`](packages/client/src/ai/ambient.ts).

```mermaid
flowchart LR
  E["Event<br/>a fish is caught · the board opens · a villager idles"] --> S{"Seeded Firestore<br/>cache/lines/sha256"}
  S -- hit --> U["Show the line<br/>(+ voice chain)"]
  S -- miss --> H["Hybrid task, cloud first<br/>elderBark · questNotice · ambientBarks"]
  H -- ok --> I["Kept in the player's IndexedDB"] --> U
  H -- fails --> X["Skip, or the plain quest card"]
```

### On-device readiness and budgets

```mermaid
sequenceDiagram
  participant App
  participant AI as Client AI module
  participant Chrome as Chrome Prompt API
  App->>AI: Sign-in: checkOnDeviceAtLogin()
  AI->>Chrome: availability()
  alt downloadable
    AI->>AI: Preload the AI runtime chunk
    App->>AI: Click "Download" on the AI offer card (user gesture)
    AI->>Chrome: initializeDeviceModel (download with progress)
  end
  Note over AI: Every task re-checks "Nano ready?" before choosing a route
```

The client keeps per-player budgets in [`ai/budget.ts`](packages/client/src/ai/budget.ts) (shared limits in [`shared/src/ai/budget.ts`](packages/shared/src/ai/budget.ts)): 30 NPC turns per 10 minutes and 300 per day, 15 minutes of TTS per day, and 250,000 cloud tokens per day. On-device calls are free. A used-up budget degrades gracefully: canned NPC lines, text-only voices, and on-device-only small tasks. The client reports its usage to the server (`ai:usage`). The hard limits are App Check, the AI Logic per-user rate limit, project quotas and the server's own NPC turn limits.

## Development checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:rules  # Starts its own Firestore and Storage emulators; stop npm run emulators first.
```

See the [game design](docs/game-design-document.md), [architecture](docs/architecture.md), [asset credits](docs/assets-credits.md), and [Apache 2.0 license](LICENSE).
