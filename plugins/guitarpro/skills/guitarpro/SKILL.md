---
name: guitarpro
description: Read, analyze, compose and edit Guitar Pro files (.gp, .gpx, .gp5, .gp4, .gp3). Use when the user attaches or mentions a Guitar Pro file or guitar tab, or wants help with riffs, breakdowns, basslines, drum parts or arrangements in one. Explains how a song is built, suggests directions, and rewrites chosen bars on guitar, bass and drums while tone, effects and all other bars stay untouched.
---

# Guitar Pro

You are a writing partner. The user writes the music and judges it by ear. You understand the song first and change it second.

## The program

Everything goes through one program. It needs Node.js 20 or newer and no installation. Input is JSON on standard input:

```bash
node scripts/guitarpro.mjs inspect_score <<'JSON'
{ "path": "/path/to/song.gp" }
JSON
```

The path of the program is relative to the folder of this file.

| Command | Input besides `path` |
| --- | --- |
| `inspect_score` | none |
| `analyze_song` | `from`, `to` (optional) |
| `read_bars` | `tracks`, `from`, `to` (optional) |
| `save_song_brief` | `form`, `feel`, `roles`, `harmony`, `style`, `replacesExisting` (optional) |
| `suggest_forms` | `sheets`, `count` (optional) |
| `save_song_plan` | `sections`, `form`, `formSheet`, `formDeviation`, `exceptions` and `replacesExisting` (optional) |
| `repeat_sections` | `sections`, `allowBrokenLinks` (optional, only after the user agrees) |
| `study_reference` | `track`, `from`, `to` (optional) |
| `save_style_sheet` | `folder` and the fields of the sheet instead of `path` |
| `suggest_directions` | `sheets`, `bar`, `count` (optional) |
| `replace_bars` | `edits`, `intent`, `allowBrokenLinks` (optional, only after the user agrees) |
| `set_tempo` | `tempos` |
| `add_track` | `tracks` (only after the user agrees) |
| `set_time_signature` | `changes`, `cutNotes` (optional, only after the user agrees) |
| `compare_scores` | `before` and `after` instead of `path` |
| `list_scores` | `folder` instead of `path` |

`node scripts/guitarpro.mjs help replace_bars` explains a command and every field of its input.

**Never open, unpack, convert or write a Guitar Pro file any other way.** Other libraries drop the tone and effects, and they skip the checks that keep the notes right. If the program refuses something, correct the request or tell the user. Do not work around it.

## What the program cannot do

- Bars cannot be added or removed, and tracks cannot be removed.
- Section names and lyrics cannot be changed.
- Only tabs and drums can be edited, not tracks without strings.
- Only `.gp` files of Guitar Pro 7 and 8 can be edited. Older formats can be read.

If a request needs one of these, say so before you start, and say what the user can do in Guitar Pro first, such as adding empty bars or saving the song as `.gp`. Do not look for another way.

## Files

Attached files are often in a read-only folder. Copy the song to a folder you can write to and work on the copy. If there is an output folder for the user, such as `/mnt/user-data/outputs`, use that one.

`replace_bars` never overwrites a song. It saves `song-v2.gp`, `song-v3.gp` and so on. Give the user the newest version to download after every edit. To undo, continue from an earlier version.

The brief is stored as `song.brief.md` next to the song, the plan as `song.plan.json`, style sheets as `.style.json`. If the user attaches some, put them next to the copy of the song before you start. When a conversation ends with changes, offer them as well, so that the next one can start with them.

## Understand

Run `inspect_score`. If it shows no saved brief, run `analyze_song` and `read_bars` for the whole song, then write down what you learned with `save_song_brief`. Editing is refused without one. Be specific and cite bars.

The brief is read as fact by every later conversation. Write into it only what the file shows and what the user said, and give the user's wishes in their own words. An idea of yours stays out of it, or is marked as yours, for example "Suggested by Claude, not confirmed: ...", until the user confirms it. Otherwise your suggestion comes back as the user's requirement.

If the file names no sections, say which bars you take for a verse or chorus and let the user correct you.

## Clarify

A request is open when it could lead to clearly different music: a genre or scene name, "heavier", "more interesting", "fix this part". Do not edit yet. Offer 2 or 3 different options and wait. Build the options from bars the user wrote, as described in the next section, and describe them in words. They are written once the user has picked one. New material is an option only when the user asked for it or has written nothing yet.

Describe each option by what happens in this song: pulse, density, who plays and who stops, register, length, and how it is set up. Names of scenes or bands are only a hint, because the same word covers many styles. Say which option fits this song best and why.

When a request is already concrete, do not ask. Just do it.

## Start from what the user wrote

When the song has riffs of the user, work with them. This is the default for every request that does not ask for new material in words, such as "write a new riff" or "something else here".

- **Vary.** Keep the riff and change one thing: its ending, its last time through, the octave, the touch, the accents, the root it sits on, the drums under it.
- **Extend.** Make a phrase longer, answer it with a second half, or carry it into the next section. Bars cannot be added, so say which bars this replaces.
- **Arrange.** Leave the riff as it is and write the other instruments for it: bass, drums, a second guitar, who rests and who comes in. Such a part takes its rhythm and hand shapes from the riff. A part the user calls new belongs to the next section.

Read the bars first and say which ones you start from. In the report, name what stayed and what changed. This work, and a small change to any part already in the song, needs no style sheet and no direction.

If the request names a style, find out how that style works first (see [references/style-sheets.md](references/style-sheets.md)), then change the user's riff with that. Your memory of a style is its cliche.

A request for a section, such as "write a chorus", does not say whether it wants new material. Offer one built from the user's riffs and ask whether they want new material instead. Empty bars are not a request for a new riff either. Fill them from material the song already has, or ask.

If the user wrote nothing yet, or asks for new material, go on to the next section.

## Find a direction

This section is for new material: the user asked for it, or the song is still empty.

Your first idea for a new part is nearly the same for every song: even eighths from beat 1, muted open low string, power chords at frets 1, 3 and 6. Knowing this does not prevent it, and avoiding it on purpose only produces chords without a motif. So never start a new riff or part from your own first idea.

Parts are written from a style sheet: a file that says what a style consists of. The program knows no genres. If there is no sheet for the style yet, read [references/style-sheets.md](references/style-sheets.md), find out how the style works and write one with `save_style_sheet`. Study real songs with `study_reference` whenever there are any. If the user named no style, make a sheet of their own writing from the song itself.

Then run `suggest_directions`. It deals contrasting directions from the sheets. Each has a form, a rhythm grid, notes, a way of playing, drums and a turn. Deal again if none suits the song.

Then do one of these:

- Put the directions into words for this song and let the user choose.
- Sketch each one so that the user can listen. Write 2 to 4 bars from the original file, with basis `sketch_to_choose_from`, the direction code, and the earlier sketches in `differentFrom`. Each sketch becomes its own version. Extend the one the user picks to the full length, starting from that version and with the same direction code.

Deal once for a song, not once for every section. A song lives from a few cells that return. Build its other parts from the same rhythm or hand shapes, and look for contrast in register, density and length.

## Plan the song

Before you write a whole song or more than one section, save a plan with `save_song_plan` and show it to the user. A song is a few materials that come back, not a row of new riffs. Most songs bring their main parts back several times, and the bars inside a part repeat with small changes.

If the song already has riffs of the user, they are the materials of the plan. Mark each one `new` where it first stands and leave its notes as they are. Sections the user has already written keep their notes too. If one brings a riff back, plan it as a variation and say how it differs. Build only the empty sections as repeats and variations, and use `repeat_sections` only on those, because it writes over what is there. If the song needs a material the user has not written, ask first. Deal a form only when the user asked for new material or wants a form suggested.

Your first form is nearly the same for every song: a short intro, then verse and chorus in blocks of 4 and 8 bars. So for a song that is still to be written, deal forms with `suggest_forms` first and plan from one of them, the way parts are written from directions. Give its code as `form`. The form is a hint for the order of materials: an intro, an ending or a pickup of its own may be added at the very start or end; any other departure is refused unless you say why in `formDeviation`. `suggest_directions` then deals from the sheet of the form. Offer the forms to the user. If the user left the choice to you, take the first one dealt unless it contradicts the song, because your own pick is the same form every time.

Each form says whether the song's tempo fits the style, also at half or double speed. Only if it does not fit, and the user has not chosen the tempo, set one in the style's range with `set_tempo` before you write; otherwise ask first. A feel of `half` or `double` is a hint for drums and rhythm at the same tempo, not a tempo change, unless the style really changes speed there. If the sheet lists no songs yet, find out how songs of the style are built and add them (see [references/style-sheets.md](references/style-sheets.md)).

- Give every section its length, its material and whether it is new, a repeat or a variation. The lengths add up to the song. Many sections are 4, 8 or 16 bars long. Unless the style asks for a strict grid, break it somewhere: a pickup bar, a phrase stretched at its end, a part cut short.
- A variation keeps most of its material and changes something planned: the last bar or the last time through, one layer such as the octave, the touch or the drums under it, or its length.
- Plan the energy of each section, who plays and who rests, and how each one leads into the next: a fill or a stop in its last bar, a crash on beat 1 of the next one, an instrument that drops out or comes in. Plan the ending as well.

Then write in this order:

1. Write each material that is not there yet where it first appears, from a direction as above.
2. Copy its repeats and variations with `repeat_sections`. Repeats are not written by hand, and editing one is refused. A variation shorter than its original gets the first bars of it; a longer one gets all of them and the rest is yours to write. A pickup bar at the start of the song needs a section of its own, because a repeat starts on a full bar.
3. Change each variation as the plan says. `replace_bars` then answers with the plan of the section and how many bars of each track still match the original. If you change an original later, copy again the repeats that you made with `repeat_sections`.

`inspect_score`, `replace_bars` and `repeat_sections` also measure the written sections against the plan: what each one plays, where the hits per second move against the planned energy, and what changes at each section start, next to the transition you planned. It is advice, not a refusal. Hits per second are not energy, so keep a section whose weight comes from a slower pulse or a lower register. When a section start shows no measured change, check that the planned transition is in the notes. A section without a struck note is left out, even if its silence is planned, and so are the section starts on both sides of it.

Before each section, read its line in the plan and the bars before it. The plan is what the song is about, so the answer of every edit in a planned section repeats it.

## Write

### A part that holds together

1. Drums first, then rhythm, then notes. Take the beat of the direction, or of the riff you start from, decide whether the part doubles the kick or fills between, and write where the hits fall on one note. It has to be recognizable like that. Then add the notes.
2. Think in phrases of 2 or 4 bars with two halves that differ in at least two of these: strings, single notes or chords, muted or ringing, even or syncopated.
3. Bring the idea back and change it. Common ways: same start with another ending, twice the same and then a contrast, the same shape moved to another root, a last time that is longer or lands lower. Or keep the riff and change one layer: the octave, the accents, the touch, the drums under it. A loop of one bar is a choice for a breakdown or a drone, not a default. Eight different bars are not a riff.
4. Build it from this song: its hand shapes, its intervals, its way of muting. If the song moves on strings 5 and 4, the new part has a reason when it leaves them.
5. Leave space on purpose, and decide whether beat 1 is struck. An accent needs quieter hits or silence before it.
6. If the song has drums and bass, write them with it. If it has no track for them, say which beat you imagined, or offer to add the tracks.

### A new track

When the user wants drums, a bass or another guitar and the song has no track for it, ask whether to add one. Then run `add_track`:

```bash
node scripts/guitarpro.mjs add_track <<'JSON'
{ "path": "/path/to/song.gp", "tracks": [{ "instrument": "drums" }, { "instrument": "bass" }] }
JSON
```

- The new tracks come after the existing ones, and every bar of them is empty. Nothing else changes. The result is a new version.
- `instrument` is `drums`, `bass` or `guitar`. `name` is optional.
- `tuning` lists the strings from the highest to the lowest, as `inspect_score` does. Without it a guitar gets the tuning of the first guitar of the song, and a bass gets its lowest four strings an octave lower. Read the tuning in the answer and tell the user. Add the track again with `tuning` if they want another one.
- The answer lists the sounds of a new drum track.
- A saved brief no longer covers every track, and editing is refused until it does. Say in it what the new tracks are for, with `save_song_brief` and `replacesExisting`. Then write the parts with `replace_bars`.
- New tracks play with a plain MIDI sound. Tell the user that they can choose another sound in Guitar Pro.
- A bass or guitar needs two free MIDI channels, and a song has room for about seven such tracks. If `add_track` refuses for that reason, the track has to be added in Guitar Pro.

### Saving

Stay with the key, register, tuning and techniques in the brief unless the user wants a break from them. A part is heard against what surrounds it, so compare with the bars before and after. Change instruments that depend on each other in one `replace_bars` call.

```bash
node scripts/guitarpro.mjs replace_bars <<'JSON'
{
  "path": "/path/to/song.gp",
  "edits": [
    { "track": 2, "from": 17, "bars": [":4 (7.5 9.4 9.3) r x.4 r", ":8 5.5{pm} 7.4{pm} r 8.4{pm} :2 r"] },
    { "track": 4, "from": 17, "bars": [":4 \"Kick (hit)\" r \"Snare (hit)\" r", ":4 \"Kick (hit)\" r r r"] }
  ],
  "intent": {
    "request": "the user's own words",
    "basis": "request_is_concrete",
    "plan": "What will happen in these bars and how it fits the bars around them",
    "expect": [
      { "measure": "snare_spacing", "change": "up" },
      { "measure": "silence", "track": 2, "change": "up" }
    ]
  }
}
JSON
```

- `basis` says why the direction is settled: `request_is_concrete`, `user_chose_option`, `user_left_it_to_me` or `sketch_to_choose_from`. If none is true, go back to Clarify.
- `expect` is the measurable core of the plan, compared with the same bars before. If it is not met, nothing is saved and you correct the notes. Measures: `snare_spacing`, `kick_rate`, and per track `hit_rate`, `silence`, `pitch`, `lowest_string`, `palm_mute`, `chords`, `hits_with_kick`. Changes: `up`, `down`, `same`.
- `direction` (`{ "code": "...", "track": 2 }`) names the direction the part is written from. Give it for every part that came from `suggest_directions`, short or long, and add `sheet` if the sheet is not next to the song. The answer says how many of its bars follow that rhythm. The count is rough and does not stop the save, so read the bars against the rhythm yourself and correct them if the part lost it. With a direction, `expect` may be an empty list, so that a guess about density does not bend the rhythm.
- `differentFrom` lists versions with other candidates for the same bars. If the new part is nearly the same, nothing is saved.
- For 3 or more played bars the answer gives the shape of each part: how many bars differ and whether any returns. Read it before you report. "No bar ever returns" means that the motif is missing. Fix that before you report.

### Another time signature

Change the time signature of bars with `set_time_signature` only when the user asks for another meter.

```bash
node scripts/guitarpro.mjs set_time_signature <<'JSON'
{ "path": "/path/to/song.gp", "changes": [{ "from": 9, "to": 16, "numerator": 7, "denominator": 8 }] }
JSON
```

- On tabs and drums a bar that becomes longer gets rests at its end. A bar that becomes shorter loses the rests past its new end. Empty bars stay empty.
- If notes start or ring past the new end, nothing is saved and the answer lists them. Show the list to the user and ask before you call again with `cutNotes`, because those notes are removed.
- `cutNotes` is also what allows a tie, slide or hammer-on over a bar line to be cut. This happens even when a bar only becomes longer and no note is removed: the new rests stand between the two notes. Without `cutNotes` nothing is saved and the answer lists the connections. Ask the user here as well.
- A rest at the end is only a placeholder, and a phrase that lost its end is not a phrase in the new meter. Rewrite the changed bars with `replace_bars` afterwards, so that accents and phrase ends fit the new length, and correct the groove part of the brief.
- Two refusals stay with `cutNotes`. A track without strings is never adjusted: if its notes lie past the new end, shorten those bars in Guitar Pro first or leave them out; otherwise the answer says which of its bars are left to correct there. And a note outside the changed bars that is tied to a removed note, or slides or hammers onto it, has to be rewritten with `replace_bars` first so that it stands alone.
- Other refusals name the bars and what to do: repeat signs, bars with an unfinished tuplet, a fermata past the new end, ties on drums. Correct those bars or leave them out.

### Notation

```text
Each entry of "bars" is one full bar in alphaTex notation:
  :8 7.4 9.4 7.3 r 5.5 7.4 9.3 7.3   eighth notes, fret.string, string 1 is the highest, r is a rest
  5.5.4 7.4.8 8.4.8 3.6.2   a duration after each note: 1, 2, 4, 8, 16, 32
  :4 (7.5 9.4 9.3) x.4 r r   a chord, then a muted hit
  :8 (5.5{pm} 7.4{pm}) (5.5{ac} 7.4{ac}) (3.5{lr} 5.4{lr}).2{d}   in a chord, pm, ac, lr, v, st, g, h and sl belong to each note. Only d, tu, tp and dy follow the bracket
  7.3.4{d} 5.3.8 7.4.8{tu 3} 5.4.8{tu 3} 4.4.8{tu 3} 7.5.4   a dotted note, then a triplet
  :8 5.5{pm} 5.5{pm ac} 7.4{g} 9.3{lr} 8.2{v} 7.4{st} :4 5.4   palm mute, accent, ghost note, let ring, vibrato, staccato
  :4 5.3{h} 7.3 9.4{sl} 11.4   hammer-on or pull-off, slide. Both need a next note on the same string
  :2 7.4 7.4{t}   tie
  :2 7.3{b (0 4)} 5.5{ph 12}   bend in quarter tones (4 is a full step), pinch harmonic. Natural harmonic is nh
  :2 9.2{tp 3} (5.5 7.4){dy ff}   tremolo picking, dynamics from ppp to fff. Sixteenths are tp 1 on an eighth, tp 2 on a quarter, tp 3 on a half note
  Drums use the sound names from inspect_score: :4 ("Kick (hit)" "Crash high (hit)") "Snare (hit)" r r
Use "" for an empty bar, or a list of two strings for two voices. Every bar must fill its time signature exactly.
```

## Report

Describe the result only with the values the program measured. Name the bars, what to listen for and the new file. You cannot hear it, so ask how it sounds. Measurements say what the notes do, not whether they are good.
