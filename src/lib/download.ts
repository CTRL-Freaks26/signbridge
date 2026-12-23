/** Called with 0..1 while something downloads. */
export type OnProgress = (fraction: number) => void;

/**
 * Fetch a large file and report how much has arrived. `size` is the known size in bytes: a server
 * that compresses the file sends no usable length, and the bar would have nothing to count to.
 */
export async function download(
  url: string,
  size: number,
  onProgress: OnProgress = () => {},
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Download failed (${response.status}).`);
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const parts: Uint8Array[] = [];
  let loaded = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onProgress(Math.min(loaded / size, 1));
  }
  const file = new Uint8Array(loaded);
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}

/** Turns the progress of several downloads into one fraction, weighed by their sizes. */
export function together(sizes: number[], onProgress: OnProgress): OnProgress[] {
  const total = sizes.reduce((a, b) => a + b, 0);
  const loaded = sizes.map(() => 0);
  return sizes.map((size, i) => (part) => {
    loaded[i] = part * size;
    onProgress(loaded.reduce((a, b) => a + b, 0) / total);
  });
}
