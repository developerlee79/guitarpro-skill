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
| `replace_bars` | `edits`, `intent`, `allowBrokenLinks` (optional, only after the user agrees) |
| `compare_scores` | `before` and `after` instead of `path` |
| `list_scores` | `folder` instead of `path` |

`node scripts/guitarpro.mjs help replace_bars` explains a command and every field of its input.

**Never open, unpack, convert or write a Guitar Pro file any other way.** Other libraries drop the tone and effects, and they skip the checks that keep the notes right. If the program refuses something, correct the request or tell the user. Do not work around it.

## Files

Attached files are often in a read-only folder. Copy the song to a folder you can write to and work on the copy. If there is an output folder for the user, such as `/mnt/user-data/outputs`, use that one.

`replace_bars` never overwrites a song. It saves `song-v2.gp`, `song-v3.gp` and so on. Give the user the newest version to download after every edit. To undo, continue from an earlier version.

The brief is stored as `song.brief.md` next to the song. If the user attaches one, put it next to the copy of the song before you start. When a conversation ends with changes, offer the brief as well, so that the next one can start with it.

## Understand

Run `inspect_score`. If it shows no saved brief, run `analyze_song` and `read_bars` for the whole song, then write down what you learned with `save_song_brief`. Editing is refused without one. Be specific and cite bars.

If the file names no sections, say which bars you take for a verse or chorus and let the user correct you.

## Clarify

A request is open when it could lead to clearly different music: a genre or scene name, "heavier", "more interesting", "fix this part". Do not edit yet. Offer 2 or 3 different options and wait.

Describe each option by what happens in this song: pulse, density, who plays and who stops, register, length, and how it is set up. Names of scenes or bands are only a hint, because the same word covers many styles. Say which option fits this song best and why.

When a request is already concrete, do not ask. Just do it.

## Write

Stay with the key, register, tuning and techniques in the brief unless the user wants a break from them. A part is heard against what surrounds it, so compare with the bars before and after. Change instruments that depend on each other in one `replace_bars` call.

```bash
node scripts/guitarpro.mjs replace_bars <<'JSON'
{
  "path": "/path/to/song.gp",
  "edits": [
    { "track": 2, "from": 17, "bars": [":4 (0.6 2.5 2.4) r x.6 r", ":8 0.6{pm} 0.6{pm} r 0.6{pm} :2 r"] },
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

- `basis` says why the direction is settled: `request_is_concrete`, `user_chose_option` or `user_left_it_to_me`. If none is true, go back to Clarify.
- `expect` is the measurable core of the plan, compared with the same bars before. If it is not met, nothing is saved and you correct the notes. Measures: `snare_spacing`, `kick_rate`, and per track `hit_rate`, `silence`, `pitch`, `lowest_string`, `palm_mute`, `chords`, `hits_with_kick`. Changes: `up`, `down`, `same`.

### Notation

```text
Each entry of "bars" is one full bar in alphaTex notation:
  :8 0.6 0.6 3.6 r 0.6 0.6 5.6 3.6   eighth notes, fret.string, string 1 is the highest, r is a rest
  0.6.4 3.6.8 5.6.8 0.6.2   a duration after each note: 1, 2, 4, 8, 16, 32
  :4 (0.6 2.5 2.4) x.6 r r   a chord, then a muted hit
  0.6.4{d} 3.6.8 5.6.8{tu 3} 5.6.8{tu 3} 5.6.8{tu 3} 0.6.4   a dotted note, then a triplet
  :8 0.6{pm} 0.6{pm ac} 3.6{g} 5.6{lr} 5.6{v} 5.6{st} :4 7.6   palm mute, accent, ghost note, let ring, vibrato, staccato
  :4 5.5{h} 7.5 5.5{sl} 7.5   hammer-on or pull-off, slide. Both need a next note on the same string
  :2 5.6 5.6{t}   tie
  :2 7.3{b (0 4)} 5.6{ph 12}   bend in quarter tones (4 is a full step), pinch harmonic. Natural harmonic is nh
  :2 5.4{tp 3} (0.6 2.5){dy ff}   tremolo picking, dynamics from ppp to fff
  Drums use the sound names from inspect_score: :4 ("Kick (hit)" "Crash high (hit)") "Snare (hit)" r r
Use "" for an empty bar, or a list of two strings for two voices. Every bar must fill its time signature exactly.
```

## Report

Describe the result only with the values the program measured. Name the bars, what to listen for and the new file. You cannot hear it, so ask how it sounds. Measurements say what the notes do, not whether they are good.
