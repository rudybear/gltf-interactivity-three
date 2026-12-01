// glTF 2.1 `visible` animation channels (target.path === "visible", STEP,
// SCALAR uint8, nonzero = true).
//
// three's GLTFLoader cannot play these: the down-leveled
// KHR_animation_pointer form has no `target.node` (three skips it) and
// three ships no KHR_animation_pointer support. So the adapter builds the
// tracks itself, from the ORIGINAL 2.1 JSON, and appends them to the matching
// AnimationClip in `result.animations` (index-aligned with `animations[]`).
// The track targets `<node uuid>.visible` (PropertyBinding resolves uuids),
// so a stock AnimationMixer plays them and `Object3D.visible` is written
// directly.
//
// Graph-owned animations (animation/start in KHR_interactivity) do NOT go
// through here: the runtime plays them and reports `/nodes/{n}/visible`
// pointer writes to the adapter's router (pointer-router.ts), which keeps
// effective visibility = core && KHR_node_visibility.
//
// Limitation (documented in INTEGRATION-NOTES.md): an AnimationMixer writes
// Object3D.visible directly, so a mixer-driven `visible` track overrides a
// static KHR_node_visibility=false on the same node.
import * as THREE from "three";
import { minVersionAtLeast } from "@gltfi/runtime/gltf";
import type { IndexTables } from "./tables.js";

type ParserLike = { getDependency(type: string, index: number): Promise<any> };

export async function addVisibleAnimationTracks(
  parser: ParserLike,
  clips: THREE.AnimationClip[] | undefined,
  semanticJson: any,
  tables: IndexTables
): Promise<number> {
  if (!clips || !minVersionAtLeast(semanticJson, "2.1") || !Array.isArray(semanticJson?.animations)) {
    return 0;
  }
  let added = 0;
  for (let ai = 0; ai < semanticJson.animations.length; ai += 1) {
    const anim = semanticJson.animations[ai];
    const clip = clips[ai];
    if (!clip) continue;
    let touched = false;
    for (const channel of anim?.channels ?? []) {
      if (channel?.target?.path !== "visible" || typeof channel.target.node !== "number") continue;
      const sampler = anim.samplers?.[channel.sampler];
      const object = tables.nodeByIndex[channel.target.node];
      if (!sampler || !object) continue;
      const [input, output] = await Promise.all([
        parser.getDependency("accessor", sampler.input),
        parser.getDependency("accessor", sampler.output)
      ]);
      const times = Array.from(input.array as ArrayLike<number>);
      const values = Array.from(output.array as ArrayLike<number>, (v) => v !== 0);
      // `visible` is STEP-only; BooleanKeyframeTrack is inherently discrete.
      clip.tracks.push(new THREE.BooleanKeyframeTrack(`${object.uuid}.visible`, times, values));
      touched = true;
      added += 1;
    }
    if (touched) {
      clip.resetDuration();
    }
  }
  return added;
}
