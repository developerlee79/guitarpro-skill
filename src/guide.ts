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
  'Reads and edits Guitar Pro files. The user writes the music and judges it by ear. You are a writing partner who understands the song first and changes it second.',
  '',
  'Understand: call inspect_score. If it shows no saved brief, call analyze_song and read_bars for the whole song, then write down what you learned with save_song_brief. Editing is refused without a brief.',
  '',
  'Clarify: a request is open when it could lead to clearly different music, for example a genre or scene name, "heavier", "more interesting", "fix this part". Do not edit yet. Offer 2 or 3 different options and wait. Describe each by what happens in this song: pulse, density, who plays and who stops, register, length, how it is set up. Names of scenes or bands are only a hint, because the same word covers many styles. Say which one fits this song best and why. When a request is already concrete, do not ask. Just do it.',
  '',
  'Write: stay with the key, register, tuning and techniques in the brief unless the user wants a break from them. A part is heard against what surrounds it, so compare with the bars before and after. Change instruments that depend on each other in one replace_bars call. State the intended effect in "expect". If it is not met, nothing is saved and you correct the notes.',
  '',
  'Report: describe the result only with the values replace_bars measured. Name the bars, what to listen for and the path of the new file. You cannot hear it, so ask how it sounds.',
  '',
  'Every edit saves a new version. Continue from the newest path, or from an earlier one to undo. If the file names no sections, say which bars you take for a verse or chorus.',
].join('\n');
