# guitarpro-skill

A skill that lets Claude understand, discuss and edit Guitar Pro files.

Attach a `.gp` file, say what you want, and get a new version back. Only the bars you talk about change. Tone, effects, backing audio and every other bar stay as they were.

**Status:** early development.

## What you can ask

- "Read this song and tell me how it is built."
- "The chorus is boring. What could we do?"
- "Make bars 77 to 84 half-time. Snare once every two bars, guitar and kick locked, lead and synth out."
- "Keep the bassline in bars 9 to 16 and write a new guitar and drum part over it."
- "This song has only a guitar. Add drums and a bass and write them under the first riff."
- "I liked the previous version better. Go back and only change the drums."

Open requests get 2 or 3 concrete options first, because they can lead to very different music. Concrete requests are carried out right away.

## Install

### Claude on the web, desktop and mobile

1. Turn on code execution and file creation in the Claude settings.
2. Open [Customize > Plugins](https://claude.ai/customize/plugins), choose **Add**, then **Add marketplace**, and enter `developerlee79/guitarpro-skill`.
3. Add the **guitarpro** plugin.
4. Start a chat, attach a song and ask.

New versions arrive from the repository. Choose **Check for updates**, or turn on **Sync automatically** for the marketplace. The plugin is then also available in Claude Code when you sign in with the same account.

To install without GitHub, download the repository, zip the folder `plugins/guitarpro` and upload it with **Add > Upload plugin**.

### Claude Code

```text
/plugin marketplace add developerlee79/guitarpro-skill
/plugin install guitarpro@guitarpro-skill
```

Since Claude Code 2.1.275 one command does both:

```text
/plugin install guitarpro --marketplace developerlee79/guitarpro-skill
```

### As an MCP server

The same commands are available to other MCP clients. The server works on files on your computer.

```json
{
  "mcpServers": {
    "guitarpro": {
      "command": "node",
      "args": ["/path/to/guitarpro-skill/dist/mcp.js"]
    }
  }
}
```

## How it works

Claude cannot read Guitar Pro files by itself. The skill brings a program that turns them into a short text notation, measures them, checks new bars and writes them into a new version of the file.

1. **Understand.** The program measures every section: length, pulse, density, rhythm, range, harmony and how the instruments lock together. Claude puts this into words in a brief (`song.brief.md`), which you can correct. The program refuses to edit a song without one.
2. **Decide.** Claude has to say why the direction is settled: your request was concrete, you picked an option, or you left the choice to it.
3. **Write and check.** Each edit states its intended effect, for example "the snare lands less often". The program measures the new bars. If they do not have the stated effect, nothing is saved and Claude has to correct them.

With the skill, Claude works by default with the riffs you wrote: it varies them, extends them and arranges the other instruments around them. It writes a new riff only when you ask for one or the song is still empty.

For new parts there is a step before writing. Left alone, a language model writes nearly the same riff for every song. The program therefore deals a few directions from a style sheet, drawn at random, and Claude sketches or describes them for you to choose from. A sketch that is nearly the same as another one is refused, and each answer says how far the part follows the rhythm of its direction.

For a whole song Claude first saves a plan (`song.plan.json`) of its sections and what returns. If the song already has your riffs, the plan is built from them. For a new song it follows a form dealt at random from the style sheet, because left alone Claude gives every song nearly the same form. The program checks the plan, copies repeats instead of letting Claude write them again, and reports how much of each variation still matches its original. It also measures the written sections against the plan: where the note density moves against the planned energy, and what changes at each section start.

Every change is saved as a new file (`song-v2.gp`, `song-v3.gp`). Nothing is overwritten.

| Command | Purpose |
| --- | --- |
| `inspect_score` | Tempo, key, sections, tracks, tunings and drum sounds |
| `analyze_song` | Measured facts for each section and instrument |
| `save_song_brief` | Store the understanding of the song next to it |
| `suggest_forms` | Contrasting whole-song forms from style sheets |
| `save_song_plan` | Plan the sections of a song: length, material, repeat or variation, energy, who plays, transitions |
| `repeat_sections` | Copy repeats and variations from where their material first appears |
| `read_bars` | Exact notes of any tracks and bars, or the whole song |
| `study_reference` | How a real part is built: form, accents, steps, shapes, techniques, beats |
| `save_style_sheet` | Describe a style in a file, checked for variety |
| `suggest_directions` | Contrasting directions for a new part from style sheets |
| `replace_bars` | Replace bars on one or more tracks, check the intended effect and save a new version |
| `set_tempo` | Set the tempo at the start of bars |
| `add_track` | Add empty drum, bass or guitar tracks to write into |
| `set_time_signature` | Give bars another time signature, with rests added at their end or notes past it removed |
| `compare_scores` | Bars that differ between two versions |
| `list_scores` | Guitar Pro files and saved versions in a folder |

## Styles

The program knows no genres, so it works for any. What a style consists of is written in a style sheet: rhythm grids, interval movement, forms, playing, drums, turns and the cliche to avoid. Claude writes it for the style you ask for, from songs you give it, from the web or from what it knows, and says which. You correct it like a brief.

The program checks that the entries really differ, combines them at random and holds new parts to the result. Sheets are small files (`.style.json`) that you can keep, edit, share and reuse. Put them next to the song or name a folder.

`study_reference` measures how a real part is built: which bars return and how they change, accents, steps, shapes, techniques and the beats under it. With it a sheet can also describe your own way of writing.

## Limits

- Editing needs a Guitar Pro 7 or 8 file (`.gp`). Older formats can be read. Save them as `.gp` in Guitar Pro to edit them.
- Bars cannot be added yet. Sections and lyrics cannot be changed yet. The tempo and time signatures can be set, except in songs synchronised with an audio recording.
- Only tabs and drums can be edited, not tracks without strings.
- Drum, bass and guitar tracks can be added. They start with a plain MIDI sound, so choose their sound in Guitar Pro. Tracks cannot be removed.
- The measurements say what the notes do, not whether they sound good. Claude cannot hear the result. You can.
- In a skill, Claude is told to use only this program, but nothing can force it to. The MCP server is stricter in clients without shell or file tools, because there it offers the only way to a file.

## Development

Requires Node.js 22 or newer. The finished skill runs on Node.js 20 or newer.

```sh
npm ci
npm run build:skill
npm test
```

`npm run build:skill` writes the plugin to `plugins/guitarpro`. Commit it together with your change. CI fails when it is out of date.

The tests build their own scores. To also check songs of your own, point `GP_CORPUS` at a folder of `.gp` files. Every track is read and written back, and no note may change.

```sh
GP_CORPUS=~/Music/tabs npm test
```

`evals/` holds requests that are run once with the skill and once without it, to see what the skill changes. They call Claude and are not part of `npm test`. See [evals/README.md](evals/README.md).

Please do not commit real songs or recordings. `.gp` files can also contain file paths from the author's computer.

## License

[MIT](LICENSE). Scores are parsed and compiled with [alphaTab](https://github.com/CoderLine/alphaTab) (MPL-2.0).

Not affiliated with or endorsed by Arobas Music or Anthropic. Guitar Pro is a trademark of its owner.
