// Seals clipboard text for the shared clipboard: AES-256-GCM with a key only the machines hold, so agent-state and
// the tunnels between them carry ciphertext only. The id, sender and time are bound in as additional data, so a clip
// cannot be passed off as another machine's or replayed under another id without failing to open.

export interface Clip {
  id: string;
  from: string;
  at: number;
  iv: string;
  data: string;
}

export const KEY_BYTES = 32;
export const MAX_TEXT_BYTES = 110_000;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));
const bound = (clip: Pick<Clip, "id" | "from" | "at">) => new TextEncoder().encode(`clipshare/1|${clip.id}|${clip.from}|${clip.at}`);

export function newKey(): string {
  return b64(crypto.getRandomValues(new Uint8Array(KEY_BYTES)));
}

export async function importKey(encoded: string): Promise<CryptoKey> {
  const raw = unb64(encoded.trim());
  if (raw.length !== KEY_BYTES) throw new Error(`a clipshare key is ${KEY_BYTES} bytes of base64, this one is ${raw.length}`);
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, text: string, from: string, at = Date.now()): Promise<Clip> {
  const plain = new TextEncoder().encode(text);
  if (plain.length > MAX_TEXT_BYTES) throw new Error(`${plain.length} bytes is more than the ${MAX_TEXT_BYTES} a clip can hold`);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const head = { id: crypto.randomUUID(), from, at };
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(head) }, key, plain);
  return { ...head, iv: b64(iv), data: b64(new Uint8Array(sealed)) };
}

export async function open(key: CryptoKey, clip: Clip): Promise<string> {
  const plain = await crypto.subtle
    .decrypt({ name: "AES-GCM", iv: unb64(clip.iv), additionalData: bound(clip) }, key, unb64(clip.data))
    .catch(() => {
      throw new Error(`clip ${clip.id} from ${clip.from} does not open with this key (another key, or changed on the way)`);
    });
  return new TextDecoder().decode(plain);
}
