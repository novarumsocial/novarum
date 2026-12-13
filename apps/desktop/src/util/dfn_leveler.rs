// Port of apps/frontend/src/lib/dfn-leveler.worklet.js.
// DeepFilterNet 3 now and then decides part of a voice is noise mid-sentence and cuts it for a few
// hundred ms. While the mic still hears the voice, this keeps the output from falling below the gain
// DFN last allowed, filling the gap with the raw mic, and lets it fall quickly once the voice stops so
// noise stays suppressed.

pub struct Leveler {
    /// the raw mic, delayed by as much as DFN delays its output
    delay: Vec<f32>,
    pos: usize,
    smooth: f32,
    enh_power: f32,
    raw_power: f32,
    // the room's noise is the quietest 100ms of the last 1.5s; speech always pauses within that
    block_length: usize,
    block_at: usize,
    block_sum: f32,
    blocks: [f32; 15],
    floor: f32,
    // the held gain falls 15dB/s while the voice goes on and 300dB/s once it stops
    slow_release: f32,
    fast_release: f32,
    held: f32,
}

impl Leveler {
    pub fn new(sample_rate: f32, latency: usize) -> Self {
        Self {
            delay: vec![0.0; latency.max(1)],
            pos: 0,
            smooth: 1.0 - (-1.0 / (0.01 * sample_rate)).exp(),
            enh_power: 0.0,
            raw_power: 0.0,
            block_length: (sample_rate / 10.0).round() as usize,
            block_at: 0,
            block_sum: 0.0,
            blocks: [f32::INFINITY; 15],
            floor: f32::INFINITY,
            slow_release: 10f32.powf(-15.0 / 20.0 / sample_rate),
            fast_release: 10f32.powf(-300.0 / 20.0 / sample_rate),
            held: 0.0,
        }
    }

    /// `enhanced` is DFN's output, `raw` what went into it; the result goes back into `enhanced`.
    pub fn process(&mut self, enhanced: &mut [f32], raw: &[f32]) {
        for (out, &raw) in enhanced.iter_mut().zip(raw) {
            let noisy = std::mem::replace(&mut self.delay[self.pos], raw);
            self.pos = (self.pos + 1) % self.delay.len();
            let enh = *out;

            self.enh_power += self.smooth * (enh * enh - self.enh_power);
            self.raw_power += self.smooth * (noisy * noisy - self.raw_power);
            self.block_sum += noisy * noisy;
            self.block_at += 1;
            if self.block_at == self.block_length {
                self.blocks.copy_within(0..14, 1);
                self.blocks[0] = self.block_sum / self.block_length as f32;
                self.floor = self
                    .blocks
                    .iter()
                    .copied()
                    .fold(f32::INFINITY, f32::min)
                    .max(1e-10);
                self.block_sum = 0.0;
                self.block_at = 0;
            }
            let voice = self.raw_power > self.floor * 16.0; // 12dB over the room's noise
            let gain = (self.enh_power / (self.raw_power + 1e-12)).sqrt().min(1.0);
            let release = if voice {
                self.slow_release
            } else {
                self.fast_release
            };
            self.held = gain.max(self.held * release);
            *out = enh + (self.held - gain) * noisy;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Leveler;

    const RATE: f32 = 48_000.0;

    fn tone(len: usize, amplitude: f32) -> Vec<f32> {
        (0..len)
            .map(|i| amplitude * (i as f32 * 0.07).sin())
            .collect()
    }

    fn rms(samples: &[f32]) -> f32 {
        (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
    }

    #[test]
    fn fills_a_cut_in_the_voice_with_the_raw_mic() {
        let mut leveler = Leveler::new(RATE, 0);
        // a quiet room, then a voice dfn passes, then dfn cuts it while it goes on
        let quiet = tone(RATE as usize * 2, 0.001);
        leveler.process(&mut quiet.clone(), &quiet);
        let voice = tone(RATE as usize / 2, 0.3);
        leveler.process(&mut voice.clone(), &voice);
        let mut cut = vec![0.0; 4800];
        leveler.process(&mut cut, &tone(4800, 0.3));
        assert!(rms(&cut) > 0.15, "the cut was left at {}", rms(&cut));
    }

    #[test]
    fn lets_noise_stay_suppressed_once_the_voice_stops() {
        let mut leveler = Leveler::new(RATE, 0);
        let noise = tone(RATE as usize * 2, 0.01);
        leveler.process(&mut noise.clone(), &noise);
        let voice = tone(RATE as usize / 2, 0.3);
        leveler.process(&mut voice.clone(), &voice);
        // the voice ends and dfn removes the noise: within 100ms the output is quiet again
        let mut removed = vec![0.0; 9600];
        leveler.process(&mut removed, &tone(9600, 0.01));
        assert!(rms(&removed[4800..]) < 0.001);
    }
}
