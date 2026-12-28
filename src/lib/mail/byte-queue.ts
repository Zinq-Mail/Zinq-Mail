/**
 * Bytes received from a connection, kept in the pieces they arrived in.
 * Joining them on every arrival copies a big email thousands of times and
 * freezes the whole process, so only the bytes asked for are ever joined.
 */
export class ByteQueue {
  private chunks: Buffer[] = [];
  private size = 0;

  get length(): number {
    return this.size;
  }

  push(chunk: Buffer): void {
    if (!chunk.length) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
  }

  clear(): void {
    this.chunks = [];
    this.size = 0;
  }

  /** Position of the first line break, or -1. */
  lineEnd(): number {
    let before = 0;
    for (const chunk of this.chunks) {
      const idx = chunk.indexOf("\n");
      if (idx !== -1) return before + idx;
      before += chunk.length;
    }
    return -1;
  }

  /** Removes the first `bytes` bytes (or all, when there are fewer) and returns them as one buffer. */
  take(bytes: number): Buffer {
    const wanted = Math.min(bytes, this.size);
    if (wanted <= 0) return Buffer.alloc(0);
    let count = 0;
    let size = 0;
    while (size < wanted) size += this.chunks[count++].length;
    const out = Buffer.concat(this.chunks.slice(0, count), wanted);
    const last = this.chunks[count - 1];
    const rest = size > wanted ? [last.subarray(last.length - (size - wanted))] : [];
    this.chunks.splice(0, count, ...rest);
    this.size -= wanted;
    return out;
  }
}
