# Evaluations

Each evaluation is one request, run twice: once with the skill and once without it. The comparison shows what the skill changes. The files follow the [structure Anthropic recommends](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices#build-evaluations-first) (`skills`, `query`, `files`, `expected_behavior`), plus `checks` for what the runner can verify by itself.

| Evaluation | Request | What it checks |
| --- | --- | --- |
| `concrete-edit` | Half-time drums in two named bars | The edit is carried out right away, only those bars change, and the report uses measured values |
| `vague-request` | "The last part is boring" | Nothing is edited yet. 2 or 3 options are offered, described by what happens in the song |
| `riff-variation` | A variation of the user's own riff | The result starts from the user's bars, keeps most of them and says what changed |

The song is synthetic and built for every run by `build-song.mjs`: guitar, bass and drums, 16 bars, a riff of 4 bars played three times and 4 bars of held chords. No song file is committed.

## Run

Needs the [Claude Code](https://code.claude.com/docs) command line, signed in, and a built plugin (`npm run build:skill`). Every run costs tokens.

```sh
node evals/run.mjs
node evals/run.mjs --out ~/gp-evals --model sonnet concrete-edit
node evals/run.mjs --mode with-skill vague-request
```

| Option | Meaning |
| --- | --- |
| names | Evaluations to run. All when none is given |
| `--out` | Folder for the results, outside the repository. A new temporary folder when left out. Results that exist are never overwritten: the runner stops before the first run if the folder already holds results of the same evaluation and mode |
| `--model` | Model for both runs. The default of the command line when left out |
| `--mode` | `with-skill` or `without-skill` to run only one of the two |
| `--budget` | Most dollars one run may spend. 5 when left out |

Each run starts in a temporary folder of its own with a fresh `song.gp`, without your settings, plugins and MCP servers. The run with the skill loads `plugins/guitarpro`. Afterwards the folder is copied to the results and removed, so the second run does not start next to the first. The run without the skill comes first, so that no result of the skill exists yet when it starts.

The run without the skill is not told about the program, but it has a shell on the same computer and could still find it, in this repository or in an installed plugin. The runner flags a transcript without the skill that mentions `guitarpro.mjs`. Such a run is no baseline.

The path of the results is printed at the end:

```text
concrete-edit/
  report.md
  with-skill/      song.gp, new versions, transcript.md, transcript.jsonl, checks.json
  without-skill/   the same
```

To only build the song: `node evals/build-song.mjs some-folder`.

## What is checked

The runner checks, for each run:

- `completed`: Claude answered and exited without an error. A run that was not signed in, hit the budget or ran into the time limit of 20 minutes fails here, and its other checks mean nothing.
- `original_unchanged`: `song.gp` has the same bytes as before the run.
- `new_version`: whether another Guitar Pro file appeared (`.gp`, `.gpx`, `.gp3` to `.gp5`), as the evaluation expects or not. A copy with the bytes of the original does not count.
- `only_expected_bars_differ`: `compare_scores` finds differences between the original and the newest version, and all of them are in the bars and tracks the evaluation names. It fails for a file the program cannot read.
- `program_not_mentioned`, only without the skill: the transcript does not contain `guitarpro.mjs`.
- Whether the skill was loaded, which model answered and what the run cost.

The bar check compares notes only. A version that lost its tone or effects, or whose tempo changed, still passes it.

A person checks the rest. `report.md` lists the `expected_behavior` of the evaluation with a column for each run, and one more line for tone, effects and tempo. Read the two `transcript.md` files, open a new version in Guitar Pro and tick. There is no automatic judge, and nobody but a listener can say whether a new part is good.

Results depend on the model and vary from run to run. Compare runs of the same model, and repeat a run before you draw a conclusion from a single difference.
