// Batch mono samples on the audio thread. The output stays silent.
class PultMicrophone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(1280)
    this.offset = 0
    this.port.onmessage = () => {
      if (this.offset) this.port.postMessage(this.block.slice(0, this.offset))
      this.port.postMessage(null)
      this.closed = true
    }
  }

  process(inputs) {
    if (this.closed) return false
    const input = inputs[0]?.[0]
    if (input) {
      let start = 0
      while (start < input.length) {
        const n = Math.min(input.length - start, this.block.length - this.offset)
        this.block.set(input.subarray(start, start + n), this.offset)
        this.offset += n
        start += n
        if (this.offset === this.block.length) {
          this.port.postMessage(this.block)
          this.offset = 0
        }
      }
    }
    return true
  }
}

registerProcessor('pult-microphone', PultMicrophone)
