/**
 * Admin generator for the bundled voice pack (shared `voicePack/`, client `ai/voicePack.ts`):
 * fixed words every player hears are voiced once here and shipped with the client in
 * `packages/client/public/assets/voice/`, instead of being generated again per player. For each
 * featured language it
 *
 * 1. fills `{lang}/labels.json`, the world labels, with the shared `worldLabels` prompt and schema
 *    (the cloud model of the hybrid task). Words already in the file are kept, so a rerun only
 *    asks for new label keys and hand edits survive;
 * 2. voices every `voicePackLines` line (each label word in the word voice, "hello" in every
 *    villager's voice) with the same request the client sends (`buildTtsRequest`), encodes the
 *    24 kHz PCM to Ogg/Opus with ffmpeg, and records it in `{lang}/index.json` under
 *    `sha256(ttsKeyMaterial(line))`, the key the client looks up.
 *
 * It resumes: clips already in the index (same voice, file present) are kept, the index is saved
 * after every clip, and clips no line needs any more are deleted. Rate limits (429) and server
 * errors are retried with backoff.
 *
 *   npm run voice:pack                                       every featured language
 *   npm run voice:pack -- --lang es,ja                       some languages
 *   npm run voice:pack -- --dry-run                          what would be generated (no key needed)
 *
 * Needs ffmpeg with libopus on PATH (like `npm run assets:audio`). The key is a Gemini Developer
 * API key, read from `GEMINI_API_KEY` in the environment or in the gitignored `.env.voice` at the
 * repo root (`GEMINI_API_KEY=…`); it is never written anywhere.
 * Spot-check new label words (GDD §6.5) and listen to a few clips before committing the pack.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildTtsRequest,
  type CachedLabels,
  LABEL_KEYS,
  labelEnglish,
  MODEL_IDS,
  parseTaskAnswer,
  type TtsRequest,
  VOICE_PACK_LANGS,
  VOICE_PACK_VERSION,
  type VoicePackIndex,
  VoicePackIndexSchema,
  type VoicePackLabels,
  VoicePackLabelsSchema,
  voicePackLines,
  VoicePackPaths,
  WORLD_LABELS_BATCH,
  WORLD_LABELS_JSON_SCHEMA,
  worldLabelsPrompt,
} from "../../packages/shared/src/index";

export const PACK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../packages/client/public/assets/voice");
const SAMPLE_RATE = 24_000;

/** 16-bit mono PCM at 24 kHz. */
export type Pcm = Uint8Array;

export interface PackPorts {
  /** One TTS call: raw 16-bit mono PCM at 24 kHz. */
  speak(request: TtsRequest): Promise<Pcm>;
  /** One text call answering with JSON that matches `schema`. */
  json(prompt: string, schema: unknown): Promise<string>;
  /** PCM → Ogg/Opus bytes. */
  encode(pcm: Pcm): Uint8Array;
  log(message: string): void;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

const writeJson = (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 1)}\n`, "utf8");

/** Step 1: the language's labels, asking the model only for keys the file does not have. */
export async function fillLabels(root: string, lang: string, ports: Pick<PackPorts, "json" | "log">, dryRun = false): Promise<CachedLabels> {
  const path = join(root, VoicePackPaths.labels(lang));
  const existing = VoicePackLabelsSchema.safeParse(await readJson(path));
  const labels: CachedLabels = existing.success && existing.data.lang === lang ? { ...existing.data.labels } : {};
  // Drop keys the game no longer has.
  for (const key of Object.keys(labels)) if (!LABEL_KEYS.includes(key)) delete labels[key];
  const missing = LABEL_KEYS.filter((k) => !labels[k]);
  if (missing.length === 0 || dryRun) {
    if (missing.length) ports.log(`${lang}: ${missing.length} label(s) to generate`);
    return labels;
  }
  for (let i = 0; i < missing.length; i += WORLD_LABELS_BATCH) {
    const batch = missing.slice(i, i + WORLD_LABELS_BATCH);
    const prompt = worldLabelsPrompt({ targetLang: lang, items: batch.map((key) => ({ key, english: labelEnglish(key) })) });
    const answer = parseTaskAnswer("worldLabels", await ports.json(prompt, WORLD_LABELS_JSON_SCHEMA));
    const wanted = new Set(batch);
    for (const l of answer.labels) if (wanted.has(l.key)) labels[l.key] = l.reading ? { word: l.word, reading: l.reading } : { word: l.word };
    const sorted = Object.fromEntries(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
    const file: VoicePackLabels = { version: VOICE_PACK_VERSION, lang, labels: sorted };
    await mkdir(dirname(path), { recursive: true });
    await writeJson(path, VoicePackLabelsSchema.parse(file));
    ports.log(`${lang}: labels ${Math.min(i + batch.length, missing.length)}/${missing.length}`);
  }
  const still = LABEL_KEYS.filter((k) => !labels[k]);
  if (still.length) ports.log(`${lang}: the model left ${still.length} label(s) out (${still.slice(0, 6).join(", ")}…); rerun to retry`);
  return labels;
}

/** Step 2: voices the language's lines, keeping clips that are already there. */
export async function fillClips(root: string, lang: string, labels: CachedLabels, ports: PackPorts, dryRun = false): Promise<{ made: number; kept: number; removed: number }> {
  const dir = join(root, lang);
  const indexPath = join(root, VoicePackPaths.index(lang));
  const old = VoicePackIndexSchema.safeParse(await readJson(indexPath));
  const prev = old.success && old.data.lang === lang ? old.data.clips : {};
  const index: VoicePackIndex = { version: VOICE_PACK_VERSION, lang, clips: {} };
  const todo: { hash: string; request: TtsRequest; what: string; text: string }[] = [];
  for (const line of voicePackLines(lang, labels)) {
    const request = buildTtsRequest(line);
    if (!request) continue;
    const hash = sha256Hex(request.keyMaterial);
    const had = prev[hash];
    if (had && had.voice === request.voiceName && existsSync(join(root, VoicePackPaths.clip(lang, hash)))) index.clips[hash] = had;
    else todo.push({ hash, request, what: line.what, text: line.text });
  }
  const kept = Object.keys(index.clips).length;
  if (dryRun) {
    ports.log(`${lang}: ${kept} clip(s) kept, ${todo.length} to voice`);
    return { made: 0, kept, removed: 0 };
  }
  await mkdir(dir, { recursive: true });
  const save = () => writeJson(indexPath, { ...index, clips: Object.fromEntries(Object.entries(index.clips).sort(([a], [b]) => a.localeCompare(b))) });
  let made = 0;
  for (const t of todo) {
    const pcm = await ports.speak(t.request);
    const samples = Math.floor(pcm.length / 2);
    if (samples === 0) throw new Error(`${lang}: empty audio for "${t.text}"`);
    await writeFile(join(root, VoicePackPaths.clip(lang, t.hash)), ports.encode(pcm));
    index.clips[t.hash] = { voice: t.request.voiceName, durationMs: Math.max(1, Math.round((samples / SAMPLE_RATE) * 1000)) };
    await save();
    made++;
    ports.log(`${lang}: ${made}/${todo.length} ${t.what} "${t.text}"`);
  }
  await save();
  let removed = 0;
  for (const file of await readdir(dir)) {
    const m = /^([0-9a-f]{64})\.ogg$/.exec(file);
    if (m && !index.clips[m[1]!]) {
      await rm(join(dir, file));
      removed++;
    }
  }
  return { made, kept, removed };
}

// ---------------------------------------------------------------------------------------------
// The real ports: the Gemini Developer API (REST) and ffmpeg.

const API = "https://generativelanguage.googleapis.com/v1beta/models";

async function post(model: string, key: string, body: unknown): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${API}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
    });
    if (response.ok) return response.json();
    const text = await response.text();
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= 8) throw new Error(`${model}: HTTP ${response.status} ${text.slice(0, 300)}`);
    const hinted = /"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(text)?.[1];
    const waitMs = hinted ? Number(hinted) * 1000 + 500 : Math.min(60_000, 2000 * 2 ** (attempt - 1));
    console.warn(`${model}: HTTP ${response.status}, retrying in ${Math.round(waitMs / 1000)} s`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

type GenerateAnswer = { candidates?: { content?: { parts?: { text?: string; inlineData?: { mimeType?: string; data?: string } }[] } }[] };

/** Strips a WAV header if the answer has one (the request asks for raw PCM). */
export function pcmFromAudio(bytes: Uint8Array): Pcm {
  if (bytes.length > 12 && Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "RIFF") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 12; at + 8 <= bytes.length; ) {
      const id = Buffer.from(bytes.subarray(at, at + 4)).toString("latin1");
      const size = view.getUint32(at + 4, true);
      if (id === "data") return bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + size));
      at += 8 + size + (size % 2);
    }
    return new Uint8Array(0);
  }
  return bytes.subarray(0, bytes.length - (bytes.length % 2));
}

export function geminiPorts(key: string): Pick<PackPorts, "speak" | "json"> {
  return {
    async speak(request) {
      const answer = (await post(request.model, key, {
        contents: [{ role: "user", parts: [{ text: request.transcript, speech_metadata: { style: request.style } }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          responseFormat: { audio: { mimeType: "AUDIO_L16", sampleRate: SAMPLE_RATE } },
          speechConfig: { voiceConfig: { voice: request.voiceName } },
        },
      })) as GenerateAnswer;
      const parts = answer.candidates?.[0]?.content?.parts ?? [];
      const chunks = parts.flatMap((p) => (p.inlineData?.data ? [Buffer.from(p.inlineData.data, "base64")] : []));
      if (chunks.length === 0) throw new Error(`tts: no audio for "${request.transcript}"`);
      return pcmFromAudio(new Uint8Array(Buffer.concat(chunks)));
    },
    async json(prompt, schema) {
      const answer = (await post(MODEL_IDS.cloudFallback, key, {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, responseMimeType: "application/json", responseJsonSchema: schema },
      })) as GenerateAnswer;
      const text = (answer.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
      if (!text.trim()) throw new Error("labels: empty answer");
      return text;
    },
  };
}

/** PCM → mono Ogg/Opus at 24 kb/s (speech), through ffmpeg. */
export function ffmpegEncode(pcm: Pcm): Uint8Array {
  const r = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0", "-c:a", "libopus", "-b:a", "24k", "-application", "voip", "-f", "ogg", "pipe:1"],
    { input: pcm, maxBuffer: 16 * 1024 * 1024 },
  );
  if (r.error) throw new Error(`ffmpeg: ${r.error.message} (is ffmpeg with libopus on PATH?)`);
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.toString()}`);
  return new Uint8Array(r.stdout);
}

function arg(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function main(args: readonly string[], env: NodeJS.ProcessEnv = process.env, root: string = PACK_ROOT, ports?: Partial<PackPorts>): Promise<number> {
  const dryRun = args.includes("--dry-run");
  const langs = arg(args, "--lang")?.split(",").map((s) => s.trim()).filter(Boolean) ?? [...VOICE_PACK_LANGS];
  const unknown = langs.filter((l) => !VOICE_PACK_LANGS.includes(l));
  if (unknown.length) {
    console.error(`not a pack language: ${unknown.join(", ")} (pack languages: ${VOICE_PACK_LANGS.join(", ")})`);
    return 2;
  }
  const key = env.GEMINI_API_KEY?.trim();
  if (!dryRun && !key && !(ports?.speak && ports.json)) {
    console.error("set GEMINI_API_KEY (a Gemini Developer API key) in the environment or in .env.voice, or pass --dry-run");
    return 2;
  }
  const all: PackPorts = {
    ...(key ? geminiPorts(key) : { speak: () => Promise.reject(new Error("no key")), json: () => Promise.reject(new Error("no key")) }),
    encode: ffmpegEncode,
    log: (m) => console.log(m),
    ...ports,
  };
  for (const lang of langs) {
    const labels = await fillLabels(root, lang, all, dryRun);
    const r = await fillClips(root, lang, labels, all, dryRun);
    if (!dryRun) all.log(`${lang}: ${r.made} clip(s) voiced, ${r.kept} kept, ${r.removed} removed`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
