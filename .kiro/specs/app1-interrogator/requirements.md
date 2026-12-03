# Requirements: app1-interrogator

`apps/exorcism-interview` (renamed from `apps/custom-interviewer`; plugin id `skinwalker-interviewer`). It keeps the JD compiler, rubric FSM, pressure engine, Monaco workspace, mutations and scorecard from the `skinwalker-interviewer` spec, and replaces the video avatar with GLSL faces. This spec covers only what changed.

1. **Haunted face.** Haunted Exorcism Mode renders the interviewer in monochrome analog-horror directly in GLSL: the reference portrait is UV-warped around the mouth anchor by the spring-driven jaw, eye sockets are darkened and filled with glowing pupils that follow the cursor, the mouth is a spring-deformed cavity with faint teeth.
2. **Rage reactivity.** The `rage` emotion uniform increases CRT barrel distortion, scanlines, grain, tear-line glitches, chromatic split, vignette depth and shifts the glow from cold white to red.
3. **Realistic Panel.** Realistic mode keeps the same portrait warp and lip-sync in colour with no CRT pass. Both modes stay.
4. **Mode selection.** The face follows the Interview_Mode (`haunted` | `realistic`); the FX_Bus gate for haunted audio is unchanged.
5. **Portrait.** The uploaded or preset portrait is a texture for the face shader. Without a portrait a procedural head is drawn. The Runtime validates and square-crops the portrait; it no longer needs a face detector or any GPU model.
6. **Language.** The interviewer understands and answers in English, Hindi/Hinglish, Japanese and Spanish; the JD compiler and rubric stay language independent.
7. **Unchanged invariants.** Live Monaco `MUTATE_CODE` edits, the countdown, the pressure signals, the vocal stress DSP and the anti-jailbreak gate behave exactly as before.
8. **Shader contract.** Face bodies declare no uniforms, no `main` and create no GL context; they define `vec4 avatarFace(vec2 uv)` and are validated by `composeFragment`. The App_Plugin `avatar` block is validated by the strict plugin schema.
