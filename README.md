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

## Development checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:rules  # Starts its own Firestore and Storage emulators; stop npm run emulators first.
```

See the [game design](docs/game-design-document.md), [architecture](docs/architecture.md), [asset credits](docs/assets-credits.md), and [Apache 2.0 license](LICENSE).
