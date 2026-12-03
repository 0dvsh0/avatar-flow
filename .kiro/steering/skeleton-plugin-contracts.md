---
inclusion: always
---
# Skeleton and Plugin Contracts

The following contracts define the extension points of the runtime:

- **Perception_Adapter**: converts sensor input into FSM perception inputs.
- **FSM_Engine**: runs the Scenario_Graph state machine (`startFsm` / `step`, no XState).
- **Memory_Store**: exposes `getDueConcepts`, `recordMasteryOutcome`, `retrieveEpisodicTopK` and `commitSessionSummary`.
- **Workspace_Bridge**: carries the five Workspace_Command types between the runtime and the workspace.
- **App_Plugin**: the contract each app implements to plug into the Client_Shell. An optional `avatar` block supplies GLSL face bodies (fragment source only; no GL context).
- **Avatar_Engine**: Viseme_Scheduler, spring-damper LipRig, emotion blend and gaze, producing clamped uniforms for the renderer.

Apps: `apps/exorcism-interview` (App 1, a Client_Shell plugin) and `apps/browser-buddy` (App 2, a Manifest V3 extension on the same core).

Validation rules:

- Every LLM output and every Channel_Message is validated by a strict Zod schema.
- The Envelope_Schema and the Channel_Message schema reject unknown keys, as do the extension message schemas.
- The seven Emotion_Presets stay in the Envelope_Schema; the shaders read six emotion uniforms derived from them (`emotionTarget`).
