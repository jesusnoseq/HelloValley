/**
 * The on-device TTS model file (see `localTts.ts`), pinned to a Hugging Face commit so its bytes
 * cannot change under the cache. `kokoro_int8_fp16` is the CPU/GPU build (the GPU-only build gets
 * noisier when its vocoder falls back to the CPU). Apache-2.0, inherited from hexgrad/Kokoro-82M.
 *
 * Kept apart, with no imports, so the client's entry chunk can start the background download
 * without pulling in the NPC data.
 */
export const LOCAL_TTS_MODEL = {
  repo: "litert-community/Kokoro-82M",
  revision: "bf1c2405642aa310bd210205c22d3ae1abc253fb",
  /** As published; it also names the client's cache. */
  file: "kokoro_int8_fp16.litertlm",
  /** Bytes (`X-Linked-Size`); a download that does not add up to this is discarded. */
  size: 294_783_298,
  /** SHA-256 of the file (`X-Linked-ETag`), for reference. */
  sha256: "e7b931ee5d4b7104012a838c9eee240d19ea69cb3ca269041a3274f83dbb7fa1",
} as const;

export function localTtsModelUrl(model: typeof LOCAL_TTS_MODEL = LOCAL_TTS_MODEL): string {
  return `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.file}`;
}

