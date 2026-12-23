/** The answer to `POST /chat/stream`: server-sent events, each a line of JSON. */

/** What the server measured, in the last frame of a reply. */
export interface Metrics {
  model_id?: string;
  input_tokens?: number;
  output_tokens?: number;
  latency_ms?: number;
}

interface Frame {
  text?: string;
  metrics?: Metrics;
  error?: string;
}

function parseFrame(line: string): Frame | null {
  if (!line.startsWith("data:")) return null;
  try {
    return JSON.parse(line.slice("data:".length)) as Frame | null;
  } catch {
    return null;
  }
}

/** The frames as they arrive. It throws when the connection drops. */
export async function* readFrames({ body }: Response): AsyncGenerator<Frame> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  try {
    for (let isDone = false; !isDone; ) {
      const chunk = await reader.read();
      isDone = chunk.done;
      const lines = (rest + decoder.decode(chunk.value, { stream: !isDone })).split("\n");
      // The last line may go on in the next chunk.
      rest = isDone ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        const frame = parseFrame(line);
        if (frame) yield frame;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
