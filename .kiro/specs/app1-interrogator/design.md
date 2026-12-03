# Design: app1-interrogator

```
apps/exorcism-interview/src/avatar/faces.ts   HAUNTED_FACE, REALISTIC_FACE (GLSL bodies)
apps/exorcism-interview/src/avatar/index.ts   interviewerAvatar: { faces, defaultFace, selectFace(), usesPortrait }
client/src/plugins/SkinwalkerShell.tsx        useAvatarRig(plugin, audioStream, tension, mode) + <AvatarViewport portrait=...>
```

- `selectFace()` returns the Interview_Mode, so switching mode swaps the GPU program without remounting the session.
- FSM tension flows into the Avatar_Engine (`AvatarLipSync.setTension`), so the face reddens and glitches as the FSM escalates; the `rage` weight, not a separate flag, drives the CRT pass.
- Portrait warp: pixels below `u_mouth` sample from higher in the texture by `mouthOpen()`, lip width pulls the corners, `u_stretch` squashes the lower face. Anchors default to `DEFAULT_ANCHORS`; a landmark pass can supply better ones later without a shader change.
- The Monaco workspace, sandbox, test runner, pressure glue and scorecard are untouched.

## Correctness properties

1. All uniforms stay in [0, 1] (core P1) and the rage weight is in [0, 1] for any tension.
2. Face bodies compose into a valid fragment shader and never redeclare the uniform contract. *(avatarGl.test.ts, registry.test.ts)*
3. The plugin `avatar` block is rejected when `defaultFace` is not one of `faces`. *(registry.test.ts)*
4. Anti-jailbreak: across fuzzed turns the FSM never reaches PASSED with an unverified required rubric node. *(core rubricGate.property.test.ts, unchanged)*
5. `MUTATE_CODE` edits remain deterministic. *(workspace/mutateCode.test.ts, unchanged)*
