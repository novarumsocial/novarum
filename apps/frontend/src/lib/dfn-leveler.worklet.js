// @ts-nocheck: runs in the AudioWorkletGlobalScope, which the DOM types do not describe
// DeepFilterNet 3 passes frames it rates as clean speech straight through and masks the frames around
// them, so a voice can drop ~10dB for a few hundred ms mid-sentence and jump back. While the mic still
// hears the voice, this keeps the output from falling below the gain DFN last allowed, filling the gap
// with the raw mic, and lets it fall quickly once the voice stops so noise stays suppressed.

// how far deepfilternet3-noise-filter 1.3.0's worklet delays its output at 48kHz (lookahead + buffering)
export const DFN_LATENCY = 1952;

export class Leveler {
  constructor(sampleRate) {
    this.delay = new Float32Array(DFN_LATENCY);
    this.pos = 0;
    this.smooth = 1 - Math.exp(-1 / (0.01 * sampleRate));
    this.enhPower = 0;
    this.rawPower = 0;
    // the room's noise is the quietest 100ms of the last 1.5s; speech always pauses within that
    this.blockLength = Math.round(sampleRate / 10);
    this.blockAt = 0;
    this.blockSum = 0;
    this.blocks = new Float32Array(15).fill(Infinity);
    this.floor = Infinity;
    // the held gain falls 15dB/s while the voice goes on and 300dB/s once it stops
    this.slowRelease = 10 ** (-15 / 20 / sampleRate);
    this.fastRelease = 10 ** (-300 / 20 / sampleRate);
    this.held = 0;
  }

  process(enhanced, raw, out) {
    for (let i = 0; i < out.length; i++) {
      const noisy = this.delay[this.pos];
      this.delay[this.pos] = raw[i];
      this.pos = (this.pos + 1) % DFN_LATENCY;
      const enh = enhanced[i];

      this.enhPower += this.smooth * (enh * enh - this.enhPower);
      this.rawPower += this.smooth * (noisy * noisy - this.rawPower);
      this.blockSum += noisy * noisy;
      if (++this.blockAt === this.blockLength) {
        this.blocks.copyWithin(1, 0);
        this.blocks[0] = this.blockSum / this.blockLength;
        this.floor = Math.max(1e-10, Math.min(...this.blocks));
        this.blockSum = 0;
        this.blockAt = 0;
      }
      const voice = this.rawPower > this.floor * 16; // 12dB over the room's noise
      const gain = Math.min(1, Math.sqrt(this.enhPower / (this.rawPower + 1e-12)));
      this.held = Math.max(gain, this.held * (voice ? this.slowRelease : this.fastRelease));
      out[i] = enh + (this.held - gain) * noisy;
    }
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(
    'dfn-leveler',
    class extends AudioWorkletProcessor {
      leveler = new Leveler(sampleRate);
      process([enhanced, raw], [output]) {
        if (enhanced[0] && raw[0]) this.leveler.process(enhanced[0], raw[0], output[0]);
        return true;
      }
    }
  );
}
