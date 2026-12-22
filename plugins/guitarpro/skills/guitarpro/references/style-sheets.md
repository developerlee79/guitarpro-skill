# Writing a style sheet

A style sheet says what a style consists of, so that parts can be written in it. The program knows no genres. You find out, you write the sheet, the user corrects it. It works for any style, scene, band or for the user's own way of writing.

## 1. Settle what is meant

A genre name usually covers several styles that a listener would never confuse. Name two to four of them, say in a few words what happens in each, and ask which one is meant, or write a sheet for each and let the user hear sketches. A band, a song or a decade is a better anchor than a genre.

## 2. Collect facts

In this order, as far as each is available:

1. **Real parts.** Run `study_reference` on songs of the style that the user has, one section at a time. Ask for one or two files if there are none. What is the same in several songs belongs to the style, what differs belongs to the song. With fewer than three songs the sheet describes those songs, so name it after them.
2. **The user's own songs**, if the sheet is about their way of writing.
3. **The web**, if you can search: interviews with the players, lessons, drum lessons, analyses, production articles. Search for what hands and feet do in named songs, not for moods. Genre overviews repeat cliches and are often wrong in detail, an analysis of three songs is worth more. Do not copy tabs.
4. **Your memory**, last. Mark every entry that rests only on it as general knowledge in `sources`, and tell the user.

## 3. Answer these questions before you write

1. What do kick, snare and cymbals play, and how often does the snare land? Does the pulse change between sections, perhaps under an unchanged riff? Take the tempo together with the snare: tempo databases often give double or half of what is felt.
2. Where do the accents of the part fall against the snare: with it, between it, ahead of it? Does the part double the kick or fill the gaps between kicks? What quieter hits lead up to an accent?
3. Which step is usually left empty? Where is the longest hole or the longest held note?
4. How long is the smallest unit that repeats: half a bar, one bar, two, four, or a length that does not fit the bar? Which note value does it live in, and what makes it busy: accents off the beat, early entries, stops?
5. What changes when it returns: the ending, the root, the register, the number of hits, the length, only the touch or the drums, nothing at all?
6. Which intervals does the line move by, and how often? Does it stay on one note, walk, leap? Is there one interval that always comes at the same place? That is often the fingerprint, more than a scale.
7. What sounds together: single notes, which two-note shapes, which chords, open strings?
8. What do the hands do: muting, ringing, sliding, bending, picking direction, changes of string?
9. Who plays the same as the part, and who plays against it?
10. How is the part set up, and how is it left?
11. What is different in the section before it, and where in the song does the part stand? A part is heard as a change from what came before. More movement is not the only way to lift a section, less movement works too.
12. Which two neighbours could it be confused with, and which single change turns it into each of them? Name something that can be counted on paper: roots per bar, share of silence, place of the snare, length of the group.
13. What would you write without thinking if somebody asked for this style, and which real songs contradict it?

"Unknown" is an allowed answer, an invented one is not. An answer that would also fit another style is not an answer yet. Check the doubtful ones as separate questions, without looking at what you already wrote.

## 4. Write the lists

`suggest_directions` draws one entry of every list at random. So:

- Every entry must go with every entry of the other lists. A form must not fix the number of chords, a playing technique must not forbid what a rhythm needs, a note movement must work as single notes and as the shapes you list.
- Entries of one list must lead to different music. If two would sound the same, one of them goes.
- Think of twice as many rhythms as you need, with unlikely ones among them, then keep the most different. Give them as grids you have counted. Vary where hits fall, how many there are, how long the cell is and whether beat 1 is struck. Compare the note with its grid step by step.
- Write movement as intervals above the root, never as keys or frets.
- Be concrete. "Heavy and dark" is nothing. "Root, flat 2 on the last hit of every second bar" is something.
- Write what one guitar can do. Add "if there is a second guitar" only as an extra.
- In `reflex` name the cliche and what to write in its place. Do not let a list deal that same cliche.
- `songs` (needed for `suggest_forms`) are whole songs: the order of their materials as letters, one per section of the whole song with intro and ending ("A B A B C B"), and in the note what each section does, how long it is and where the song turns. Take them from real songs: `study_reference` gives the form of a part, a song with marked sections gives the order. Give forms that really differ: where the slow part comes, whether there is a chorus, whether the song starts on its main riff, how it ends. Keep them abstract hints, not copies of one song. `feel` may add one word per section, `same`, `half` or `double`, for how fast the beat feels there. If a form is also in a neighbouring sheet, say what tells the two styles apart, or leave it out.

## 5. Read it as a whole

After `save_style_sheet`, deal a few directions and read each one as a player would. Correct contradictions, then save again. Show the user the two or three lines that matter most and ask what is wrong about them. Their correction outranks every source.

Sheets are files (`.style.json`). Offer them to the user together with the song, so that the next conversation can start with them. A folder can hold a whole collection.
