export const NOTATION_EXAMPLES: readonly (readonly [string, string])[] = [
  [':8 0.6 0.6 3.6 r 0.6 0.6 5.6 3.6', 'eighth notes, fret.string, string 1 is the highest, r is a rest'],
  ['0.6.4 3.6.8 5.6.8 0.6.2', 'a duration after each note: 1, 2, 4, 8, 16, 32'],
  [':4 (0.6 2.5 2.4) x.6 r r', 'a chord, then a muted hit'],
  ['0.6.4{d} 3.6.8 5.6.8{tu 3} 5.6.8{tu 3} 5.6.8{tu 3} 0.6.4', 'a dotted note, then a triplet'],
  [':8 0.6{pm} 0.6{pm ac} 3.6{g} 5.6{lr} 5.6{v} 5.6{st} :4 7.6', 'palm mute, accent, ghost note, let ring, vibrato, staccato'],
  [':4 5.5{h} 7.5 5.5{sl} 7.5', 'hammer-on or pull-off, slide. Both need a next note on the same string'],
  [':2 5.6 5.6{t}', 'tie'],
  [':2 7.3{b (0 4)} 5.6{ph 12}', 'bend in quarter tones (4 is a full step), pinch harmonic. Natural harmonic is nh'],
  [':2 5.4{tp 3} (0.6 2.5){dy ff}', 'tremolo picking, dynamics from ppp to fff'],
];

export const NOTATION_GUIDE = [
  'Each entry of "bars" is one full bar in alphaTex notation:',
  ...NOTATION_EXAMPLES.map(([notation, meaning]) => `  ${notation}   ${meaning}`),
  '  Drums use the sound names from inspect_score: :4 ("Kick (hit)" "Crash high (hit)") "Snare (hit)" r r',
  'Use "" for an empty bar, or a list of two strings for two voices. Every bar must fill its time signature exactly.',
].join('\n');

export const INSTRUCTIONS = [
  'Reads and edits Guitar Pro files. The user writes music in Guitar Pro and judges the result by ear, so act as a writing partner.',
  '1. Call inspect_score first. It shows tracks, tunings, sections and the sounds of each drum kit.',
  '2. Read the bars around the passage on all relevant tracks with read_bars before changing anything. Match the key, the rhythm and the techniques already used.',
  '3. When guitar, bass and drums depend on each other, change them together in one replace_bars call.',
  '4. replace_bars never overwrites a file. It saves the next version and returns its path. Continue from that path. To undo, continue from an earlier version.',
  '5. If notation is rejected, fix the reported bar and column and try again.',
  '6. If the file has no section names, say which bars you take for a verse or chorus and let the user correct you.',
  '7. Tell the user which bars changed, what to listen for, and the path of the new file. You cannot hear the music, so ask how it sounds.',
].join('\n');
