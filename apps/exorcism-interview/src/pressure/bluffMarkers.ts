// Bluff-marker scan (Req 9.4).

export const DEFAULT_BLUFF_MARKER_LIST: readonly string[] = [
  "I think maybe",
  "I guess it just works",
  "I'm not sure but",
  "I don't really remember",
  "it just works",
  "something like that",
  "probably something with",
  "I'd have to look it up",
];

/** Case-insensitive phrase scan; whitespace runs are treated as a single space. */
export function scanBluffMarkers(finalTranscript: string, markers: readonly string[]): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const text = norm(finalTranscript);
  return markers.some((m) => {
    const needle = norm(m);
    return needle.length > 0 && text.includes(needle);
  });
}
