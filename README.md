# guitarpro-mcp

A local MCP server that lets Claude and other MCP clients help you write and polish music in Guitar Pro files.

Ask for a change in plain language, and only the bars you named are rewritten. Tone, effects, backing audio and every other bar stay as they were.

**Status:** early development. It runs from source and is not published yet.

## What you can ask

- "Read this song and tell me how it is built."
- "Turn the first four bars of the main groove into a breakdown. Guitar, bass and drums should lock together."
- "Keep the bassline in bars 9 to 16 and write a new guitar and drum part over it."
- "I liked the previous version better. Go back and only change the drums."

Open requests such as "make this more hardcore" get 2 or 3 concrete options first, because they can lead to very different music. Concrete requests are carried out right away.

## How it works

1. **Understand.** The server measures every section: length, pulse, density, rhythm, range, harmony and how the instruments lock together. The model puts this into words in a brief (`song.brief.md`), which is stored next to the song for later sessions. You can correct it. Nothing can be edited without one.
2. **Decide.** The model has to say why the direction is settled: your request was concrete, you picked an option, or you left the choice to it.
3. **Write and check.** Each edit states its intended effect, for example "the snare lands less often". The server measures the new bars. If they do something else, nothing is saved and the model has to correct them.

Every change is saved as a new file next to the original (`song-v2.gp`, `song-v3.gp`). Nothing is overwritten.

## Setup

Requires Node.js 22 or newer. Guitar Pro is only needed to open the result.

```sh
git clone https://github.com/developerlee79/guitarpro-mcp.git
cd guitarpro-mcp
npm ci
npm run build
```

Claude Code:

```sh
claude mcp add --scope user guitarpro -- node "$PWD/dist/cli.js"
```

Claude Desktop and other clients, with the absolute path of your checkout:

```json
{
  "mcpServers": {
    "guitarpro": {
      "command": "node",
      "args": ["/path/to/guitarpro-mcp/dist/cli.js"]
    }
  }
}
```

## Tools

| Tool | Purpose |
| --- | --- |
| `list_scores` | Find Guitar Pro files and saved versions in a folder |
| `inspect_score` | Tempo, key, sections, tracks, tunings and drum sounds |
| `analyze_song` | Measured facts for each section and instrument |
| `save_song_brief` | Store the model's understanding of the song next to it |
| `read_bars` | Exact notes of any tracks and bars, or the whole song |
| `replace_bars` | Replace bars on one or more tracks, check the intended effect and save a new version |
| `compare_scores` | Bars that differ between two versions |

## Limits

- Editing needs a Guitar Pro 7 or 8 file (`.gp`). Older formats can be read. Save them as `.gp` in Guitar Pro to edit them.
- Tracks and bars cannot be added yet. Tempo, time signatures, sections and lyrics cannot be changed yet.
- Only tabs and drums can be edited, not tracks without strings.
- The measurements say what the notes do, not whether they sound good. The model cannot hear the result. You can.

## Development

```sh
npm ci
npm run typecheck
npm test
```

The tests build their own scores. To also check songs of your own, point `GP_CORPUS` at a folder of `.gp` files. Every track is read and written back, and no note may change.

```sh
GP_CORPUS=~/Music/tabs npm test
```

Please do not commit real songs or recordings. `.gp` files can also contain file paths from the author's computer.

## License

[MIT](LICENSE). Scores are parsed and compiled with [alphaTab](https://github.com/CoderLine/alphaTab) (MPL-2.0).

Not affiliated with or endorsed by Arobas Music. Guitar Pro is a trademark of its owner.
