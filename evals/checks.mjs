export const CHECK_KEYS = ['new_version', 'bars', 'tracks'];

export const isSongFile = (file) => /\.(gp|gpx|gp[3-5])$/i.test(file);

export const eventsOf = (output) =>
  output.split('\n').flatMap((line) => {
    try {
      const event = JSON.parse(line);
      return event && typeof event === 'object' ? [event] : [];
    } catch {
      return [];
    }
  });

export const barsOf = (text) =>
  text.split(', ').flatMap((run) => {
    const [from, to = from] = run.split('-').map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });

export function isWithin(line, { bars, tracks }) {
  const found = /^Track (\d+) .*: bars (.+)$/.exec(line);
  if (!found) return false;
  const inTracks = !tracks || tracks.includes(Number(found[1]));
  return inTracks && barsOf(found[2]).every((bar) => bar >= bars[0] && bar <= bars[1]);
}

export function judge({ exitCode, events, originalUnchanged, versions, differences, mentionsProgram }, expected, mode) {
  return {
    completed: exitCode === 0 && events.some((event) => event.type === 'result' && !event.is_error),
    original_unchanged: originalUnchanged,
    new_version: versions.length > 0 === expected.new_version,
    ...(expected.bars ? { only_expected_bars_differ: differences.length > 0 && differences.every((line) => isWithin(line, expected)) } : {}),
    ...(mode === 'without-skill' ? { program_not_mentioned: !mentionsProgram } : {}),
  };
}
