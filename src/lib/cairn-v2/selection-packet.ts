import { deflateRawSync, inflateRawSync } from "node:zlib";

// Only for a server action's encrypted closure. Leave room for Flight,
// encryption and the selected line under the 1 MiB action limit.
const maxBytes = 2 * 1024 * 1024;

export function packSelectionPacket(packet: object) {
  const raw = Buffer.from(JSON.stringify(packet));
  if (raw.length > maxBytes) return null;
  const packed = deflateRawSync(raw, { level: 1 }).toString("base64");
  return packed.length <= 600_000 ? packed : null;
}

export function unpackSelectionPacket<T>(packed: string): T {
  return JSON.parse(inflateRawSync(Buffer.from(packed, "base64"), { maxOutputLength: maxBytes }).toString());
}
