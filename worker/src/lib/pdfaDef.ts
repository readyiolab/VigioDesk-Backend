import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import os from 'os';

/**
 * Locate a usable sRGB / default RGB ICC profile for Ghostscript PDF/A.
 */
export function findRgbIccProfile(): string | null {
  const envPath = process.env.PDFA_ICC_PROFILE || process.env.GS_ICC_PROFILE;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates: string[] = [];

  if (process.platform === 'win32') {
    const programFiles = [
      process.env['ProgramFiles'] || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    ];
    for (const root of programFiles) {
      const gsRoot = path.join(root, 'gs');
      if (!fs.existsSync(gsRoot)) continue;
      try {
        for (const dir of fs.readdirSync(gsRoot)) {
          if (!dir.startsWith('gs')) continue;
          candidates.push(
            path.join(gsRoot, dir, 'iccprofiles', 'default_rgb.icc'),
            path.join(gsRoot, dir, 'Resource', 'Color', 'srgb.icc'),
            path.join(gsRoot, dir, 'lib', 'srgb.icc')
          );
        }
      } catch {
        /* ignore */
      }
    }
  } else {
    candidates.push(
      '/usr/share/ghostscript/iccprofiles/default_rgb.icc',
      '/usr/share/color/icc/ghostscript/default_rgb.icc',
      '/usr/share/color/icc/sRGB.icc',
      '/usr/share/color/icc/colord/sRGB.icc',
      '/usr/local/share/ghostscript/iccprofiles/default_rgb.icc'
    );
    // Versioned ghostscript paths
    try {
      const gsShare = '/usr/share/ghostscript';
      if (fs.existsSync(gsShare)) {
        for (const dir of fs.readdirSync(gsShare)) {
          candidates.push(
            path.join(gsShare, dir, 'iccprofiles', 'default_rgb.icc'),
            path.join(gsShare, dir, 'Resource', 'Color', 'srgb.icc')
          );
        }
      }
    } catch {
      /* ignore */
    }
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Write a temporary PDFA_def.ps that Ghostscript consumes before the input PDF.
 * Returns the path; caller must delete it.
 */
export function writePdfaDefPs(iccPath: string, title = 'Document'): string {
  // Ghostscript expects forward slashes in PostScript string paths.
  const icc = iccPath.replace(/\\/g, '/');
  const safeTitle = String(title).replace(/[()\\]/g, ' ');
  const body = `%!
% Auto-generated PDF/A definition for VigoDesk worker
[ /Title (${safeTitle}) /DOCINFO pdfmark

[ /_objdef {icc_PDFA} /type /stream /OBJ pdfmark
[ {icc_PDFA} << /N 3 >> /PUT pdfmark
[ {icc_PDFA} (${icc}) (r) file /PUT pdfmark

[ /Type /Catalog
  /OutputIntents [ <<
    /Type /OutputIntent
    /S /GTS_PDFA1
    /DestOutputProfile {icc_PDFA}
    /OutputConditionIdentifier (sRGB)
    /Info (sRGB IEC61966-2.1)
    /RegistryName (http://www.color.org)
  >> ]
  /PUT pdfmark
`;
  const out = path.join(os.tmpdir(), `pdfa_def_${crypto.randomUUID()}.ps`);
  fs.writeFileSync(out, body, 'utf8');
  return out;
}
