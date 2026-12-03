# Tasks: core-glsl-multilingual

- [x] 1. Remove the AVTR-1 / LivePortrait renderer, the video track, the blender, the channel map and the renderer weights. _Req 1_
- [x] 2. Viseme set, IPA table, multilingual G2P and the Viseme_Scheduler. _Req 3_
- [x] 3. Spring-damper LipRig, gaze, emotion mapping and clamped uniforms. _Req 5, 7, 8_
- [x] 4. Avatar_Engine with synchronous `USER_INTERRUPT` and the Clause_Audio_Queue. _Req 4_
- [x] 5. `@avatar-flow/avatar-gl`: GLSL preamble, WebGL2 renderer, locked 60 FPS limiter. _Req 6_
- [x] 6. `<AvatarViewport />`, lip-sync bridge and shell integration; offer without video. _Req 6_
- [x] 7. whisper.cpp `language="auto"`; Lane A language instruction. _Req 2.1, 2.4_
- [x] 8. TTS router: Chatterbox Multilingual, Kokoro-82M, English-only fallbacks; once-per-Session conditionals. _Req 2.2, 2.3_
- [x] 9. Startup gate without CUDA; no `avatar_worker` device. _Req 9_
- [x] 10. Manifest, notices and compliance check updated. _Req 10_
- [x] 11. Property tests P1 to P5, 60 FPS, runtime multilingual and barge-in; hooks.
- [ ]* 12. Provision Chatterbox Multilingual, Kokoro and `ggml-small` weights (`pnpm --filter @avatar-flow/scripts provision-models --pin`), then measure RTF and Hinglish WER on the target machine.
- [ ]* 13. Optional Qwen3-TTS-0.6B engine behind the router.
