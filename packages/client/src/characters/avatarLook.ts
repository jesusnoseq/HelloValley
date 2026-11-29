import { type AvatarAppearance, appearanceHex, type CharacterLook } from "@hellovalley/shared";
import { assembleCharacter, type Character, type CharacterAssets } from "./characterGlb";

/**
 * A player's appearance (profile `animal` + `colors`) as a generated character (build plan M15).
 * Clothes may be custom HSL colours, so the tints are passed as hex instead of swatch ids.
 * Remote avatars (scene/RemotePlayers.tsx) use it with the room state's appearance. Optional parts (floppy ears,
 * antlers, flippers) keep their defaults: the profile has no field for them yet.
 */
export function avatarLook(appearance: AvatarAppearance): CharacterLook {
  // The swatches are placeholders: appearanceHex supplies the real clothing colours.
  return { animal: appearance.animal, furTint: appearance.colors.fur, shirt: "cream", trousers: "cream" };
}

/**
 * Playback rate of the walk clip on player avatars: a little quicker than authored so the steps
 * keep up with WALK_SPEED_MPS (and land with the 0.42 s footstep sounds). NPCs walk slower and
 * keep the authored rate.
 */
export const AVATAR_WALK_TIME_SCALE = 1.2;

export function assembleAvatar(assets: CharacterAssets, appearance: AvatarAppearance): Character {
  const character = assembleCharacter(assets, avatarLook(appearance), appearanceHex(appearance));
  const walk = character.actions.get("walk");
  if (walk) walk.timeScale = AVATAR_WALK_TIME_SCALE;
  return character;
}

/** Re-tints fur and clothes in place (same animal). */
export function tintAvatar(character: Character, appearance: AvatarAppearance): void {
  const hex = appearanceHex(appearance);
  character.setTint("fur", hex.fur);
  character.setTint("shirt", hex.shirt);
  character.setTint("trousers", hex.trousers);
}
