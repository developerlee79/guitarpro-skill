# guitarpro-mcp

A local MCP server that lets Claude and other MCP clients help you write and polish music in Guitar Pro files.

Ask for a change in plain language, and only the bars you named are rewritten. Tone, effects, backing audio and every other bar stay as they were.

**Status:** early development. Nothing is installable yet.

## Development

Requires Node.js 22 or newer.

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
