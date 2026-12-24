/**
 * Validação de imagem compartilhada (foto da OS e foto/assinatura de campo).
 * Tipo real pelos bytes iniciais — nunca confia no nome nem no MIME declarado.
 */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export function detectPhotoKind(buffer: Buffer): { mimetype: string; extension: string } | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimetype: 'image/jpeg', extension: 'jpg' };
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { mimetype: 'image/png', extension: 'png' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { mimetype: 'image/webp', extension: 'webp' };
  }
  return null;
}
