/*
 * Runs on the browser's audio thread during a call: hands the page the microphone's samples in blocks of
 * 2048 (about 43 ms at 48 kHz). The page measures loudness, resamples to 16 kHz and sends them.
 */
const BLOCK = 2048;

class CockpitCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(BLOCK);
    this.filled = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.block[this.filled++] = channel[i];
        if (this.filled === BLOCK) {
          this.port.postMessage(this.block, [this.block.buffer]);
          this.block = new Float32Array(BLOCK);
          this.filled = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("cockpit-capture", CockpitCapture);
