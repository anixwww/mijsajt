export function isGifMagicBytes(buffer: Buffer): boolean {
  if (buffer.byteLength < 6) return false;
  const header = buffer.subarray(0, 6).toString('ascii');
  return header === 'GIF87a' || header === 'GIF89a';
}
