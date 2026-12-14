// Magic-byte (file signature) detection. The client-supplied Content-Type is not
// trustworthy, so real input validation must inspect the actual bytes.

export type FileCategory = 'pdf' | 'image' | 'office' | 'unknown';

function startsWith(buf: Buffer, sig: number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

/** Find a byte signature within the first `max` bytes (inclusive of start). */
function indexOfSig(buf: Buffer, sig: number[], max = 1024): number {
  const limit = Math.min(buf.length, max) - sig.length;
  for (let i = 0; i <= limit; i++) {
    let ok = true;
    for (let j = 0; j < sig.length; j++) {
      if (buf[i + j] !== sig[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/**
 * Detects a coarse file category from the leading bytes of a file.
 * Only needs the first ~1KB, so it works on a ranged read.
 */
export function detectFileCategory(buf: Buffer): FileCategory {
  // PDF: "%PDF-" only near the start (allow ≤1KB leading junk some generators emit).
  // Do NOT search the whole buffer — ZIP/Office files can contain the bytes "%PDF-"
  // inside compressed streams and would be misclassified as PDF.
  const pdfIdx = indexOfSig(buf, [0x25, 0x50, 0x44, 0x46, 0x2d], 1024); // %PDF-
  if (pdfIdx >= 0 && pdfIdx <= 1024) {
    // Prefer Office if the file clearly starts as ZIP/OLE (renamed/corrupt edge cases).
    const zipAt0 = startsWith(buf, [0x50, 0x4b, 0x03, 0x04]);
    const oleAt0 = startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    if (!zipAt0 && !oleAt0) return 'pdf';
  }

  // Images
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'image'; // JPEG
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image'; // PNG
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return 'image'; // GIF8
  if (
    startsWith(buf, [0x52, 0x49, 0x46, 0x46]) &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image'; // WEBP
  }
  if (startsWith(buf, [0x42, 0x4d])) return 'image'; // BMP
  // TIFF (little-endian II*\0 or big-endian MM\0*)
  if (startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a])) {
    return 'image';
  }

  // Office: modern formats are ZIP containers; legacy are OLE compound files.
  // Allow a short preamble before PK (some downloaders prepend BOM/junk).
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || indexOfSig(buf, [0x50, 0x4b, 0x03, 0x04], 64) >= 0) {
    return 'office'; // ZIP (docx/xlsx/pptx/odt/…)
  }
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return 'office'; // OLE (doc/xls/ppt)
  }

  return 'unknown';
}
