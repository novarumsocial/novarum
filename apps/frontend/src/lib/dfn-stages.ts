// libDF rates every 10ms frame by its SNR and runs DeepFilterNet 3's two stages to match: over 30dB
// the frame passes through, under 20dB it gets both, and in between only the first (ERB) stage. DFN3
// leaves everything under 4.8kHz to its second stage, so frames in that 20-30dB band lost ~12dB of
// voice, and loud syllables dipped for a few hundred ms whenever the room had any noise. df_create
// stores the 20dB as `i32.const 0x41a00000; i32.store offset=560`; raising it to the 30dB passthrough
// threshold leaves every frame either untouched or fully processed.
const erbOnlyThreshold = [0x41, 0x80, 0x80, 0x80, 0x8d, 0x04, 0x36, 0x02, 0xb0, 0x04];
const thirtyDb = [0x80, 0x80, 0xc0, 0x8f, 0x04]; // 0x41f00000 as signed LEB128

export function withoutErbOnlyStage(wasm: ArrayBuffer) {
  const bytes = new Uint8Array(wasm);
  const matches: number[] = [];
  for (let at = bytes.indexOf(0x41); at !== -1; at = bytes.indexOf(0x41, at + 1))
    if (erbOnlyThreshold.every((byte, i) => bytes[at + i] === byte)) matches.push(at);
  // a build this doesn't recognise is left alone rather than guessed at
  if (matches.length === 1) bytes.set(thirtyDb, matches[0] + 1);
  return wasm;
}
