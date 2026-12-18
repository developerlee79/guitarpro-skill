import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { EditError } from './errors.js';

const SCORE_ENTRY = 'Content/score.gpif';
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024;
const ARCHIVE_DATE = new Date(1980, 0, 1);

export interface GpArchive {
  readonly entries: Readonly<Record<string, Uint8Array>>;
  readonly gpif: string;
}

export function openArchive(bytes: Uint8Array): GpArchive {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) {
    throw new EditError(
      'unsupported-file',
      'Only Guitar Pro 7 and 8 files (.gp) can be edited. Open older files in Guitar Pro and save them as .gp first.',
    );
  }
  const entries = unpack(bytes);
  const score = entries[SCORE_ENTRY];
  if (!score) {
    throw new EditError('unsupported-file', `The archive has no ${SCORE_ENTRY}, so it is not a Guitar Pro 7 or 8 file.`);
  }
  return { entries, gpif: strFromU8(score) };
}

function unpack(bytes: Uint8Array): Record<string, Uint8Array> {
  let unpackedBytes = 0;
  try {
    return unzipSync(bytes, {
      filter: ({ originalSize }) => {
        unpackedBytes += originalSize;
        if (unpackedBytes > MAX_UNPACKED_BYTES) throw new Error('its contents are too large');
        return true;
      },
    });
  } catch (cause) {
    throw new EditError('unsupported-file', `The file is damaged or cannot be unpacked: ${(cause as Error).message}`);
  }
}

export function saveArchive(archive: GpArchive): Uint8Array {
  return zipSync({ ...archive.entries, [SCORE_ENTRY]: strToU8(archive.gpif) }, { mtime: ARCHIVE_DATE });
}
