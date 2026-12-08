# Stepover design system: Night Match, older skin

The look of the React Native app. Source of truth for values: the ten final screens and three parts sheets of the Night Match round (`publish-final/*.dc.html`, 390 x 844 artboards). Where this file and those screens disagree, the screens win; tell the owner.

All sizes are points at the 390 x 844 design frame. Section 6 says what flexes on other phones (402 x 874 is the main target).

---

## 1. What this is

- **Audience**: football fans aged 15 to 30, on iPhone. A game, not a utility.
- **Reference world**: EA FC, Ultimate Team cards, matchday broadcast graphics. Dark, sharp, athletic, confident.
- **The idea**: the owner's floodlit stadium is the screen; the interface is the broadcast laid over it. Dark steel plates with thin coloured edges, slanted condensed capitals, big numerals, one loud green action.

| Do | Do not (childish) | Do not (flat and dull) |
|---|---|---|
| Barlow Condensed italic capitals for titles, numerals, buttons, chips | Rounded or chunky cartoon display faces | Numerals small or in the text face |
| One dark answer tile; colour only for correct or wrong | Colour-coded, candy-coloured tiles | Grey boxes without a meaning-colour edge |
| 1.5px edges; the colour lives in the numeral and the art | 2 to 3px coloured frames | Removing the art icon beside a number |
| A 2 to 3px ledge on things you can press, nothing else | A ledge on everything, ledges over 3px | Taking the ledge off a pressable part |
| Corners 5 to 16 | Bubbly corners over 16 | Dropping the reward and loss motion |
| Rendered art for game ideas (flaming ball, steel star, glove) | Toy stickers, vector flames and stars | A quiet main button: it keeps fill, ledge, glow, breathing |

## 2. The owner's rules

1. "they are not playful at all. we are building a mobile game" (rejecting the calm Apple-store look). The stadium, the art, big numerals, a loud main action, reward and loss moments and motion all stay.
2. "dont you think the ui is too much childish? the target group will be probably 15-30 years old", then, shown the older skin: "ok go wirh older version". The older skin is the only skin.
3. **No empty band on a multiple-choice screen.** "there is a big space almost half the screen on the bottom. there will be no keyboard since its multiple choice so it could be extended." Before the answer the tiles fill everything between the question card and the bottom. No gap over 24 between the top bar and the last control on Solo and Daily. Breathing gaps of pitch up to about 60 on result and reward screens are fine; a hole of a quarter of the screen is not, on any screen.
4. **Home header**: no app name and no logo. Profile button left (avatar initial, "GUEST" over the player name); Stepover Points chip (coin and number, no label) and Settings right. Stepover Points are not repeated anywhere else on a screen with this header.
5. **Honest game**: only real mechanics and numbers. No invented statistics, percentages, milestones, countdown offers or time pressure. A comparative number (the Streak Saver's `beats_percent`) is shown only when the server sends it.
6. Words from the glossary (`../CONTEXT.md`): Logo Quiz, Solo, Daily, Guest, Daily Streak, Run Streak, Streak Saver, Streak Freeze, Score, Stepover Points, Power, crest. Never ELO, XP, level, Pro, coins, gems, lives, combo, power-up, booster. No emoji.
7. Accessible: text contrast 4.5:1 (3:1 at 24 and up), targets 44 x 44, correct and wrong never by colour alone (glyph plus word).
8. The tab bar and sheets are Apple's system components. The name and the app icon stay.
9. **One offer on the Streak Saver, and one exception.** The sheet makes one offer: save the Run Streak. The owner approved one exception on 2026-12-07 ("build it"): when the balance is short of the save, the sheet also offers the one Stepover Points pack that covers what is missing (5.23). No other sheet or screen in a run offers a pack.

## 3. Tokens

### Colour (each colour has one job)

| Token | Value | Job |
|---|---|---|
| night | `#050914` | Root background, ink on white, badge cut-out ring |
| plate | `#070b17` | Number plates, countdown plate, info chips, reward and headline cards, removed tile |
| card | `#121a33` to `#0a1024` (180deg) | Cards, question card |
| tile | `#18223f` to `#0c1226` | Answer tile at rest, avatar disc |
| control | `#0a1022` | End run, profile button, Settings |
| second | `#1b2238` | Second button |
| field | `#0a1124` | Text field; suggestion row `#0f1c33` to `#0a1226` |
| tile art fade | `#0b1226` | Mode tile body and art fade |
| hero ground | `#06101a` | Hero card under its art |
| backing | `rgba(5,9,20,0.72)` (0.78 field label) | Pill or tag behind text on the photo |
| ledge | `#02040a` | Ledge under dark pressables (second button `#05070e`) |
| white | `#ffffff` | Primary text, Powers, avatar ring |
| body | `#e6ecf7` | Explanations, hero sub line; on red panel `#f0e4e7` |
| mist | `#c9d3ea` | Labels, secondary text, "of 12" |
| dim | `#8a94ab` | Dimmed and removed tile text; stopped timer |
| dim set | line `#232b40`, fill `#0b101f`, key `#1c2438`, removed key line `#4a546c` | Dimmed tile; a short control (5.28, 5.29: fill, line, no ledge, 3 lower, text `#8a94ab`, coin at 0.4); `#232b40` also progress track and the "×0" Shop badge |
| line | `rgba(255,255,255,X)` | Tile 0.30, control 0.32, second button and neutral plate 0.45, card 0.18, Daily question card 0.30, Power 0.70, row divider 0.10, hairline 0.16 |
| inner line | `rgba(255,255,255,0.08)` | 1px line inside every plate, inset 2 (3 on 124-high cards) |
| green | `#2ee88a` | Go and correct. Top `#6af7b0`, bottom `#22d47a`, ledge `#0d7a44`, ink `#04210f`, deep ledge `#063d22`, panel `#0f3324` to `#08180f`, pick tile `#127a46` to `#0b5a33`, shown-answer tile `#0e2a1f` to `#081a13`, tag `#d7ffe9` / `#7df5b4` |
| red | `#ff5a6e` | Wrong and loss. Disc `#ff8a9a`, ink `#2a0008`, deep ledge `#3a0710`, title shadow `#b3243a`, panel `#2a0b12` to `#16060a`, tile `#8a1d2e` to `#5e1220`, tag `#ffd9de` |
| orange | `#ff8a1f` | Run Streak, Daily Streak. Ledge `#8a3f00`, ink `#1d0b00`, label `#ffd2a8` |
| gold | `#ffcc33` | Stepover Points (and the trophy medallion edge). Ink `#231800`, label `#ffe9a8`, coin rim `#b47a00`, coin highlight `rgba(255,255,255,0.55)` |
| notice | fill `#0d1222`, edge `#ff8a1f`, lead `#ffd2a8`, text `#e6ecf7` | The Home notice strip under the Daily Streak plate (5.30) |
| cyan | `#2de2ff` | Timer and the live text field only. Suggestion edge `rgba(45,226,255,0.5)`, ledge `#0b3a4a` |
| violet | `#b98cff` | Score. Ledge `#4a2a86`, label `#ddc9ff`, ink `#1a0b3a` |

The timer turns red `#ff5a6e` for its last 5 seconds and dim `#8a94ab` once the player has answered.

### Type

Six font files are loaded by the expo-font config plugin. The family name picks the file: never set `fontWeight` or `fontStyle` beside it. Capitals come from `textTransform: 'uppercase'`; type the copy in glossary case ("Run Streak", "+5 Score"). React Native `letterSpacing` is in points: multiply em by the font size (0.01em at 54 = 0.54; 0.06em at 11 = 0.66).

Display = `BarlowCondensed-ExtraBoldItalic`, uppercase. `BarlowCondensed-BoldItalic` is loaded but unused. A real-money price (the App Store's string) is never Display: Barlow-ExtraBold 18 / 22, as typed, upright (5.26).

| Role | Family | Size / line | Spacing | Case | Used for |
|---|---|---|---|---|---|
| Numeral XL | Display | 96 / 90 | 0.01em | caps | Reward card, result headline numerals, lost streak on the Streak Saver, Profile Score card (80 / 74 under 390 wide) |
| Display XL | Display | 60 / 56 | 0.01em | caps | Hero title "Daily", club name on the correct hero |
| Display L | Display | 54 / 52 (46 / 48 over 8 characters) | 0.01em | caps | Floodlight-row titles: "Correct", "Wrong", "Run over", "Daily done"; "of 12" |
| Numeral plate | Display | 54 / 50 | 0.01em | caps | Home Daily Streak plate; "6" on Daily result |
| Numeral L | Display | 40 / 37 | 0.01em | caps | Mode tile number, Solo clock. 36 / 32 two-half plate, 34 / 32 "of 8" |
| Numeral M | Display | 32 / 30 | 0.01em | caps | Number plate, stat value, pack row amount. 32 / 30 verdict word |
| Numeral half | Display | 36 / 34 | 0.01em | caps | Two-half plate numerals (5.23, 5.27 Shop sheet plate, 9 Power sheet) |
| Numeral S | Display | 28 / 26 | 0.01em | caps | Header Stepover Points chip, sheet option price. 26 / 24 Shop card price and Streak Freeze price; 22 / 22 "of 2" |
| Button L | Display | 30 / 30 | 0.01em | caps | Main button; 26 / 26 with a price line |
| Title | Display | 30 / 30 | 0.01em | caps | Sheet title, "It was Celtic". 26 / 26 mode tile name |
| Button M | Display | 24 / 24 | 0.01em | caps | Second button, seconds pill numeral |
| Chip | Display | 19 / 20 | 0.03em | caps | Change chips |
| Tag | Display | 18 / 20 | 0.03em | caps | Mode name tag |
| Key | Display | 20 / 20 | 0 | caps | Key letter, 34 letter disc. Key L 26 / 24: 44 letter disc. 17 / 18 pip, 16 / 16 count badge |
| Question | Barlow-Bold | 20 / 26 (18 / 24 at four lines) | 0 | as typed | Question text |
| Option L | Barlow-Bold | 22 / 26 | 0 | as typed | Tall tile label (grid and column) |
| Option M | Barlow-Bold | 20 / 24 | 0 | as typed | Compact Daily tile; text field value (20) |
| Option | Barlow-Bold | 17 / 21 | 0 | as typed | Compact Solo tile. 17 / 22 suggestion row and Next Daily line |
| Body | Barlow-Medium | 15 / 21 | 0 | as typed | Explanations |
| Sub | Barlow-SemiBold | 15 / 20 | 0 | as typed | Sub lines, stat labels, "You typed Rangers" |
| Control | Barlow-Bold | 15 / 18 | 0 | as typed | End run. 14 / 20 field label, 14 / 18 player name |
| Price | Barlow-Bold | 13 / 16 | 0 | as typed | Price line in the main button |
| Unit | Barlow-Bold | 12 / 14 | 0 | as typed | "Stepover Points" unit lines (plates white, pack row white), "You need 50 more" (mist) |
| Note | Barlow-Medium | 12 / 14 | 0 | as typed | "Earned for finishing the run" |
| Small caps | Barlow-ExtraBold | 12 / 16 | 0.06em | caps | Info chips, "Best 14", "Was 4". 12 / 15 Daily Streak plate label |
| Label | Barlow-ExtraBold | 11 / 13 | 0.06em | caps | Plate labels, "Guest". 11 / 14 tile tags and mode tile label; 11 / 12 at 0.08em "sec" in the clock |
| Card label | Barlow-ExtraBold | 13 / 16 | 0.08em | caps | Reward and headline card labels |

The screens draw 96/84, 60/52, 54/48, 40/36 and 32/28; the app raises those line heights to at least 0.92 x the size (above), because iOS clips the capitals' tops under that (section 10). Two things the italic needs: a numeral inside a clipping box gets `paddingRight: 3` (8 at Numeral XL) or the last digit's slant is cut; display text that sits straight on the photo or art (floodlight titles, hero titles) carries a hard shadow (section 3, Ledge and bevel). No other text has a shadow.

### Radius

| Value | Used for |
|---|---|
| 999 | Chips, pills, badges, pips, discs, profile button, progress bar |
| 5 | Key tag, mode name tag, inner line of an 8 plate |
| 7 | Inner line of a 10 plate |
| 8 | End run, Settings, number plate, Stepover Points chip, suggestion row, verdict thumbnail, floodlight title backing, 64 crest plate |
| 10 | Answer tile, second button, text field, countdown plate, Daily Streak plate, two-half plate; inner line of a 14 card |
| 12 | Main button, verdict panel, mode tile; top corners of the Daily question card's art band |
| 14 | Card, question card, reward and headline cards; inner line of the hero card |
| 16 | Hero card, crest plates of 124 and larger, Solo clock ring |
| 24 | Countdown ring around the crest plate |

Crest plate: radius 13% of its side, at most 16; padding 11% (64 → 8 / 7, 124 → 16 / 14, 132 → 16 / 15, 176 → 16 / 18).

### Spacing

Screen side margin 16. Steps 2, 4, 6, 8, 10, 12, 16, 18, 20. Stacked blocks sit 10 to 16 apart, measured from the bottom of the ledge above. Inside a block: 8 to 10 between icon and text, 12 panel padding, 16 card padding (14 for stat cards). Grid tiles 10 apart; one-column tiles 12 apart. Main button to second button: 12 after the ledge (15 from the button edge).

### Outlines

Every edge is 1.5. Exceptions: 1 for the inner line, info chips, row dividers and hairlines; 2 for medallions and the badge cut-out ring (`#050914`); 3 for the ring around an answered crest (a spread shadow, it sits on white); 5 and 6 for the countdown rings.

### Ledge and bevel

A ledge means "you can press this": a solid, unblurred shadow under the part. Read-only parts are flat with the inner line.

| Part | Ledge | Bevel (inset) |
|---|---|---|
| Main button | `0 3px 0 #0d7a44` | `inset 0 1.5px 0 rgba(255,255,255,0.45)` |
| Answer tile at rest | `0 3px 0 #02040a` | `inset 0 1px 0 rgba(255,255,255,0.1)` |
| Tile: pick correct | none (screens: `0 3px 0 #063d22`) | `inset 0 1px 0 rgba(255,255,255,0.22)` |
| Tile: pick wrong | none (screens: `0 3px 0 #3a0710`) | `inset 0 1px 0 rgba(255,255,255,0.18)` |
| Tile: shown answer | none (screens: `0 3px 0 #063d22`) | none |
| Tile: dimmed | none (screens: `0 3px 0 #02040a`) | none |
| Second button | `0 3px 0 #05070e` | none |
| Mode tile | `0 3px 0 #8a3f00` (Logo Quiz), `#4a2a86` (Solo) | none |
| End run, profile, Points chip, Settings, Back, list rows, pencil, Shop Guest line | `0 2px 0 #02040a` | none |
| Suggestion row | `0 2px 0 #0b3a4a` | none |

Answered tiles cannot be pressed, so the app draws them without the ledge the final screens give them (owner's rule: a ledge only on what can be pressed); confirm with the owner.

Pressed: the part moves down 2 and its ledge becomes `0 1px 0 rgba(0,0,0,0.5)`; anything else in its box shadow (the main button's glow and bevel) stays. A part that has lost its ledge (removed tile) is drawn 3 lower.

Text shadows (hard, radius 0): floodlight title `0 3px 0` in its ink (`#04210f` Correct, `#b3243a` Wrong, `#000000` result titles); hero titles `0 2px 0 #000000`.

### The two glows (never a third)

1. Main button: `0 12px 24px rgba(46,232,138,0.35)`.
2. The answer tile that is your pick and correct: `0 0 18px rgba(46,232,138,0.55)`.

The text field's focus ring `0 0 0 3px rgba(45,226,255,0.16)` is a solid ring, not a glow. Numerals, cards, plates and text never glow. The floodlights are the glow.

### The athletic touch

The key tag on an answer tile, the mode name tag and the Shop's section tags lean: `transform: [{ skewX: '-10deg' }]`, radius 5. The coin's S is slanted -10deg inside its own drawing (section 8). Nothing else is skewed.

## 4. The ground

Every screen draws, behind everything, under the status bar and the home indicator:

1. Root fill `#050914`.
2. `stadium.webp` (1080 x 1920) stretched, not cropped: width = window width, height = window height x 900/844, top = -(window height x 60/844), `contentFit="fill"` (expo-image). At 390 x 844 that is 390 x 900 at y -60; at 402 x 874 it is 402 x 932 at y -62. Both floodlight towers stay whole; the pitch runs to the bottom. In a wide window (width over 0.6 of the height: iPad) stretching would smear it, so there the art covers the window instead (`contentFit="cover"`, `contentPosition="top"`): the towers stay, the pitch is cropped.
3. One full-screen scrim: `linear-gradient(180deg, rgba(5,9,20,0.5) 0%, rgba(5,9,20,0) 13%, rgba(5,9,20,0) 90%, rgba(5,9,20,0.9) 100%)`.

Bands of the photo at 844 (scale with height): sky 0 to 120 (top bar); floodlights 119 to 207, lights at x 8 to 60 and 330 to 382; crowd 300 to 515 (never bare text here); pitch 520 to 790.

- The floodlight row (just under the top bar) holds one centred thing at most 254 wide, so both lights show.
- All text sits on an opaque part or a backing pill. The one exception is a hero title on its art scrim.
- No full-screen dark overlay except the system sheet's dimmer.

## 5. Components

Each part is one component used on every screen; do not restyle per screen. "Ledge" and "bevel" refer to section 3. Every pressable is a `Pressable` with `accessibilityRole="button"`, a label, and a hit area of at least 44 x 44.

### 5.1 Run top bar

One 52-high row: "End run" left, mode name tag centred, the mode's number plate right. Both sides are `flex: 1` so the tag is exactly centred. Result screens show the centred tag only.
- **End run**: 44 high, padding 0 14 0 12, radius 8, fill control, edge 1.5 line 0.32, 2px ledge; 14px cross (stroke 3, white) + "End run" (Control). On Daily, `accessibilityLabel="End run. Your progress is kept for today"`.
- **Mode name tag**: padding 4 10, radius 5, backing 0.72, Tag type white, skewed. Not pressable, `accessibilityRole="header"`.
- **Plate** per mode: Logo Quiz Run Streak (orange), Solo Score (violet), Daily the Daily Streak (orange). See 5.2.

End run is disabled (opacity 0.5) while an answer is being sent (Solo, Logo Quiz). After a failed run close (the "Could not reach Stepover" card with "Try again"), End run leaves to Home, and the close is sent once more on the way out.

### 5.2 Number plate

Flat. 52 high, padding 0 12 0 6, gap 5, radius 8, fill plate, 1.5 edge in the meaning colour, inner line (inset 2, radius 5). Icon slot then a column: Label (label tint) over Numeral M (meaning colour).
- Run Streak and Daily Streak: edge, numeral `#ff8a1f`, label `#ffd2a8`, `streak.png` at 36 with margin -4.
- Score: edge, numeral `#b98cff`, label `#ddc9ff`, `score.png` at 36 with margin -4.
- A changing numeral rolls (section 7) inside a box 28 high, `overflow: 'hidden'`, `paddingRight: 3`, `minWidth` = the wider of old and new value.
- A11y: one element, `accessibilityRole="text"`, label "Run Streak 6" / "Score 14" / "Daily Streak 4"; children hidden.

### 5.3 App header (Home, Board, Shop, Profile; never in a run)

52-high row, space-between, gap 8. All three parts have the 2px ledge. One component, `AppHeader`: it reads Guest (`useSession().guest`) and the balance itself and takes the name (`null` while unknown: no profile button is drawn).
- **Profile button**: 44 high, pill, padding 0 14 0 4, gap 8, fill control, edge 0.32. Letter disc 34 (5.31). Guest: column "Guest" (Label, mist) over the player name (14/18 Barlow-Bold white, one line, tail ellipsis); label "Profile. Guest, player_c6f9ed3d". Signed in: the name alone, 15/18 Barlow-Bold white, padding 0 16 0 4; label "Profile, marios_10".
- **Stepover Points chip**: 44 high, padding 0 12 0 9, gap 6, radius 8, fill plate, gold edge, inner line (inset 2, radius 5); coin 24 (section 8); number Numeral S 28/26 gold, `paddingRight: 2`. Label "120 Stepover Points". Opens the Shop. After a pack purchase it rolls up; after a spend in the Shop it rolls down (section 7), both from the server's reply.
- **Settings**: 44 x 44, radius 8, fill control, edge 0.32, cog glyph 22 (stroke 2, white). Label "Settings".

### 5.4 Daily Streak plate (Home)

The number plate at scoreboard size, centred in the floodlight row, 8 under the header. 68 high, padding 0 22 0 12, gap 8, radius 10, orange edge, inner line radius 7. `streak.png` 56 (margin -4), numeral 54/48 orange with `paddingRight: 2`, then "Daily" over "Streak" (12/15 ExtraBold, 0.06em, `#ffd2a8`). Flat. Label "Daily Streak 4". With Streak Freezes held, and the notice strip under it: 5.30.

Not known: when a day was missed and the Streak Freeze count has not loaded, the numeral is "–" and the label is "Daily Streak not known right now". No held marker, no notice strip, and the Daily opens without its top-bar Daily Streak plate.

### 5.5 Main button

The loudest thing, one per screen. 64 high, full width, radius 12, `linear-gradient(180deg, #6af7b0, #22d47a)`, ink `#04210f`, Button L, gap 10. Box shadow: `0 3px 0 #0d7a44, 0 12px 24px rgba(46,232,138,0.35), inset 0 1.5px 0 rgba(255,255,255,0.45)`.
- Glyphs: play (filled, 20) before "Play Daily", "Play again", "Play Logo Quiz"; arrow (24, stroke 3.4) after "Next".
- With a price in Stepover Points (Streak Saver, Power sheet): column, gap 1: the label 26/26 ("Save streak", "Use 50/50"), then the price line: row, gap 5, coin 18 straight on the green (section 8; no dark disc), "30 Stepover Points" (Price 13/16, ink). A paid button does not breathe. Label "Use 50/50 for 40 Stepover Points".
- With a real-money price (the Streak Saver's pack, 5.23): column, gap 2: the label 26/26 ("Get 100 Stepover Points"), then a dark pill: 20 high, padding 0 9, radius 999, fill `#04210f`, the App Store's string exactly as sent in Barlow-ExtraBold 14/20 white, upright. No coin and no gold beside it. Label "Get 100 Stepover Points for $0.99". It does not breathe.
- States: rest (breathes when it is the only next step), pressed (down 2, ledge 1), busy (keep the shape, swap the label for a spinner in ink, `accessibilityState={{ busy: true }}`), disabled (not drawn in the design; use opacity 0.5 and `accessibilityState={{ disabled: true }}`).

### 5.6 Second button

56 high, full width, radius 10, fill `#1b2238`, edge 1.5 line 0.45, Button M white, ledge `0 3px 0 #05070e`. Sits 15 under the main button. Never a text link. ("Let it go", "Done".)

### 5.7 Card

Flat. Radius 14, edge 1.5 line 0.18 (or a meaning colour), card gradient. Padding 16 for text, `2 14` for stat rows, `12 16` for the Logo Quiz answer card ("It was Celtic" Title, "You typed Rangers" Sub mist, centred).

### 5.8 Question card and info chips

- **Solo**: card with a violet edge, padding 22 16 14, Question type white. Two info chips straddle the top edge (top -13, centred, gap 8). 117 high with three lines.
- **Daily**: 150 high, padding 0, edge 0.30, fill `linear-gradient(180deg, #121a33 72px, #0a1024)`. A 72-high art band (radius 12 12 0 0, overflow hidden) holding `mode-daily.webp` at card width, top -80, with a 36-high fade `linear-gradient(180deg, rgba(18,26,51,0), #121a33)` at its bottom. Question below with padding 8 16 15. No chips.
- **Info chip**: `minHeight` 24 (it grows with Larger Text instead of clipping), padding 2 10, pill, fill plate, 1px edge (`rgba(255,255,255,0.3)` for a fact like "Medium", meaning colour for a value like "+5 Score" with label-tint text), Small caps. Read-only.
- A11y: card `accessibilityRole="header"` on the question text; chips read as text.

### 5.9 Hero card (Home Daily, Logo Quiz correct)

Flat, radius 16, overflow hidden, edge 1.5 `rgba(46,232,138,0.75)`, ground `#06101a`, inner line 1px `rgba(255,255,255,0.14)` (radius 14) drawn on top.
- **Home**: 264 high. `mode-daily.webp` at 355 x 355, top -70. Scrim `linear-gradient(180deg, rgba(5,9,20,0) 0%, rgba(5,9,20,0.15) 30%, rgba(5,9,20,0.82) 52%, rgba(5,9,20,0.92) 100%)`. Light sweep band (section 7). `daily.png` 112 at right 14, top 34, floating. Info chip "8 questions" at left 14, top 14. Bottom block (left/right 14, bottom 18): "Daily" Display XL with `0 2px 0 #000` shadow, "Not played yet today" (Sub, body colour), main button 12 below. Once played: sub line says so and the main action moves to the next mode (copy is the app's).
- **Logo Quiz correct**: 360 high. `correct.webp` at 520 x 520, left -64, top -85. Scrim stops 0 / 0.1 at 58% / 0.82 at 78% / 0.92. Crest plate 176 centred at top 30 (5.13). Club name Display XL white, centred, bottom 16, 2px black shadow.
- The card is not pressable; the button inside it is. Label the region by its title.

### 5.10 Mode tile (Home)

Two across, 10 apart, 18 under the hero. One `Pressable`, 186 high, radius 12, overflow hidden, fill `#0b1226`, 1.5 edge and 3px ledge in the mode colour.
- Art band 90 high: Logo Quiz `mode-logo-quiz.webp` 190 at left -10, top -44; Solo `mode-solo.webp` 172 at left 0, top -24; bottom fade 36 high `linear-gradient(180deg, rgba(11,18,38,0), #0b1226)`.
- Text block padding 2 12 0: name Title 26/26 white; label 11/14 ExtraBold 0.06em mist ("Best Run Streak", "Score this week"); icon + Numeral L in the mode colour (Logo Quiz `streak.png` 40, margin -4, gap 4; Solo `score.png` 42, margin -5 -2 -5 -3).
- Chevron disc 30 at right 10, bottom 10, mode colour, chevron 16 in the mode ink (stroke 3.4).
- Label "Logo Quiz. Best Run Streak 14" / "Solo. Score this week 86".
- A tile shows its number only when a request Home already makes returns it. None returns Score this week, so the Solo tile shows its name only.

### 5.11 Medallion

A 96 disc (72 allowed), 2 edge in a meaning colour, fill plate, overflow hidden. Photo art fills it (`trophy.webp`, cover, gold edge). Cut-out art sits inside with padding 6 on `linear-gradient(180deg, #1c2648, #070b17)`. Flat, decorative (`accessible={false}`). On result screens it docks on the headline card: medallion first with `zIndex: 1`, card `marginTop: -48`.

### 5.12 Floodlight-row title

One centred line, 8 under the top bar, 52 high.
- **Verdict** (Logo Quiz correct and wrong): on a backing tag (padding 0 14 0 12, radius 8, `rgba(5,9,20,0.72)`), gap 10: a 40 disc (green with a 24 check in ink, or red with a 22 cross in `#2a0008`) then Display L. "Correct" `#2ee88a` with `0 3px 0 #04210f`; "Wrong" white with `0 3px 0 #b3243a`. Width at most 254.
- **Result title** ("Run over", "Daily done"): no disc, no tag, white, `0 3px 0 #000`; 54/52 up to 8 characters, else 46/48.
- A11y: `accessibilityRole="header"`; announce the verdict with `AccessibilityInfo.announceForAccessibility`.

### 5.13 Crest plate

Crests are opaque white squares from the API: always a white rounded square with padding (radius and padding rule in section 3). Never a circle, never dark.
- **Question**: 124 plate (padding 14, crest 96) centred inside the 148 countdown ring (5.18). Image label "Club crest to name, partly hidden".
- **Answered**: ring `0 0 0 3px` green or red (spread shadow), badge with a 2 `#050914` cut-out ring: 28 at a 64 plate (right -10, bottom -10, glyph 14), 44 at 132 (right -14, bottom -8, cross 20), 44 at 176 (right -12, bottom -12, check 22). Badge: green `#2ee88a` + check in `#04210f`, or red + cross in `#2a0008`, stroke 4.
- Sizes in use: 124 question, 132 wrong (padding 15, crest 102), 176 correct (padding 18, crest 140), 64 small.

### 5.14 Answer tile

One tile, real button. Two heights, two layouts, six states; states look the same at every height.

**Layouts**
| | Solo grid (two across, gap 10) | Daily column (gap 12) |
|---|---|---|
| Tall, before the answer | Fills the space down to the Power bar (180 at 844; about 222 when the bar is hidden). Padding 14 14 16, column, `justifyContent: 'space-between'`, align start: key tag pinned top left, label (Option L 22/26) pinned bottom left, tag word under it | Fills the space (150 at 844). Padding 0 14, column, centred, gap 8: key above label (Option L 22/26) |
| Compact, after the answer | 64 high or more: the tiles share the height left under the verdict panel (see 6). Padding 0 10, row, centred vertically, gap 10, left aligned: key, then label (Option 17/21) and tag word | 68 high or more, sharing the height left under the verdict panel (see 6). Padding 0 10, row, centred as a group, gap 10: key, label (Option M 20/24) and tag word |

Height snaps (the answered tiles are new views, section 10); type switches instantly.

**Key tag**: 30 x 30, radius 5, skewed -10deg, Key type. After the answer the pick and the correct answer replace it with a 30 disc.

**States**
| State | Edge 1.5 | Fill | Text | Key | Shadow | Tag word |
|---|---|---|---|---|---|---|
| Rest | `rgba(255,255,255,0.3)` | tile gradient | white | fill `rgba(255,255,255,0.14)`, white letter | ledge + bevel | none |
| Removed by 50/50 (before and after the answer; not pressable) | dashed `rgba(255,255,255,0.28)` | `#070b17` | `#8a94ab`, label struck through | outlined 1.5 `#4a546c`, letter `#8a94ab` | none, drawn 3 lower | "Removed" `#8a94ab` |
| Dimmed (neither picked nor correct) | `#232b40` | `#0b101f` | `#8a94ab` | fill `#1c2438`, letter `#8a94ab` | none | none |
| Your pick, correct | `#6af7b0` | `#127a46` to `#0b5a33` | white | disc `#6af7b0` + check 18 `#04210f` | glow 2 + bevel 0.22 | "Correct" `#d7ffe9` |
| Your pick, wrong | `#ff5a6e` | `#8a1d2e` to `#5e1220` | white | disc `#ff8a9a` + cross 16 `#2a0008` | bevel 0.18 | "Wrong" `#ffd9de` |
| Correct answer after a miss | `#2ee88a` | `#0e2a1f` to `#081a13` | white | outlined disc 1.5 `#2ee88a` + check 16 `#2ee88a` | none | "Correct" `#7df5b4` |

Tag word: Label 11/14 ExtraBold 0.06em, uppercase, margin-top 2. Dimmed uses solid colours, never opacity, so the crowd does not show through.

A11y: label "A, Ottmar Hitzfeld"; after the answer every tile is `accessibilityState={{ disabled: true }}` and the pick and correct tiles add ", your answer, correct" / ", correct answer"; a removed tile is disabled from the start and adds ", removed by 50/50". Long labels: step down 22/26 → 20/24 → 17/21 until the longest word fits (no rule in the design; see open questions).

### 5.15 Verdict panel (Solo, Daily)

Flat, radius 12, padding 12, 1.5 edge. Row (gap 12): a 64 thumbnail (radius 8, overflow hidden, 1.5 edge, fill plate) showing a 120 copy of the art (correct: `correct.webp` at left -58, top -10; wrong: `wrong.webp` at left -47, top -4); a column (gap 4, align start) with the word (32/30 Display, glyph before it, gap 6) and on Solo the change chip. Explanation below, margin-top 10, Body.
- Correct: edge `#2ee88a`, fill `#0f3324` to `#08180f`, word and check (22, stroke 3.6) `#2ee88a`, explanation `#e6ecf7`.
- Wrong: edge `#ff5a6e`, fill `#2a0b12` to `#16060a`, word and cross (20) `#ff5a6e`, explanation `#f0e4e7`.
- Height 101 + 21 per explanation line. Daily has no chip.
- A11y: wrap the verdict area in one always-mounted view; announce "Correct. +5 Score. <explanation>" when it appears.

### 5.16 Change chip

28 high, padding 0 12, pill, Chip type, flat. Arrives with pop.
| Change | Fill | Ink | Copy |
|---|---|---|---|
| Score up | `#2ee88a` | `#04210f` | "+5 Score" |
| Score down | `#ff5a6e` | `#2a0008` | "-2 Score" |
| Score this week (result row) | `#b98cff` | `#1a0b3a` | "+19" |
| Run or Daily Streak up | `#ff8a1f` | `#1d0b00` | "+1" |
| Stepover Points earned | `#ffcc33` | `#231800` | "+5" |

A bare number only beside the plate or row that names it. Decorative to screen readers when the row's label says it.

### 5.17 Reward card and headline cards

The plate recipe at card size: flat, radius 14, fill plate, 1.5 meaning edge, inner line inset 3 radius 10.
- **Reward card** (Logo Quiz correct Run Streak, Daily result Daily Streak): 124 high, padding 0 16 0 8, gap 8. Art 104 (`streak.png`, floating), column of Card label + Numeral XL (rolling box 84 high, `paddingRight: 8`), then right-aligned column (gap 10): change chip "+1" and "Best 14" / "Was 4" (Small caps, mist). Label "Run Streak 7, best 14".
- **Loss card** (Logo Quiz wrong): orange edge, padding 0 16 2. Head 124 high, centred: `streak.png` 88 at opacity 0.4 (no float), "Run Streak" over a Numeral XL rolling down 3 → 0. Then two stat rows (5.20): "Run Streak before this crest" 3, "Your best Run Streak" 14, values orange.
- **Headline, Logo Quiz result**: neutral edge 0.45, padding 56 16 16, centred: "Crests named" Card label mist, "9" Numeral XL white + "of 12" 54/52 mist (baseline, gap 10), progress bar (5.21) margin-top 10. Medallion docked on top.
- **Headline, Solo result**: violet edge, 193 high, padding 52 16 6 8, centred row gap 8: `score.png` 104 floating, "Score this run" Card label `#ddc9ff`, "19" Numeral XL violet. Medallion docked on top.
- **Correct answers card, Daily result**: card (5.7), padding 14 14 2. Row gap 14: trophy medallion 96, then "Correct answers" Card label mist and "6" 54/48 white + "of 8" 34/32 mist (baseline, gap 7). Below, a 48-high row of eight result pips (5.19, no current pip), space-between, top divider.
- **Next Daily card**: card padding 16, row gap 12: `daily.png` 56, "Next Daily: " 17/22 Bold mist + time ExtraBold white, then "Play it to keep your Daily Streak going" (Sub mist). The time is 00:00 UTC in local time.

Daily result: the "+1" chip and "Was N" show only when this sitting made the day's first play (the profile read before the first answer had not played today, the one after has). "Was" is the streak before: the old number when the server added one, 0 when it started again at 1. Otherwise the card is the bare numeral with no chip and no note, also for a Daily played after another mode today. Label "Daily Streak 5, Was 4".

### 5.18 Countdowns

A rounded-square ring that drains clockwise from the top-left corner: cyan, red for the last 5 seconds, dim `#8a94ab` once answered. Track `rgba(5,9,20,0.7)`, round caps. Drawn with react-native-svg `Rect`; `strokeDasharray = perimeter`, `strokeDashoffset = perimeter x (1 - left / total)`, perimeter `4 x (w - 2rx) + 2 x pi x rx`.
- **Solo clock** (floodlight row, 8 under the top bar): 88 x 88 svg, rect x 3 y 3 82 x 82 rx 16, stroke 5 (perimeter 300.5). Inner plate 68 at inset 10, radius 10, fill plate: Numeral L in the ring colour over "sec" (11/12, 0.08em, mist). `accessibilityRole="timer"`, label "11 of 15 seconds left", after the answer "Stopped with 11 of 15 seconds left".
- **Logo Quiz ring**: 148 svg, rect x 3 y 3 142 x 142 rx 24, stroke 6 (perimeter 526.8), around the 124 crest plate at inset 12. Seconds pill on the bottom edge: 64 x 30 at left 42, bottom -12, pill, fill plate, 1.5 edge in the ring colour, numeral Button M in the ring colour + "sec" (11/14, 0.06em, mist), gap 3.
- Last 5 seconds: ring, numeral and pill edge turn red; the numeral bumps once a second.

Logo Quiz "Checking your answer": the ring `Spinner` 22, stroke 3, white, centred, marginTop 16, in an accessible View with that label.

### 5.19 Daily pips

A backing pill (padding 6 10, gap 6, `rgba(5,9,20,0.72)`), centred, 8 under the top bar; eight pips = 254 wide. Pip 24 disc:
- correct: `#2ee88a` + check 14 (stroke 4, `#04210f`); wrong: `#ff5a6e` + cross 12 (`#2a0008`);
- current: white disc, number in Key 17/18 `#050914`, ring `0 0 0 3px rgba(255,255,255,0.3)`; after its answer it keeps the ring and becomes correct or wrong (the green one bumps, the red one does not);
- to come: empty, 1.5 edge `rgba(255,255,255,0.45)`.
A11y: list labelled "Daily progress: question 3 of 8"; each pip "Question 1, correct".

### 5.20 Stat rows

Inside a card with padding 2 14. Row minHeight 56 (48 in the loss card), padding 4 0, gap 10, rows after the first have a 1px `rgba(255,255,255,0.1)` top line. Icon slot 32: `streak.png` 40 (margin -4), `score.png` 32, the coin 28 centred in the 32 slot (section 8), or a 28 green check disc (margin 0 2). Label Sub mist, `flex: 1`, one line. Value Numeral M in the colour of what it counts (plain counts like "4 of 6" white), `paddingRight: 3`. A changing value has a change chip before it and rolls.

**Stepover Points row**: "Stepover Points" (Sub mist) over one or two notes (Note 12/14 mist, one per line, joined by a line break; a note too long wraps and the row grows), then the gold change chip and the balance (gold, minWidth 44, right aligned).

| Earned | Chip | Notes |
|---|---|---|
| Finishing | +5 | "Earned for finishing the run" |
| Finishing with 2× | +10 | "Finishing the run, doubled by 2×" |
| First play today | +10 | "Earned for your first play today" |
| Both | +15 | "First play today +10" / "Finishing the run +5" |
| Both with 2× | +20 | "First play today +10" / "Finishing the run, 2× +10" |

Each row is one accessible element: "Stepover Points. Earned 15: 10 for your first play today, 5 for finishing the run. Balance 135, was 120".

### 5.21 Progress bar

8 high, pill, track `#232b40`, fill `#2ee88a` at the share (9 of 12 = 75%), full width of its card. Decorative; the card's label carries the number.

### 5.22 Text field and suggestion rows (Logo Quiz)

- Label row 24 high whatever it holds (`height: 24`, row, centred, `alignItems: 'flex-end'`, gap 6, overflow visible), so the field, the suggestions and the keyboard never move: "Name this club" pill (padding 1 10, backing 0.78, 14/20 Bold white, marginBottom 1). After Letter Reveal the revealed letters sit to its right in a pill (section 9) that pops in. The pill shows the letters' order, not their places: "…" for any unknown stretch and at the end ("R…M…"; "Ps…" when the two are next to each other), because the server's indexes count spaces too. VoiceOver: "Letter Reveal: starts with R, then M later"; its text shrinks to stay on one line. After Clue the clue pill (section 9) takes the place of "Name this club"; the letters pill stays to its right.
- Field: 54 high, padding 0 18, radius 10, fill `#0a1124`, edge 1.5 cyan, focus ring `0 0 0 3px rgba(45,226,255,0.16)`, value 20 Barlow-Bold white. Native caret coloured with `selectionColor="#2de2ff"`. `autoCapitalize="words"`, `autoCorrect={false}`, `spellCheck={false}`, `accessibilityLabel="Name this club"`.
- Suggestion row: 44 high, padding 0 14, radius 8, edge 1.5 `rgba(45,226,255,0.5)`, fill `#0f1c33` to `#0a1226`, ledge `0 2px 0 #0b3a4a`, 17/22 Bold white with the typed match in Barlow-ExtraBold cyan, chevron 18 cyan at the right. Rows 8 apart, three in view; the rest of the suggestions (up to 8) scroll under them. Label = club name.

### 5.23 Streak Saver sheet content

The sheet is the system sheet (grabber, corners, dimmer, background from iOS). Our content, padding 16 sides:
- Row 84 high, centred, gap 6: `streak-saver.png` 88 (vertical margin -2) and the lost streak as Numeral XL orange (`paddingRight: 8`).
- Title "Run Streak of 12 lost" (Title, centred, margin-top 2), then "Your best Run Streak is 14" (Sub mist, centred, margin-top 2). When the server sends `beats_percent`, that real line replaces or joins this one in the same style; never invent one.
- **Two-half plate**, 12 below: 72 high, radius 10, fill plate, gold edge (neutral 0.45 when the halves count different things, 5.27), inner line radius 7. Two halves split by a 1px hairline (`rgba(255,255,255,0.16)`, 10 from top and bottom). Each half centred: label (Label `#ffe9a8`, "Price", "Your balance"), coin 30 (section 8) + Numeral half 36/34 gold `paddingRight: 3` (gap 5), unit "Stepover Points" (Unit, white). Each half is one element: "Price: 30 Stepover Points".
- Main button with the price (5.5), 12 below; second button "Let it go" (5.6), 15 below the main button, same width. No timer, no countdown. The balance is the shared one (`useMoney`, `src/lib/money.tsx`); unknown, the plate shows the price half only and the save is offered (the server decides). The save reply's `points_balance` goes back to the shared balance. A 409 `insufficient_points` marks the offer short and re-reads the balance; the mark holds until the shared balance moves (that read, or a pack credited), then the balance decides again.

**Short of Stepover Points** (built; the one exception to "one offer", approved by the owner on 2026-12-07; board `Night-StreakSaverShort`). Short means the server's numbers say the balance is under the price. The sheet offers the smallest pack whose Stepover Points cover what is missing (`saverOffer` in `src/lib/shop.ts`; a balance below zero can need more than the 100 pack), only when the App Store has a price for that pack. Everything about the purchase comes from `useStore()` with the Shop's pack mapping (`packLook`, 5.25) and its words; the sheet only calls `buy(id)`. Buying never saves: the player still taps "Save streak". Layout with the pack: padding bottom 4 instead of 16 (16 kept on a phone with no home-indicator inset, 375 x 667, so the small print never sits 4 from the screen edge), title and sub line flush (0), plate 10 below, main slot 10 below, "Let it go" 15 below it, then the small print 8 below: "Your Run Streak can be saved for 10 minutes." (Note 12/14 mist, centred).

| State | Sub line | Main slot | "Let it go" |
|---|---|---|---|
| Resting | "You need 20 more Stepover Points to save it" (Sub mist) | the main button with a real price (5.5): "Get 100 Stepover Points" over the `$0.99` pill | second button |
| Buying (App Store sheet open, or the server confirming) | as resting | the same button, label swapped for the spinner, busy; the sheet cannot be swiped away | disabled |
| Bought (`done` for the purchase made here) | check 14 (stroke 4 `#2ee88a`) + "100 Stepover Points added to your balance" (Barlow-Bold 15/20 `#7df5b4`), rising in, announced | the plate shows the server's new balance, so the sheet is no longer short: "Save streak" with the coin and 30, the approved layout (no small print) | second button |
| Waiting for approval (Ask to Buy) | as resting | not a button: a panel 64 high (grows if it wraps), padding 0 14, radius 12, fill plate, 1.5 gold edge, inner line radius 9; 13/16 SemiBold `#e6ecf7` centred with the lead in ExtraBold white: "Waiting for approval." + " Your Stepover Points arrive when it is approved, and stay yours after the 10 minutes." Announced | second button; closing leaves the purchase with the App Store, and its Stepover Points arrive in the balance |
| Payment received, not confirmed (`failed`, `retry: false`) | as resting | the same panel with the store's reason ("Payment received. Your Stepover Points will be added as soon as the purchase is confirmed."). No pack button: the player must not pay twice | second button |
| The App Store could not complete it (`failed`, `retry: true`) | the store's reason in Barlow-Bold 15/20 `#ffd9de`, role alert, announced | the pack button is back; a tap tries again | second button |
| Cancelled in the App Store dialog | resting, no message | resting | second button |

A `done` or a refused `failed` (the buy can be tried again) the sheet did not start (left over from the Shop or an earlier offer) shows as resting: only the purchase made from this offer is news here. A payment received but not confirmed keeps its note with no pack button wherever it started, as in the Shop, so the player never pays twice. With no price for the covering pack (the store did not load, no connection, the simulator), no pack covers the shortfall, or the shortfall unknown (a 409 while the balance looked enough, before the re-read lands), the sheet is the plain short sheet: the comparison line, then "You need 20 more Stepover Points to save it" (or "You do not have enough Stepover Points to save it." while unknown), and the only button is the main button "Let it go" (never "Continue": glossary). A save sent after the parked streak's 10 minutes gets a 409 `no_streak_to_save` with nothing spent; the sheet closes and the answer card says "The 10 minutes to save this Run Streak are over. No Stepover Points were spent." (after an unanswered save, which may have landed and restored the streak for 30: "Your last try may have saved this Run Streak for 30 Stepover Points. Your next correct answer shows it."). Not built: the balance roll 10 → 110 on the plate (the plate's numerals change in place).

The price plate is one part, used by the Streak Saver and the Power sheet: `label` names the price half ("Price" on the Streak Saver, "1 charge" on the Power sheet) and `spoken` is what VoiceOver reads for it ("1 charge of Double Score").

The sheet closes on its own at the offer's deadline: the server's `expires_at`, never later than 10 minutes after the offer arrived, checked again when the app returns to the foreground. The Lost screen then shows "The 10 minutes to save this Run Streak are over. No Stepover Points were spent.", or the "may have saved" note after an unanswered save. No countdown is shown. A save reply with a restored streak of 0 shows the same expired note, never "saved".

### 5.24 Tab bar (Home)

The system tab bar (`NativeTabs`): Home, Board, Shop, Profile with SF Symbols, white tint. The design's drawn glass bar is a picture of it; do not draw a custom one.

### 5.25 Pack row (Shop)

One row per Stepover Points pack the App Store returned a price for (a pack with no price is not drawn). The row is not pressable; its price button (5.26) is. Packs come from `useStore()` (`src/lib/store.tsx`), the state from each pack's `PackState`.
- Row: minHeight 64 (72 when it wraps, padding 6 10 then), padding 0 10, radius 10, fill plate, 1.5 gold edge, inner line (inset 2, radius 7), row, centred, gap 10. Rows 8 apart.
- Coin 40. Text column `flex: 1`, `minWidth: 0`: line 1 row, `alignItems: 'baseline'`, columnGap 6, wrap: amount Numeral M 32/30 gold `paddingRight: 3` with thousands separators ("2,800") + "Stepover Points" (Unit, white). Line 2: the bonus, Barlow-Medium 12/14 `#ffe9a8`, "500 + 50 bonus"; left out when the bonus is 0. On a narrow phone with a long price string the unit wraps under the amount; nothing truncates.
- Price slot at the right: the price button (5.26).
- **Best value**, on the 2,800 pack only: absolute left 12, top -13, 22 high, padding 0 9, pill, fill plate, 1 gold edge, Barlow-ExtraBold 11/14 0.06em caps `#ffe9a8`. That row has marginTop 18. No "most popular", no crossed-out price, no countdown.

| State | Row | Price slot | Label |
|---|---|---|---|
| Loading (`catalog === 'loading'`, five rows) | resting text | 92 x 44, radius 10, 1.5 `rgba(255,255,255,0.12)`, fill `rgba(255,255,255,0.04)`, a 40 x 8 pill `rgba(255,255,255,0.16)`; not pressable | "550 Stepover Points. Price loading" |
| `idle` | resting text | price button | "550 Stepover Points for $4.99, 500 + 50 bonus" |
| `buying` | the text column becomes a row (gap 8): the amount, then "Completing your purchase with the App Store…" (Unit white, up to 3 lines) | the button keeps fill, ledge and width; label swapped for a spinner 24 (`M12 3a9 9 0 1 0 9 9`, stroke 3.4 `#04210f`, round, 800ms linear); busy, not pressable | "550 Stepover Points. Completing your purchase with the App Store" |
| another pack `buying` | resting text | price button flat: no ledge, no bevel, 3 lower, opacity 0.5, disabled | "…, 500 + 50 bonus. Unavailable while another purchase completes" |
| `waiting` | no button; padding 9 12 10 10, column gap 2: line 1, then Barlow-SemiBold 13/16 `#e6ecf7` with the lead in Barlow-ExtraBold white: "Waiting for approval." + " Your Stepover Points arrive when it is approved." Gold edge stays | none | the whole line |
| `failed`, `retry: false` | the waiting layout, with the store's `reason` as sent ("Payment received. Your Stepover Points will be added as soon as the purchase is confirmed."; its first sentence is the lead). Gold edge, never red | none | the reason |
| `failed`, `retry: true` | line 2 = the store's `reason` ("The App Store could not complete the purchase."), Barlow-Bold 13/16 `#ffd9de`, announced | the price button; a tap buys again | the reason |
| `done` | edge `#2ee88a`; line 2 = check 13 (stroke 4 `#2ee88a`) + "Added to your balance" (Unit `#7df5b4`), gap 4, rising in (300ms) | the gold change chip "+550" (5.16), centred in a 92 slot, pops 300ms after the row turns green. The header chip rolls up to the server's balance. About 2 s later the price button returns, so the pack can be bought again | status: "550 Stepover Points added to your balance" |

A purchase the player cancels goes back to `idle` with no message and no red.

**Store unavailable** (`catalog === 'unavailable'`): the section tag, then one card (5.7) with padding 16: "Could not reach the App Store." (Barlow-SemiBold 15/20 `#e6ecf7`, centred) and the second button "Try again" (5.6) 12 below, which calls `reload()`. No pack rows.

A pack the server credited whose StoreKit finish failed is retried after 60 s (bounded), once the server's validation lock for that purchase has passed; a later "in progress" answer for a transaction already shown credited keeps the credited row.

### 5.26 Pack price button

The App Store's price string, exactly as sent (`displayPrice`). Pressable, minWidth 92, height 44, padding 0 12, radius 10, main button gradient, box shadow `0 3px 0 #0d7a44, inset 0 1.5px 0 rgba(255,255,255,0.45)` (no glow), text Barlow-ExtraBold 18/22 `#04210f`, as typed, upright, one line. It grows with the string: `$0.99` 92, `US$19.99` about 100, `Rp 329.000` about 114. No coin and no gold beside a real price. Pressed: down 2, ledge 1. States are the pack row's (5.25).

### 5.27 Shop Power card and the Shop sheet plate

**Card**, two across in its mode's rack (`flex: 1`, gap 10: 174 wide at 390, 166 at 375, 180 at 402), one per Power the server's catalog offers on that mode (`offered`), in the order of the tokens in a run, left then right: Solo 50/50, 2×; Logo Quiz Letter Reveal, Clue. A card alone keeps its half of the row, left-aligned (an empty `flex: 1` space beside it), so cards never change size: until the server lists Clue, Letter Reveal sits alone under "Logo Quiz Powers". Pressable, height 136, radius 14, 1.5 `rgba(255,255,255,0.30)`, card gradient, box shadow `0 3px 0 #02040a, inset 0 1px 0 rgba(255,255,255,0.1)`, padding 14 4 12, column, centred. Leave 8 above the rack for the badges.
- Glyph slot 48 high, white: 50/50 half disc 44; "A_" and "2×" Display 50/48 `paddingRight: 3`; Clue pin 44.
- Name Barlow-Bold 15/18 white, marginTop 8, fixed height 18, one line: "50/50", "Double Score", "Letter Reveal", "Clue".
- No mode line: the section tag names the mode.
- Price line pinned to the bottom (a `flex: 1` spacer above it), row gap 4: "From" (Label mist), coin 22, the 1-charge price Display 26/24 gold `paddingRight: 3`.
- Count badge: absolute right -6, top -8, 22 high, minWidth 28, padding 0 5, pill, 2 `#050914` ring, fill white, Key 16/16 `#050914`, "×2". With 0 held: fill `#232b40`, text mist, "×0" (not the token's gold "+": the card can still be bought).
- Label "50/50. Solo. You hold 1. From 40 Stepover Points" ("You hold none" at 0; "Double Score. Solo. …", "Clue. Logo Quiz. You hold none. From 25 Stepover Points"). Opens the Shop Power sheet (section 6, Shop).
- Words: `powerShop(power)` in `src/lib/power-copy.ts` (name, sheet heading, mode, paragraph); the sections: `shopSections` there and `powerSections` in `src/lib/shop.ts`.

**Shop sheet plate**: the two-half plate (5.23) with the neutral edge 1.5 `rgba(255,255,255,0.45)`, because the halves count different things. Left: "Held" (Label mist), Numeral half 36/34 white `paddingRight: 3`, "charge" / "charges" (Unit white). Right: "Your balance" (Label `#ffe9a8`), coin 30 + Numeral half gold (gap 5), "Stepover Points" (Unit white). Each half one element: "Held: 2 charges of 50/50", "Your balance: 80 Stepover Points". After a buy, Held rolls up and the balance rolls down, to the server's numbers.

### 5.28 Sheet option button and the one-green rule

One per bundle the catalog lists, in the order 1, 5, 15 charges; full width, 10 apart. 56 high, padding 0 14 0 16, radius 10, row, `justifyContent: 'space-between'`.

**One green at most.** "1 charge" (always the cheapest) is green when the balance covers it. Any other option the balance covers takes the second-button look. An option the balance does not cover is short: flat, dim, and says how many more. This holds anywhere options stack.

| Look | Box | Left | Right |
|---|---|---|---|
| Buyable, green | main gradient, `0 3px 0 #0d7a44, inset 0 1.5px 0 rgba(255,255,255,0.45)`, no glow | "1 charge" Button M 24/24 ink | coin 22 + Numeral S 28/26 ink `paddingRight: 3`, gap 6 |
| Buyable, second | fill `#1b2238`, 1.5 `rgba(255,255,255,0.45)`, `0 3px 0 #05070e` | "5 charges" Button M white | coin 22 + Numeral S gold, gap 6 |
| Short | disabled; dim set: fill `#0b101f`, 1.5 `#232b40`, no ledge, 3 lower | column gap 2: "5 charges" Button M `#8a94ab` + "You need 50 more" (Unit mist) | coin 22 dim (0.4) + Numeral S `#8a94ab` |
| Busy (the server call is in flight) | its buyable look; busy, not pressable | as buyable | spinner 24 (ink on green, white on second), marginRight 8 |
| Bought (about 2 s) | `#0f3324` to `#08180f`, 1.5 `#2ee88a`, no ledge, 3 lower | "1 charge" Button M white | gap 6: check disc 24 `#2ee88a` (check 14, stroke 4, ink; pops) + "Added" Button M `#7df5b4` + "·" Barlow-ExtraBold 15/18 `#7df5b4` (margin 0 2) + coin 22 + the cost Numeral S gold |

- While one option is busy no option can be tapped. After about 2 s a bought row goes back to buyable if the new balance covers it, else to short; every short option recomputes "You need N more" from the server's balance.
- Labels: "1 charge of 50/50 for 40 Stepover Points"; short "5 charges of 50/50 cost 170 Stepover Points. You need 50 more"; bought (status) "1 charge of 50/50 added for 40 Stepover Points. You hold 2".
- A failed buy: the red-tag line "That did not go through. Try again." (Sub `#ffd9de`) under the options; the options stay, and the same attempt resends its requestId. The attempt ends when the sheet closes, or when the re-read shows a different count held (the buy went through: the line goes too), because the server replays a used requestId forever and would show "Added" for nothing.

### 5.29 Streak Freeze card (Shop)

Card (5.7), padding 12 12 13. Not drawn while the count of Streak Freezes held is unknown.
- Top row 64 high, gap 12:
  - Plate 64 x 64, radius 10, fill plate, 1.5 `rgba(255,255,255,0.45)`, inner line radius 7, snowflake 40 (stroke white 1.9, round caps and joins, `M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.6 3.9L12 6.3l2.4-2.4M17.8 5.9l-.9 3.25 3.3.85M20.2 14l-3.3.85.9 3.25M14.4 20.1L12 17.7l-2.4 2.4M6.2 18.1l.9-3.25-3.3-.85M3.8 10l3.3-.85-.9-3.25`). A drawn glyph; there is no Streak Freeze art. Streak Freeze is white (an item held, like a Power); orange stays for streak numbers.
  - Column `flex: 1`: "Held" (Label mist); row, baseline, gap 6: Numeral L 40/37 white `paddingRight: 2` ("1") + "of 2" Display 22/22 mist. One element: "Streak Freeze. 1 of 2 held". Held rolls up after a buy (clip 37 high).
  - Control 132 x 52, radius 10:

| Look | When | Drawn | Label |
|---|---|---|---|
| Get one | fewer than 2 held, balance 150 or more (or unknown: the server decides) | main gradient, ledge + bevel, no glow; column gap 1: "Get one" (Label ink), then coin 18 + "150" Display 26/24 ink, gap 5 | "Get one Streak Freeze for 150 Stepover Points" |
| Short | fewer than 2 held, balance under 150 | disabled; dim set, no ledge, 3 lower; coin 18 dim + "150" Display 26/24 `#8a94ab`, then "You need 30 more" (Unit mist) | "A Streak Freeze costs 150 Stepover Points. You need 30 more" |
| Busy | the request is in flight | the Get one box with a spinner 24 ink; busy | "Getting one Streak Freeze" |
| Bought (about 2 s) | after the reply | `#0f3324` to `#08180f`, 1.5 `#2ee88a`, 3 lower; column gap 1: check 12 `#2ee88a` + "Added" (Label `#7df5b4`), then coin 18 + "150" Display 26/24 gold | status: "One Streak Freeze added for 150 Stepover Points. You hold 2 of 2" |
| Full | 2 held | not a button: dim set fill and line, flat; "You hold" (Label) over "The most" Display 22/22, mist | part of the held label: "Streak Freeze. 2 of 2 held, the most you can hold" |

- Sentence, marginTop 10, Sub mist: "Miss one day and it is used automatically, so your Daily Streak carries on. Missing two days in a row still resets it."
- A failed buy: the red-tag line "That did not go through. Try again." under the sentence; the button stays and the same attempt resends its requestId. The attempt ends when the Shop loses focus, or when the re-read shows a different count held (the buy went through: the line goes too).
- Price 150 and the most held 2 mirror the server's `STREAK_FREEZE_COST` and bank cap (`backend/src/cosmetics/cosmetics.constants.ts`); no endpoint sends them. The server charges its own price.

The snowflake is `Glyph name="snowflake"` at 40, stroke 1.9. The busy spinner is the ring `Spinner` 24, stroke 3.4.

### 5.30 Daily Streak plate: held marker and notice strip (Home)

**Held marker** (1 or 2 Streak Freezes held; with none, or an unknown count, nothing is drawn and the plate is 5.4 unchanged): the plate's paddingRight becomes 12; after "Daily" / "Streak" one group (`alignSelf: 'stretch'`, marginLeft -2, row, centred, gap 6): a 1px hairline `rgba(255,255,255,0.16)` with vertical margin 14; snowflake 22 (stroke 2.2 white); a column (marginLeft -2, centred): Numeral S 28/26 white `paddingRight: 2` over "Held" (Label mist). The plate is 248 wide, inside the 254 floodlight limit. Resting information: no pop. Label "Daily Streak 12. 1 Streak Freeze held" ("2 Streak Freezes held").

**Notice strip**, docked under the plate in two true states only. The server spends a Streak Freeze on the player's next play, not at midnight: when that play finds `last_active_date` exactly two days ago (UTC), `consume_streak_freeze` takes one and stores yesterday's date in `last_freeze_used_on` (`useMoney().freezeUsedOn`).

| State | When (dates UTC) | Lead (Barlow-ExtraBold 12/14 `#ffd2a8`) | Line (Barlow-SemiBold 12/14 `#e6ecf7`) |
|---|---|---|---|
| Before that play | `last_active_date` is two days ago and at least one Streak Freeze is held | "Play today to keep your Daily Streak" | "A Streak Freeze will cover yesterday" |
| After that play, the rest of the day | `last_active_date` is today and `freezeUsedOn` is yesterday | "Streak Freeze used" | "It covered the day you missed yesterday" |

An unknown count or date shows no strip. The rule is one pure function with a test.
- Strip: 40 high, padding 0 14, radius 0 0 10 10, 1.5 `#ff8a1f` edge with no top border (the plate's bottom edge divides them), fill `#0d1222`, a centred column of the two lines. The plate takes radius 10 10 0 0 (inner line 7 7 0 0). Plate and strip share one width, the wider one (with 0 held the plate stretches and its content stays centred). No button, no glow. It fades in (opacity 0 → 1, 400ms ease-out, delay 300) and its two lines are announced once (`AccessibilityInfo.announceForAccessibility`), e.g. "Play today to keep your Daily Streak. A Streak Freeze will cover yesterday". Home re-reads the profile and `useMoney()` on focus, because a play changes both.
- While the strip shows, the plate block is 108 high (68 + 40) and the Daily hero gives up exactly that 40 (section 6, Home).

### 5.31 Letter disc

The player's picture everywhere: a disc with a white ring and the tile gradient, the name's first letter or digit uppercased (marios_10 → M, _9ine → 9; a name with neither shows its first character; a pure rule with a test). 34 (ring 1.5, Key) in the header, Board rows, the compact champion; 44 (ring 1.5, Key L) on the tall champion; 96 (ring 2, Display 60/56, `paddingRight: 3`) on the Profile. Decorative: the row or button says the name. No pictures, no colour per player.

### 5.32 Board row

Not pressable, flat. 52 high, 6 apart, padding 0 12 0 8, radius 10, fill plate, edge 0.18, inner line (inset 2, radius 7); row, gap 10. Place (width 30, Display 26/24 white, no "#"), disc 34, column (name Barlow-Bold 16/20 white, one line, tail ellipsis; then the optional YOU tag and "4 runs · best 120", Barlow-Medium 12/14 mist), Score Display 28/26 violet right-aligned, `minWidth` 44. The player's own row: white edge, own-row gradient `#1c2648` to `#0d1328`, and the YOU tag (16 high, pill, white fill, Barlow-ExtraBold 11/16 `#050914`). One element: "3rd, marios_10, you, Score 340, 4 runs, best 120".

### 5.33 Champion cards (Board)

- **Compact** (5 or more on the Board): 124 high, radius 14, violet edge, inner line inset 3 radius 10, padding 0 14, gap 14. Trophy medallion 72 (5.11, gold edge, `trophy.webp` cover) with a 28 white "1" badge at its bottom right; column: disc 34 + name (Barlow-ExtraBold 17/22), then `score.png` 36 + Display 40/37 violet + YOU / runs line.
- **Tall** (1 to 4): radius 16, violet edge, ground `#06101a`, `trophy.webp` at the card's width (square) at top clamp(H − 320, −36, −14); a 190-high scrim View at the bottom (`rgba(6,16,26,0)` → 0.86 at 70 → solid at 120); 36 white "1" badge top left; bottom block 16 in: disc 44 + name 22/26, then `score.png` 56 + Display 60/56 violet + YOU / runs line. Its height is given by the Board (section 6).
- **Empty week**: the tall frame without the badge, art top −14: "No one is on the Board yet this week." (Title, `0 2px 0 #000`), "Be the first." (Sub `#e6ecf7`), and "Play Solo" (5.5) only for a joined player (scrim View 280 then).
- **Failed**: the tall frame, edge 0.45, no badge, trophy at opacity 0.35: "The Board did not load." and "Try again" (5.6), which re-reads. The Profile's "Your numbers did not load." card is the same frame, 354 high (160 for a Guest).
- Skeletons: every part at its real size, fill plate, edge 0.12, flat bars `#1c2438` / `#161d30`, no shimmer; one element with `busy`.

### 5.34 "Your place" block (Board)

Drawn only from `yourPlace(...)`. Placed: the two-half plate, `minHeight` 72, radius 10, white edge, inner line radius 7; "Your place" over "#3" (a dash when the rank is null), hairline, "Score this week" over `score.png` 32 + the Score, then the runs line (Barlow-Bold 12/14 white). Not placed: radius 12, white edge, padding 12 12 15; a 40-high row (`score.png` 40, or the Score 32/30 and a hairline when a Guest has one) beside a Barlow-Bold 15/20 sentence, then the one main button 12 below: "You are not on the Board yet this week." / Play Solo; "Play Solo to set a Score." / Play Solo; "Join the Board to see your place." / Join the Board. No place number, ever, for a player who has not joined.

Once the player's own read (`/api/solo/score/me`) has loaded, the block shows that Score, place and run counts. The Board's row stands in only while that read loads, or for the place when the server could not count it. For up to a minute after a run the block can be fresher than the cached list above it.

### 5.35 List row (Settings)

The control family: 52 high, padding 0 12 0 14, radius 10, fill control, edge 0.32, 2px ledge, pressed as 3. Label Barlow-Bold 17/21 white, `flex: 1`; optional value "On" (Barlow-Bold 15/20 white) or "Off" (Sub mist); end mark 18 mist: chevron for a screen in the app, the outside glyph for a web page, Mail or iOS Settings. As a switch (the reminder): no end mark, `accessibilityRole="switch"` with `checked`. Delete account: trash 20 before the label, white, never red. One plate per row, 8 apart; a note under a row is Barlow-SemiBold 13/17 mist on the backing 0.78, padding 6 10, radius 8.

Busy (Delete account while the request runs): the same look, not pressable, `accessibilityState` busy, the ring `Spinner` 20 (white, stroke 3) at the row's end. "Sign out" is not pressable meanwhile.

Delete account is for the player the confirmation opened for: if another player is signed in by the time it runs, nothing is sent and the usual "Could not delete your account." alert shows.

### 5.36 Name field

The 5.22 family. Label pill row 24 high (hidden for a player not on the Board; the row keeps its height); field 5 below, 54 high, padding 0 18, radius 10, fill field, Barlow-Bold 20/24: resting edge 0.32, typing cyan with the solid ring, error red with a red ring. Then a fixed 24-high slot 8 below: the hint pill "3 to 20 letters, numbers or underscores" (Barlow-SemiBold 13/18 mist) or the error line in its place, so nothing moves. `autoCapitalize` none, no autocorrect or spell check, `maxLength` 20, no check mark.

The label row, the field and the message slot are minimum heights (24 / 54 / 24), so they grow with Larger Text.

### 5.37 Sign-in buttons and the Guest block

- Apple: `AppleAuthenticationButton`, CONTINUE, WHITE, radius 10, 50 high. Google: our Pressable in the same box, white, 1 `#747775` edge, the four-colour G 20 and "Continue with Google" (system semibold 19/24 `#1f1f1f`); pressed opacity 0.85. Apple first, 12 apart; no ledge, glow or Night font.
- Busy: the tapped button keeps its box and shows the ring spinner 22 (Apple: a white View laid over it); the other is at 0.5 and disabled. A cancel draws nothing.
- Error line: an 18 red disc with a cross, then the words in Barlow-Bold 14/20 `#ffd9de`, role alert. "Sign-in did not go through. Try again.", 12 under the buttons; the buttons stay live.
- Guest block (Profile): card 5.7, edge 0.45, padding 16: "Keep your progress" (Title), the line (Body `#e6ecf7`), the two buttons 14 below. `SignInButtons` runs the whole flow itself, including the switch question.

No connection (`expo-network` `isConnected === false`; unknown counts as connected): both buttons are at 0.5, not pressable, `accessibilityState` disabled. Apple's native button gets a clear View over it that carries the label and the disabled state for VoiceOver; the same cover is used while the other button is busy.

Switch question: a Guest holding a Streak Freeze is always asked; it is not named in the message (the spec has no words for it), so the message can be the lead alone: "Switch to it? What you earned as a Guest on this phone stays behind." Free starter Power charges do not make the screen ask.

### 5.38 Stat tile (Profile)

Flat, two across (gap 10, rows 10 apart). 104 high, padding 11 12, radius 12, fill plate, inner line radius 9, column space-between: label (Barlow-ExtraBold 11/14 caps, label tint), a 40-high numeral row (Numeral L), note (Barlow-SemiBold 12/14 mist). Orange (Daily Streak with `streak.png` 40 and the Streak Freeze note, snowflake 14 when 1 or more held; Best Run Streak, "Logo Quiz"); plain, edge 0.45 (Crests named with "of N" Display 22/22 mist and "Accuracy 79%" or "Accuracy –"; Solo runs, "All time"). A value not known yet shows "–". One element per tile.

### 5.39 Profile Score card

The reward-card plate in violet: 124 high, padding 0 16 0 6, radius 14, violet edge, inner line radius 10, gap 6. `score.png` 96 (margin −4, floats). Middle: "Score this week" (Card label `#ddc9ff`) over the Score in Numeral XL violet (one line, shrinks to 0.75 for four digits). Right (paddingTop 14, right-aligned): placed, "#3" Numeral half white over "On the Board" (Label mist); otherwise "4 runs" over "Best 120" (Small caps mist; "Best –" with no runs). One group: "Score this week 340, 3rd on the Board".

### 5.40 Account plate (Settings)

Read-only: 52 high, padding 0 14, radius 10, fill plate, edge 0.18, inner line radius 7, gap 10. The mark (Apple U+F8FF 20/22 white, marginTop −3; or a 24 white disc with the G at 15), "Signed in with Apple" (Barlow-Bold 17/21 white), then the name (Sub mist, `flex: 1`, right-aligned, tail ellipsis). One group: "Signed in with Apple as marios_10".

### 5.41 Comeback card (Home)

For a player who had the old Stepover app: this app replaced it as an update and starts everyone as a Guest, so their account looks empty until they sign in. Words approved by the owner (2026-12-08); no others.

- **When**: all three hold: the player is a Guest (`useSession().guest`, from `providerOf` in `src/lib/account.ts`, never `is_anonymous`); the app's data container holds `Library/WebKit` (the old app ran in a web view, which leaves that folder; this app has none, so a fresh install has none); and neither control has been pressed on this phone (`comeback.seen` in AsyncStorage). While the flag or the Streak Freezes are unread, or a read failed, no card (unread Streak Freezes could still bring the strip). On a visit with the notice strip (5.30) the card waits for a later visit: the strip is about today's Daily Streak, the card keeps. One pure rule with a test: `showComeback` in `src/lib/comeback.ts`.
- **Plate**: flat, read-only (the Guest block's neutral edge, 5.37): minHeight 56, padding 0 4 0 12, radius 10, fill plate, edge 1.5 `rgba(255,255,255,0.45)`, inner line radius 7; row, centred, gap 6. No ledge, no glow, no motion.
- **Words**, `flex: 1`, marginRight 2, the notice strip's type (5.30): "Played Stepover before?" (Barlow-ExtraBold 12/14 white) over "Sign in to get your account back." (Barlow-SemiBold 12/14 `#e6ecf7`). One line each from 402 wide; at 375 the second line wraps (three lines, 42, inside the 56). No cap on Larger Text: the plate grows.
- **Controls**, 6 apart, at the right: "Not now" in the control family (44 high, padding 0 12, radius 8, fill control, edge 0.32, 2px ledge, Control 15/18 white, about 82 wide), then "Sign in", the same with the second button's fill `#1b2238` and edge 0.45 (about 71 wide), so the way in reads a step brighter than the way out. Labels capped at 1.3 (one line in a fixed 44).
- **Press**: either control marks the card seen on the phone and it goes at once (the open pitch returns); "Sign in" then opens the Profile tab, as the Shop's Guest line does. A failed write hides it for this launch only.
- A11y, in this order: one text element "Played Stepover before? Sign in to get your account back.", then "Not now", then "Sign in". No hints: only the approved words. Not announced: resting information.

## 6. Layout

### Frame

- Insets from `useSafeAreaInsets()`: content starts at `insets.top` (59 in the design) and ends at `window height - insets.bottom` (34). Side margins 16: content is window width - 32 (358 at 390, 370 at 402).
- The ground fills the whole window. Nothing else is drawn outside the insets except the system tab bar, the system sheet and the keyboard.
- Thumb zone is the lower half: answers and main actions live there. The top bar holds only End run (far from the thumb on purpose) and read-only plates.
- On phones shorter than 844 (iPhone SE), wrap the content column in a `ScrollView`; nothing shrinks below its stated size. On taller phones (874) the spare height goes to the part each screen names as flexing below.
- **No empty band** (owner's rule): on Solo and Daily no vertical gap over 24 between the top bar and the last control; on any screen no hole of a quarter of the screen; breathing gaps up to about 60 on result and reward screens.
- **iPad** (`Screen`, `src/components/screen.tsx`): the design is a phone design, and its art is sized for a phone, so the content keeps a phone's shape. The column is at most 440 wide (`maxContentWidth`, the widest iPhone), centred. When the window is taller than any phone (height over twice the column width plus 120), the frame stops at twice the column width, starts at the top inset, and clips what a tab screen draws past its bottom edge for the tab bar (the Board dock, the Shop and Profile fades). Below it only the ground shows. Top-aligned on purpose: `KeyboardAvoidingView` on Logo Quiz and the name screen measures from the top inset. Checked on iPad Pro 13-inch in portrait; landscape and split windows are not checked.
- A screen that throws while rendering is replaced by one card: title "Something went wrong", "Try again" (`src/components/route-error.tsx`, exported as `ErrorBoundary` by every route). The button leaves the screen first, back to the tabs. A failed request never shows a transport error: under "Could not reach Stepover" or "Could not start" the body is the server's own words, or "Check your connection and try again."

Positions below are y at 844 with the top inset 59; on other phones they shift with the inset and the flexing part.

### Home (tab screen)

| y | Part | Size |
|---|---|---|
| 59 to 111 | App header | fixed 52 |
| 119 to 187 | Daily Streak plate, centred (with the held marker when 1 or 2 are held, 5.30) | fixed 68 |
| 205 to 469 | Daily hero card | **flexes**, min 264 |
| 487 to 676 | Logo Quiz and Solo tiles (with ledge) | fixed 186 + 3 |
| 676 to top of tab bar | Open pitch with the centre spot | about 70; hero absorbs anything more |

**Home with the notice strip** (5.30, only in its two states): the plate block is one column, centred, marginTop 8, `alignItems: 'stretch'`: the plate (119 to 187) and the strip under it (187 to 227), both 248 wide; the strip runs 20 below the floodlight row over the crowd, on its own opaque fill. The hero gives up exactly the strip's 40: 245 to 469, 224 high (below the 264 minimum, on these visits only), and `daily.png` moves from top 34 to top 18 at its full 112, so it ends 9 above the main button (the hero's heights include its 1.5 edge). The hero's bottom block, the tiles (487 to 676), the open pitch and the tab bar do not move. Exception: when today's Daily cannot be played the hero also draws the second button, and its content needs 282, so it cannot give up the 40 there: it keeps 282, the tiles move down by what is missing and Home scrolls (the no-strip Done state has the same 282 floor on shorter phones).

**Home with the comeback card** (5.41; never on a visit with the notice strip). The card takes the open pitch: 15 under the tiles' box (12 under their ledge), 56 high, 10 above the tab bar, 81 in all against the pitch's 70, so the hero gives up 11 (`comebackGiveUp`; its floor 253). At 402 x 874 (top inset 62, tab bar from 776; the 844 rows put it 98 above the screen bottom):

| y | Part | Size |
|---|---|---|
| 62 to 114 | App header | fixed 52 |
| 122 to 190 | Daily Streak plate | fixed 68 |
| 208 to 491 | Daily hero card | **flexes**, 283 (294 without the card), min 253 |
| 509 to 698 | Logo Quiz and Solo tiles (with ledge) | fixed 186 + 3 |
| 710 to 766 | Comeback card | 56 |
| 766 to 776 | Pitch above the tab bar | 10 |

- 390 x 844: hero 205 to 461 (256, `daily.png` keeps top 34 and ends 25 above the main button), tiles 479 to 668, card 680 to 736. 440 x 956: hero 208 to 573 (365), tiles 591 to 780, card 792 to 848. iPad frame (880 x 440): hero 449, words on one line each.
- 375 x 667: the hero sits at its 253 floor, so the column is 684 high, as without the card (264 + the 70 pitch); Home scrolls the same distance. The second line wraps inside the 56.
- When today's Daily cannot be played (second button, content 282): 874 fits (283); 844 scrolls 26 (15 without the card); 375 x 667 scrolls 11 more than without it.
- Widths at 402 (370 inside the margins): edge 3, padding 12, words 183, gap 8, "Not now" 82, gap 6, "Sign in" 71, padding 4. The second line needs 172 at 12.

Session start: a launch where the token refresh failed for want of a connection shows the "Could not start" message with "Try again" and keeps the saved session; it never makes a new Guest.

### Shop (tab screen)

The app header (5.3) stays pinned at 59 to 111; everything under it is one `ScrollView` that runs under the system tab bar, content padding 0 16, `contentContainerStyle` paddingBottom 70 (at the end of the scroll the last card ends about 70 above the tab bar, the open pitch of Home). Top to bottom:

| Part | Gap above | Size |
|---|---|---|
| "Shop" floodlight title: Display L 54/52 white, `0 3px 0 #000000`, centred, between the lights | 8 under the header | 52 |
| Section tag "Stepover Points" | 10 | tag: `alignSelf: 'flex-start'`, marginLeft 3, padding 4 10, radius 5, backing 0.72, Tag 18/20 white, skewed -10deg |
| Pack rows (5.25), or the store-unavailable card | 8, then 8 apart; 18 above the 2,800 row | 64 each |
| Section tag "Solo Powers" | 14 | |
| Solo rack (5.27): row, gap 10, paddingTop 8 for the badges | 8 | 136 + 3 ledge |
| Section tag "Logo Quiz Powers" | 16 after the ledge | |
| Logo Quiz rack, as Solo's | 8 | 136 + 3 ledge |
| Section tag "Streak Freeze" | 16 after the ledge | |
| Streak Freeze card (5.29) | 8 | about 158 |

A Guest also gets the Guest line 12 under the packs (it moves everything below by its height + 12): a control-family Pressable, minHeight 52, padding 8 10 8 12, radius 10, person glyph 20, "**Playing as Guest:** sign in to keep what you buy if you change phone." (Barlow-SemiBold 13/17 `#e6ecf7`), chevron 18. It opens the Profile tab.

- Packs and their states from `useStore()`; the balance from `useMoney().points`. While one pack is buying every other price button is flat, dim and disabled.
- The Powers sections are drawn only when `useMoney().catalog` and `charges` are known and `powersOn` is true; one card per Power the catalog offers on the section's mode, and a section with none is not drawn. The Streak Freeze section only when `freezes` is known.
- The header chip is the one place the balance shows (rule 4); it rolls with every server reply.

**Shop Power sheet** (the system sheet over the Shop; content padding 8 16 43, as 5.23; the sheet fits its content, about 504 high for 50/50, 524 for Clue, 564 for 2×):
- Head row, marginTop 10 under the grabber, 56 high, centred, gap 10: 50/50 half disc 48 + "50/50" Display 56/52 white `paddingRight: 4`; Clue pin 48 + "Clue" Display 56/52; Letter Reveal "A_" Display 50/48 + "Letter Reveal" Display 46/48, one line; 2× "2×" Display 56/52 alone (its header label is "Double Score"). `accessibilityRole="header"`.
- What it does: `powerShop(power).about`, one paragraph, marginTop 4, Sub 15/20 mist, centred, the lead in Barlow-Bold white: "Solo: removes two wrong answers from the question."; "Solo: your next correct answer scores double. The run it lands in also earns double Stepover Points for finishing, 10 instead of 5. A run needs 5 answers, and finishing pays for 3 runs a day."; "Logo Quiz: shows the first letter of the club's name and one more."; "Logo Quiz: shows where the club plays, its league or its country."
- Labels name the Power by its card name, not its glyph: "Buy 1 charge of Double Score for 50 Stepover Points", "Held: 2 charges of Double Score".
- The Shop sheet plate (5.27), marginTop 14.
- The options (5.28), first marginTop 12, then 10 apart.
- "Done" (5.6), marginTop 15. It closes the sheet.
- A tap buys: `rechargePower({ power, bundle, requestId })`; a retry of the same attempt reuses its requestId. On the reply `update({ points: remaining_points, charges: { [power]: charges } })`; the row shows bought for about 2 s and the sheet stays open. A 409 `insufficient_points`: `update({ points: available })` and the options redraw as short. Any other failure: the red-tag line and `refresh()`.

Bottom fade (Shop and Profile): the list runs under the tab bar (`marginBottom: -inset`, content `paddingBottom: 70 + inset`, where the inset is `useSafeAreaInsets().bottom` inside a native tab). Over it, an absolute View from the window's bottom, 104 high, `linear-gradient(180deg, rgba(5,9,20,0) 8%, rgba(5,9,20,0.94) 55%, #050914 76%)`, `pointerEvents: 'none'`.

### Solo play

| y | Part | Before the answer | After the answer |
|---|---|---|---|
| 59 to 111 | Top bar: End run, "Solo", Score plate | fixed | plate rolls |
| 119 to 207 | Clock, centred | fixed 88 | stops, turns dim |
| 223 to 340 | Question card (16 under the clock; chips from 210) | grows with lines (117 at three) | same |
| 352 to 810 | Answers | 2 x 2 tall tiles from 12 under the card down to the Power bar, or to the bottom edge (ledge included) while it is hidden; **flex** | verdict panel 12 under the card; the compact tiles take the rest of the column, 12 under the panel |
| 735 to 810 | Action slot | the Power bar (section 9), 10 under the tiles, the column's last child; hidden (the tiles take its place) while Powers are off or the charges unknown, decided once as the question arrives so the tiles never move under the clock | "Next" main button, pinned to the bottom, 12 under the column; the Power bar is gone |

After the answer, "Next" is pinned under the scrolling column (the `footer` of `Screen`), so a long explanation or a small phone never pushes it below the screen. The verdict panel keeps its own height, 12 under the card. The compact tiles take all the height that is left, 64 each at least, so no empty band opens on a taller phone. On a short phone (667 tall) the column no longer fits above "Next": the screen scrolls to the column's end when "Next" arrives, so the answers stay in view and the question scrolls off; the player can scroll back. A four-line question switches to 18/24.

Powers on Solo: 50/50 left, 2x right. A 50/50 is used once per question; its two removed tiles take the removed look and stay so after the answer. 2x is on from the run's start when the start reply says `double_armed`, and stays on until a correct answer fires it (`double_fired`, the reply's `score_change` already doubled): that verdict's extra line says "Scored double with 2x". No tokens are pressable while the answer is being sent, and the tiles wait while a 50/50 is in flight (a use that reaches the server after the answer is still charged). A 50/50 reply that arrives after the answer changes nothing on screen; a 2x reply turns 2x on in any phase of its run (the server's arm is run-level), unless that answer's reply already said `double_fired`. A token with no charges opens the Power sheet, which closes when the question ends; a failed use leaves the token ready and VoiceOver says the Power could not be used.

Solo result: the Stepover Points row (5.20) appears only when the ledger shows this run's credits (`findRunEarnings`, a few reads a second apart, as the server writes them after its end reply), with the notes of the 5.20 table. The value is the ledger's balance. No row when nothing was earned or the ledger could not be read. While the ledger is read a blank 56-high row holds its place, so the Score card above does not shrink when it arrives; the row rises in.

### Daily play

| y | Part | Before | After |
|---|---|---|---|
| 59 to 111 | Top bar: End run, "Daily", Daily Streak plate | fixed | same |
| 119 to 155 | Pips, centred | fixed 36 | current pip resolves |
| 171 to 321 | Question card with art band | fixed 150 (two lines) | same |
| 333 to 810 | Answers | three tall tiles, 12 apart, to the bottom edge; **flex** | verdict panel 12 under the card (333 to 476 with two lines); the three compact tiles take the rest of the column |
| 743 to 810 | Action slot | closed, 0 high | "Next" main button, pinned to the bottom, 12 under the column |

After the answer, "Next" is pinned under the scrolling column as on Solo. The verdict panel keeps its own height and the three compact tiles take all the height that is left, 68 each at least. A short phone scrolls to the answers as on Solo.

A choice that was sent but not yet graded is stored on the device; the next sitting sends that same choice again for that question instead of asking it afresh.

### Logo Quiz question (keyboard up)

Fixed sizes; the gap above the keyboard (15 at 844) absorbs the difference. Use the keyboard's real height (`KeyboardAvoidingView` or keyboard insets); the design's 300-high grey block is a stand-in.

| y | Part |
|---|---|
| 59 to 111 | Top bar: End run, "Logo Quiz", Run Streak plate |
| 117 to 265 | Countdown ring 148 with the crest plate, centred; seconds pill to 277 |
| 288 to 312 | Field label row (23 under the ring block) |
| 317 to 371 | Text field |
| 379 to 529 | Up to three suggestion rows with the last ledge |
| keyboard top | 544 at 844 |

Powers sit either side of the ring (section 9): the ring block is a row 148 high, Letter Reveal left, the ring, Clue right, each token in a 95-wide slot 84 down, spread with `space-between` (338 of the 343 content width at 375, 16 gaps at 402). The block's height does not change, so the tokens cost no room above the keyboard. While Powers are off, the charges unknown, or the catalog does not offer a Power on Logo Quiz, its slot stays empty (it keeps its width, so the crest stays centred) and the floodlights show there: until the server lists `league_clue` the right slot is empty. 2× is not on Logo Quiz (Solo only since 2026-12-07, by the owner's decision). Letter Reveal and Clue are not pressable while their own request is in flight or the answer is being checked, and Send and the suggestions wait while either is in flight (the clock's time-up still goes through). A Letter Reveal or Clue reply that arrives after the crest was answered or replaced changes nothing. A no-charges tap opens the Power sheet; it closes when the crest is answered, times out or is left. Result: the Stepover Points row shows only when the ledger has this run's finishing Points (matched on the run id) or the first-play-of-the-day reward, and its note says which; a blank 56-high row holds its place while the ledger is read. If three suggestion rows do not fit above the keyboard, the list shrinks and scrolls (the cut row shows there is more). The `KeyboardAvoidingView` measures itself against its parent, so it takes `keyboardVerticalOffset={insets.top}`.

### Logo Quiz correct

| y | Part | Size |
|---|---|---|
| 59 to 111 | Top bar, plate rolls 6 → 7 | fixed |
| 119 to 171 | Verdict "Correct" on its tag | fixed 52 |
| 183 to 543 | Hero card with the crest and club name | **flexes**, min 360 |
| 559 to 683 | Reward card | fixed 124 |
| 743 to 810 | "Next" | fixed; about 60 of pitch above it |

### Logo Quiz wrong

The message ends by y 404 so it survives under the Streak Saver sheet (sheet top at 414 or lower).

| y | Part | Size |
|---|---|---|
| 59 to 111 | Top bar, plate rolls 3 → 0 | fixed |
| 119 to 171 | Verdict "Wrong" on its tag | fixed |
| 183 to 315 | Crest 132, red ring, 44 cross badge | fixed |
| 325 to 402 | Answer card "It was Celtic" / "You typed Rangers" | fixed 77 |
| centred between 402 and 743 | Loss card | 225; its head **flexes** (124 to 150) to keep the two gaps at most 60 |
| 743 to 810 | "Next" | fixed |

### Streak Saver

The wrong screen without the loss card and without "Next" stays underneath (plate rolls 12 → 0, title shakes). The system sheet fits its content (about 430 with the home-indicator inset): section 5.23 top to bottom. The short sheet with the pack tightens its gaps to stay at that height (by arithmetic about 2 taller than the approved state in the app; not measured on a device). "Next" stays blocked while the sheet is open, including while a pack purchase is in flight or waiting: the next answer would void the parked streak.

### Result screens (Logo Quiz, Solo, Daily)

Top row: the mode tag alone, centred. Floodlight row: the title. Then the headline, the stat card, and at the bottom the main button with the second button 15 under it, the second's ledge ending at the bottom edge. The headline card **flexes** so the pitch above the main button stays at most 60.

| Screen | Headline | Stat card | Pitch above "Play again" at 844 |
|---|---|---|---|
| Logo Quiz result | medallion 96 (14 under the title) docked on the 193 headline card (233 to 426) | 12 under, rows 56: longest Run Streak this run 7, best 14, Stepover Points +5 120 → 125 (438 to 613) | 59 |
| Solo result | medallion 96 (26 under) docked on the 193 Score card (245 to 438) | 12 under: Score this week +19 86 → 105, Correct answers 4 of 6, Stepover Points +5 120 → 125 (450 to 625) | 47 |
| Daily result | reward card Daily Streak 4 → 5 (18 under the 46/48 title, 189 to 313); correct answers card 16 under (329 to 504); Next Daily card 16 under (520 to 611) | | 61 |

Buttons: main 672 to 739, second 751 to 810. Daily result: main "Play Logo Quiz", second "Done".

Daily result, first play of the day: when the ledger shows the day's first-play credit written during this sitting (`findRunEarnings` without a run id), the Next Daily card becomes a stat card: the Stepover Points row (5.20, "Earned for your first play today") over a 56-high Next Daily row. The card grows 29 downward and the pitch above the buttons takes it (61 → 32); nothing else moves. Otherwise the card is unchanged.

Daily result: while the profile does not yet count today, the spinner stays (re-reads for up to about 3.5 s). If today is still not counted, the Daily Streak reward card and its burst are left out; a stale number or 0 is never shown.

### Board (tab screen)

The header (5.3) is pinned; under it one `ScrollView` (content padding 0 16): "Board" floodlight title (8 under), the info chips row 10 under ("Solo Score, this week" violet, and the reset chip: clock 14 + "Resets in 6d 4h" / "4h 12m" / "12m" / "Resets soon", counted on the phone to the next Monday 00:00 UTC, refreshed each minute while focused; the Board reads again when the week turns over), then the content from 215.

| Players | Content |
|---|---|
| 5 or more | compact champion 215 to 339, rows 12 under, 52 each, 6 apart; the list scrolls |
| 1 to 4 | tall champion, height = the room above the block minus the rows under it (437 for one at 844, 373 for two); min 244 |
| 0 | empty card; joined: 215 to 736 with Play Solo, no block; not joined: it ends 12 above the block, min 300 |
| loading | the skeleton (compact champion, 5 rows); the block is its own skeleton until its two reads settle |
| failed | the failed card in the room above the block; the block keeps working from its own reads |

- The "Your place" block (5.34) is pinned 10 above the tab bar (placed 664 to 736; not placed from 593, higher when its sentence wraps); its height is measured. A dock under it runs from F above the block to the bottom, fading to `#050914` (F = 28 when the list scrolls, 12 otherwise), so rows never show around the block. When the list scrolls, paddingBottom = block + 10 + 28.
- Three reads on every focus, each settling on its own and tied to the player's id: `getBoard()`, `getMyScore()`, `getStanding(id)`. A refocus keeps the old data until the new arrives; only "Try again" goes back to the skeleton. Rows are not pressable. "Play Solo" opens `/solo`, "Join the Board" `/name?mode=join`.
- Motion: champion rises 450ms at 100, rows 300ms from 200 (40 apart), block 300ms at 250.

### Profile (tab screen)

Header pinned; one `ScrollView` (padding 0 16, paddingBottom 70): disc 96 (8 under the header, 119 to 215) docked on the player card (marginTop −48, padding 56 16 16, card 5.7 edge 0.45): name Barlow-ExtraBold 26/30, the sign-in info chip ("Signed in with Apple" / "Signed in with Google" / "Guest"), "Playing since August 2026" (Sub mist), and the 44 pencil control top right ("Change name", opens `/name?mode=rename`). Then, 12 apart: the Guest block (5.37, Guest only), the Score card (5.39), the four stat tiles (5.38). Signed in at 844: card 167 to 329, Score 341 to 465, tiles 477 to 695.
- Reads on focus: `getStanding`, `getProfile`, `getMyScore`, and `useMoney()` for the Streak Freezes. The place shows only for `yourPlace(... rows: [])` placed. No profile on the server, or any read failing, is the failed card in place of the numbers (the player card stays). Stepover Points are not on the page.
- Loading: the player card's and the numbers' skeletons at real size, label "Profile loading". Motion: disc pops and card rises at 100, Score card at 200, tiles 300ms from 300, 40 apart.

### Settings (pushed over the tabs, no tab bar)

Pinned 52 top bar with "Back" (44 high, padding 0 16 0 10, control family, back chevron 16 + "Back"). One `ScrollView`, content ending 12 above the home indicator: "Settings" floodlight title; tag "Account" then the account plate (5.40) and "Sign out" (list row; the system alert asks), or for a Guest the Guest card ("**Playing as Guest.** Your progress lives on this phone only." and the sign-in buttons); tag "Reminder" (16 after the ledge), the reminder switch row and its note; tag "Help" and four outside-link rows (Support, Privacy Policy, Terms of Service, Contact us); "Delete account" 26 below, alone; the version pill "Stepover 4.0.0" 16 below. Tags are the Shop's section tag, 8 to their first row.
- Reminder: "On" / "Off" from `reminderStatus()`, re-read on mount and when the app becomes active, no value while unknown. When iOS notifications are off: "Off" with the outside mark, the bold lead "Notifications for Stepover are off in iOS Settings." in the note, and the tap opens iOS Settings.
- After a sign-out the screen stays and redraws as a Guest; after a delete the app goes to Home.

The reminder fires at 21:00 UTC on the last day a play still keeps the Daily Streak: the day after the last play, or two days after when a Streak Freeze is held (an unknown count counts as none). None once that time has passed.

### Name screen (full screen over the tabs, keyboard up)

`/name?mode=join` or `rename`. The column runs from the top inset to the keyboard (`KeyboardAvoidingView`, `keyboardVerticalOffset={insets.top}`), padding 0 16 12. Top bar: "Not now" (join) or "Cancel" (rename) in the End-run control, 0.5 while busy. Title 8 under: "Join the Board" Display 40/40, "Your name" Display L 46/48. The field block (5.36, 115 high) is centred in the spare room (`flex: 1`), so no single hole opens. Docked at the bottom, the action card (the not-placed frame of 5.34): join, "Your name and your Score will be shown on the Board to everyone.", the "Privacy Policy" link (32 high, hitSlop 6, underlined) and "Join the Board"; rename on the Board, "This name is shown on the Board." and "Save"; rename not on the Board, "Save" alone. The main button is disabled until the phone's check passes, busy while sending ("Joining the Board" / "Saving your name"), live again after a server error, which keeps the typed name. Success, or Save with the name unchanged, goes back.
- When the column is under 414 high (375 x 667 with the keyboard), the floodlight title row is dropped and the title sits in the top bar at Title size, so the action card stays above the keyboard.

Under the top bar the form scrolls (`keyboardShouldPersistTaps="handled"`), so at Larger Accessibility Sizes the field, the error line and the button stay reachable. At the default text size the layout is unchanged.

## 7. Motion

Reanimated 4.7 runs CSS-style animations on `Animated.View` / `Animated.Text`: `animationName` takes a keyframes object, with `animationDuration`, `animationDelay`, `animationTimingFunction` (`'ease-out'`, `'ease-in-out'`, `cubicBezier(x1, y1, x2, y2)` from `react-native-reanimated`), `animationFillMode`, `animationIterationCount`. The table maps one to one. Entrances use fill mode `both` and end in the laid-out position; one-shot effects that start hidden (burst rings, confetti) start at opacity 0 and use `forwards`.

| Name | What moves, from → to | Duration, easing | Used on |
|---|---|---|---|
| press | translateY 0 → 2, ledge 3 → 1 | 60ms linear (or the `pressed` style) | every pressable |
| breathe | scale 1 → 1.03 → 1 | 2.2s ease-in-out, infinite | the one main action at rest; starts after its entrance |
| float | translateY 0 → -5 → 0 | 3.2s ease-in-out, infinite | one art piece per screen (hero calendar, reward card art, Score card star) |
| sweep | 70-wide white band `linear-gradient(90deg, transparent, rgba(255,255,255,0.2), transparent)`, translateX -160 → 520 at rotate 18deg, holds from 55% | 4.8s ease-in-out, delay 800, infinite (Home); once, 900ms, delay 300, peak 0.3 (correct hero) | hero cards |
| pop | scale 0.4, opacity 0 → scale 1.12 at 65% → 1 | 500ms `cubicBezier(.2,1.6,.4,1)` | chips, badges, medallions, crest plate, verdict thumbnail. Never on a full-width panel |
| stamp | scale 1.6, opacity 0 → 0.94 at 55% → 1 | 480ms `cubicBezier(.3,1.4,.5,1)` | "Correct" title and word, "Daily done" |
| rise | translateY 18 → 0, opacity 0 → 1 | 450ms ease-out (300ms where noted) | panels, cards, buttons arriving; everything after a loss |
| bump | scale 1 → 1.08 at 40% → 1 | 520ms `cubicBezier(.2,1.6,.4,1)`; 300ms on the countdown numeral | correct tile, green pip, last 5 seconds |
| shake | translateX 0, -9, 8, -5, 3, 0 at 0/20/40/60/80/100% | 480ms ease-in-out, once | wrong pick, "Wrong" title, lost streak numeral |
| burst | ring scale 0.5, opacity 1 → 2.2, 0 | 800ms ease-out | rings behind a reward (3 edge green/gold on the crest; 2 edge on medallions and art) |
| fly | translateY 0 → -240, rotate 0 → 540deg, opacity 1 until 80% → 0 | 780 to 1250ms `cubicBezier(.1,.7,.3,1)`, starts staggered over about 120ms | confetti |
| flash | opacity 0 → 1 at 40% → 0 of a full-screen `rgba(46,232,138,0.22)` layer (0.35 on the Daily result, as Night-DailyResult draws it) | 350ms ease-out, delay 100 | reward screens only |
| roll up (gain) | old: translateY 0 → -100%; new: 100% → 0 | old 550ms `cubicBezier(.5,0,.6,1)`, new 650ms `cubicBezier(.2,1.5,.4,1)` | any numeral that goes up |
| roll down (loss) | old: 0 → 100%; new: -100% → 0 | 550ms ease-in-out, no bounce | any numeral that goes down |
| tile height | tall → compact | none in the app: the answered tiles are new views (see 10, "cached flex basis"), so they snap. The verdict panel and "Next" still rise | answer tiles |
| drain | ring strokeDashoffset to the perimeter | linear, as long as the seconds left | countdowns |

The burst, fly and flash effects are the shared `Confetti`, `BurstRing` and `Flash` parts (`src/components/celebration.tsx`, keyframes in `src/lib/motion.ts`).

**Confetti**: 16 to 24 slivers 6 x 14, radius 1, colours green `#2ee88a`, gold `#ffcc33` and white (cyan is the timer's colour). Each sliver sits in a zero-size parent rotated to its direction (every 15 to 22.5deg). Inside a tile the parent is also scaled 0.55. A correct pick in the last row of answers sends its slivers across the upper half only (every 12deg from left to right), because the scroll view clips 15 under that row.

**Reward sequence: Logo Quiz correct**
| ms | What |
|---|---|
| 100 | flash; "Correct" stamps |
| 150 | crest plate pops |
| 220 to 335 | confetti from the crest centre; burst rings at 250 (green) and 450 (gold) |
| 300 | sweep crosses the hero once; "Next" rises (300ms) |
| 500 | club name rises |
| 600 | check badge pops |
| 650 | reward card rises |
| 800 | reward numeral rolls up |
| 1200 | "+1" pops; top-bar plate rolls up |
| 1400 | "Next" starts to breathe |

**Solo correct**: tile bumps at 0 with a small confetti burst (starts 120 to 205); Score plate rolls up at 200; panel rises at 200; thumbnail pops at 260; word stamps at 280; "+5 Score" pops at 450; "Next" rises at 300, breathes from 900. Daily correct: the same, with full-size confetti, the panel rising 300ms at 120, thumbnail 180, word 200, and the current pip bumping.

**Daily result**: flash at 100 and title stamp; reward card rises at 250; numeral 4 → 5 at 800; burst rings at the art at 1000 (orange) and 1200 (gold); confetti from about 950; "+1" pops at 1200; correct answers card rises at 500 (medallion pops 650); Next Daily card at 600; main button rises at 900 and breathes from 1400; "Done" rises at 1000.

**Other results**: title rises at 100, headline card at 250, medallion pops at 450 (Solo: bursts at 550 gold, 750 white; numeral rolls in at 700), stat card rises at 400 (Solo 650), chips pop and values roll in order (Logo: +5 at 900, balance at 1100; Solo: +19 at 1000, week total at 1200, +5 at 1400, balance at 1600); main button rises (Logo 600, Solo 1100) and breathes about 1.2s later; "Done" 100ms after it.

**Loss sequence (a wince, then a soft landing)**
| ms | What |
|---|---|
| 0 (Solo, Daily) / 100 (Logo Quiz title) | the wrong thing shakes once. No flash, no confetti, no red wash |
| 200 | the number rolls down |
| 250 | crest cross badge pops (Logo Quiz) |
| 300 | correct answer tile bumps (Solo); panel or answer card rises; "Next" rises |
| 420 | loss card rises (Logo Quiz); its numeral rolls down at 700 |
| 550 | "-2 Score" pops (Solo) |
| 900 | "Next" breathes |

Nothing red loops, pulses or glows. After 900ms the only moving thing on a loss screen is the green button. On the Streak Saver the lost "12" shakes once at 700.

**Money moments** (every number from the server's reply)
| What | Motion |
|---|---|
| Spinner in a busy button | rotate 360deg, 800ms linear, infinite |
| Pack done (5.25) | edge turns green; "Added to your balance" rises (300ms); "+550" pops 300ms later; the header chip rolls up after 200ms; the price button returns after about 2 s |
| Option or Streak Freeze bought (5.28, 5.29) | the check disc pops; Held rolls up; the balance and the header chip roll down after 200ms; the bought look holds about 2 s |
| Notice strip (5.30) | opacity 0 → 1, 400ms ease-out, delay 300; nothing else moves, the held marker never pops |

**Reduce Motion** (`useReducedMotion()`; CSS animations do not check it themselves, so pass `animationName: 'none'`): keep opacity fades, colour changes and the countdown drain; numerals change by crossfade instead of rolling; drop scale (pop, stamp, bump, breathe), shake, float, sweep, burst, confetti and flash.

## 8. Art

All in `assets/images/night/`. Draw sizes in points; files are 512 (points 384, stadium 1080 x 1920, wrong 640).

| Role | File | Drawn at |
|---|---|---|
| Ground (owner's stadium, brighter grade) | `stadium.webp` | full window, stretched (section 4) |
| Daily mode art | `mode-daily.webp` | Home hero 355 square, top -70; Daily question band, card width, top -80 |
| Logo Quiz mode art (crest wall) | `mode-logo-quiz.webp` | 190 at left -10, top -44 in the tile's 90 band |
| Solo mode art (stadium from the pitch) | `mode-solo.webp` | 172 at left 0, top -24 in the 90 band |
| Correct (ball in the net) | `correct.webp` | verdict thumbnail 120 in a 64 window; correct hero 520 (upscaled, soft at 3x) |
| Wrong (ball on the post) | `wrong.webp` | verdict thumbnail 120 in a 64 window. Never larger than 96 on a loss screen |
| A finished run or set | `trophy.webp` | 96 medallion, gold edge |
| Run Streak and Daily Streak (flaming ball) | `streak.png` | plate 36, stat row and mode tile 40 (all margin -4), Daily Streak plate 56, reward card 104, loss card 88 at opacity 0.4 |
| Score (steel star) | `score.png` | plate 36 (margin -4), mode tile 42, stat row 32, Score card 104 |
| Stepover Points (silver S) | `points.png` | no longer drawn beside a number: the coin (below) replaced it everywhere. The file stays |
| Daily (steel and gold calendar) | `daily.png` | Home hero 112, Next Daily card 56 |
| Streak Saver (glove) | `streak-saver.png` | sheet 88 |
| Logomark | `logomark.png` | not used by this design (splash or sign-in only) |
| Club crests | from the API | white crest plate only |

The `.png` cut-outs fade by brightness from a black ground: use them on dark surfaces only, never on green, white, gold or a light tile.

**The coin** (`PointsCoin`, `src/components/points-coin.tsx`): Stepover Points beside any number, on every ground, the green buttons included. A drawn part, not art: `points.png` tinted to one colour reads as a "$" (its player figure bars the S).
- Disc: `View` S x S, radius S/2, fill `#ffcc33`, border R `#b47a00`, box shadow `inset 0 Hpx 0 rgba(255,255,255,0.55)`. Flat: no glow, no outer shadow. The mark centred.
- Mark: react-native-svg, viewBox 0 0 24 24, M square, all inside `<G transform="translate(2.1 0) skewX(-10)">` (react-native-svg parses `skewX` in a transform string as a browser does). S: path `M17 6.6C16 4.8 14.3 3.8 12.2 3.8C9.4 3.8 7.5 5.5 7.5 7.8C7.5 10.4 9.9 11.2 12.4 12C15.1 12.8 17.2 13.9 17.2 16.5C17.2 18.6 15.8 20.1 13.6 20.5`, no fill, stroke `#231800` 3.4, round caps. Ball: circle 9.7, 18.9, r 3.5, fill `#231800`, stroke `#ffcc33` 1.1. Patch: `M9.7 17.4L11.13 18.44L10.58 20.11L8.82 20.11L8.27 18.44Z` fill `#ffcc33`. Seams: `M9.7 17.4V15.6M11.13 18.44L12.84 17.88M10.58 20.11L11.64 21.57M8.82 20.11L7.76 21.57M8.27 18.44L6.56 17.88` stroke `#ffcc33` 0.8.

| S | Rim R | Highlight H | Mark M | Where |
|---|---|---|---|---|
| 18 | 1.5 | 1 | 13 | Main button price line (straight on the green), Streak Freeze control |
| 22 | 1.5 | 1 | 16 | Shop Power card price, sheet options |
| 24 | 2 | 1 | 17 | Header chip |
| 28 | 2 | 1.5 | 20 | Stat row, centred in the 32 slot |
| 30 | 2 | 1.5 | 21 | Two-half plates |
| 40 | 3 | 1.5 | 28 | Pack row |
| 56 | 4 | 2 | 40 | Large |

- The numeral beside it: Display, gold `#ffcc33` on dark grounds, ink `#04210f` on green, 4 to 6 after the coin.
- Short (dim): the coin at opacity 0.4 (`dim`), the numeral `#8a94ab`.
- Decorative (`accessible={false}`): the parent's label says "Stepover Points". The coin is a picture, never a word. Never beside a real-money price. Stroke glyphs (cross, check, chevron, arrow, play, plus, cog, half disc, pin) are not art. Retired, never use: the violet glass star, the toy calendar, the LED scoreboard photo, toy stickers, vector flames and stars.

## 9. Powers

Powers are white (a tool, not a score). Parts: `PowerToken` (`src/components/power-token.tsx`), `PowerSheet` (`src/components/power-sheet.tsx`); all player copy in `src/lib/power-copy.ts`.

Which Powers a mode offers: Solo 50/50 and 2×; Logo Quiz Letter Reveal and Clue. 2× is Solo only since 2026-12-07, by the owner's decision (on Logo Quiz it cost 50 Stepover Points and paid at most 5 more); charges already held still work on Solo, and a Logo Quiz run finished with 2× from the live app still shows what the server paid on the result row. A Logo Quiz token and a Shop card are drawn only when the server's catalog offers the Power on its mode (`offered` in `src/api/powers.ts`: listed, available, the mode among its modes), so the app is right against a server that does not list `league_clue` yet.

A token is a button, 64 high, at least 84 wide (flexes), radius 10, padding 0 4, column centred, gap 2: glyph (50/50 half disc 24, Clue pin 24, or Display 26/24 "A_" / "2×"), name 12/14 Barlow-Bold centred, count badge at right -6, top -8 (22 high, min 28, pill, 2 `#050914` ring, white, Key 16/16 `#050914`, "×2"). Leave 8 above the row for the badge.
- Ready: edge 1.5 `rgba(255,255,255,0.7)`, `linear-gradient(180deg, #1c2648, #0d1328)`, ledge `0 3px 0 #02040a`.
- On or used: edge white, fill `#2a3560`, no ledge, 3 lower, green 22 check badge (check 12, stroke 4.5, `#04210f`) that pops in (7); not pressable. After a charge bought on the Power sheet it shows the spend and its role is status, not button. Name "Used, 1 left" (50/50, Letter Reveal, Clue) or the 2× name with ": on".
- No charges: still a button (opens the Power sheet): edge 0.28, `#141a30` to `#0a0f20`, text `#aab4cb`, gold 22 "+" badge (plus 12, stroke 4.5, `#231800`). It keeps its ledge `0 3px 0 #02040a`, as the markup draws it (`Night-Parts-1.dc.html`), because it can be pressed.
- Busy (a request in flight): same look, not pressable, `accessibilityState={{ busy: true }}`.
- Names: 50/50 "50/50", 2× "Double / Score" (Solo); Letter Reveal "Letter Reveal" on one line, so its "A_" lines up with the Clue pin across the ring, and Clue "Clue" (Logo Quiz).
- 2× doubles the next correct answer's Score (`double_fired`) and the finishing Stepover Points of the run that answer lands in (an arm that does not fire carries to a later run). Finishing Points are paid for 3 runs a day (`QUIZ_DRIP_DAILY_CAP`), so it says so. For the same reason the Shop's 2× paragraph says "the run it lands in", not "the run it is used in". Labels: ready "2x: Your next correct answer scores double. The run it lands in also earns double Stepover Points for finishing, if it reaches 5 answers (paid for up to 3 runs a day). 1 charge", on "2x: on. Your next correct answer scores double".
- Clue labels: ready "Clue: shows where this club plays, its league or its country. 2 charges"; used "Clue, used on this crest. 1 charge left"; no charges "Clue, no charges. Get more with Stepover Points".
- Placement: Solo, two tokens across in the action slot (padding 8 0 3, gap 10), 10 under the tall tiles; Logo Quiz, one token 95 wide each side of the ring, top 84 in the ring block. Letter Reveal adds a pill beside the field label (24 high, 1 white edge, Chip type at 0.22em, "A…A…"; 5.22).

**Clue** (`league_clue` on the server; the player only reads "Clue"). One tap: `activatePower({ power: 'league_clue', mode: 'logo_quiz', questionId })`. The reply's `clue: { league, country, national }` stays with the crest exactly as Letter Reveal's letters do: through the answer being checked, gone on the next crest, never on the correct or wrong screens. A repeat on the same crest costs nothing (`charges: -1`) and never shows a second spend. Its words come from the reply alone (`clueWords` in `src/lib/logo-run.ts`), never from the crest or the club list:
- national: "National team"; a league and a country: "Plays in Ligue 1 · France"; a country only: "Plays in Portugal"; a league only: "Plays in Europa League".
- VoiceOver hears it when it arrives, the dot spoken as ", in ": "Clue: plays in Ligue 1, in France", "Clue: national team".
- The clue pill takes the place of "Name this club" in the label row (5.22). It is information, not a control: no edge, no ledge, no glow. Row, `alignItems: 'center'`, gap 5, minHeight 24, padding 0 10 0 8, pill, backing `rgba(5,9,20,0.78)`, `flexShrink: 1`, `minWidth: 0`; pin 14 white; one Text 14/20 Barlow-Bold white with the lead "Plays in " in Barlow-SemiBold mist. It fades in over 300ms (kept under Reduce Motion). `accessibilityRole="text"`; the field keeps its label "Name this club".
- Fit: one line at 14, shrinking to 13 then 12 (`adjustsFontSizeToFit`, `minimumFontScale` 0.857). Only when 12 does not fit (beside the letters pill: "Plays in Champions League, Bundesliga · Germany" and longer) it takes two lines of 12/14, padding 1 10 1 8, radius 10, 30 high, growing up from the row's bottom (top 282) so nothing under it moves. The switch is worked out from the row as it is now, in either order of use: a hidden copy of the text at 12/14 in the same width says, by wrapping, that one line at 12 would not fit.
- Refusals: 409 `no_charges` reads the charges again and opens the Power sheet; 409 `crest_not_open` (answered or timed out first, nothing spent) says nothing and reads the charges again; 400 `power_not_applicable` (nothing to say for this crest, nothing spent; no live crest is in this state today, so it has no drawn state) announces "No clue for this crest. No charge was used." and leaves the token ready; anything else as Letter Reveal.

**Power sheet during a run** (`PowerSheet`). Opens when the player taps a no-charges token during a question; the clock keeps running behind it, and it closes when the question ends. The system sheet; our content, padding 8 16 43 (5.23), top to bottom:
- Head row 60, centred, gap 10: the glyph 48 (50/50 half disc, Clue pin; "A_" / "2×" Display) + the name Display XL 60/56 white. Then 2, "No charges left" (Title 30/30, centred). Then 2, one line (Sub mist, centred): what it does (`powerAbout(power, mode).does`, e.g. "Removes two wrong answers from this question").
- 12 below, the two-half plate (5.23, gold edge): "1 charge" with coin 30 + its price | "Your balance" with coin 30 + the balance. Halves: "1 charge of 50/50: 40 Stepover Points" (the Shop card's name: "1 charge of Clue: 25 Stepover Points"), "Your balance: 120 Stepover Points".

| State | Main button (12 under the plate) | Under it |
|---|---|---|
| Enough Stepover Points (or the balance unknown: the server decides) | "Use 50/50" / "Use 2×" / "Use Letter Reveal" / "Use Clue" (`powerAbout(...).use`) with the price line: coin 18 + "40 Stepover Points" (5.5). Label "Use 50/50 for 40 Stepover Points" | second button "Play without it" (5.6), 15 below; it closes the sheet |
| Short | the plain main button "Play without it" (Button L, no price line); it closes the sheet. The sub line becomes "You need 30 more Stepover Points" (Sub mist); the plate keeps the gold numbers | the quiet line "Stepover Points are in the Shop, after this run." (Sub mist, centred, plain text, not pressable), 15 below. No second button |

- One tap buys one charge and uses it: `rechargePower` with bundle 1 and a requestId (a retry of the same attempt reuses it), then the screen's own use path. If the question has ended, or the Power can no longer be used on it, when the purchase returns, the use is not sent and the charge stays for later. Never two charges for one tap; a failed use never loses the charge silently.
- Busy: the main button's spinner (5.5); the sheet cannot be dismissed while the request is in flight.
- After a "Use" the token shows the on look (above) with "Used" over "−40 Stepover Points" (12/14 Bold `#ffe9a8`), so the spend stays visible. Label "50/50 used. 40 Stepover Points spent, 80 left". The 95-wide Logo Quiz tokens (Letter Reveal and Clue) have no room for both: the glyph, then "−25 Stepover" / "Points" on two lines (12/14 Bold `#ffe9a8`), no "Used" line (the check badge says it). Label "Clue used. 25 Stepover Points spent, 95 left".
- Clue's in-run words: "Shows where this club plays: its league or its country." under "No charges left"; the price comes from the catalog.
- A 409 `insufficient_points`: `update({ points: available })` and the sheet redraws as short. Any other failure: the red-tag line "That did not go through. Try again." (Sub `#ffd9de`), the buttons stay, and `refresh()`.
- No real-money offer and no bundle choice during a run: the clock is running. Bigger bundles are in the Shop (section 6).
- Timing: a use (also the charge the Power sheet just bought) is sent only while the question is asked and before its clock reaches zero (`beforeTimeUp(shownAt + seconds * 1000)`). The countdown's own time-up can follow zero by up to 250ms, so the use path reads the clock itself. A charge bought too late stays held for a later question.

- Time-up with a use in flight (Solo, Logo Quiz): the answer controls lock, and the timeout is sent only after that use settles. In Logo Quiz the field stops taking input at zero and what was typed then is final: the timeout sends it; nothing typed, picked or submitted after zero is sent.
- A use whose reply was lost ("could not be used. Try again."): tapping the empty token sends the use again instead of opening the Power sheet. Only a `no_charges` reply opens the sheet.
- The wallet takes a reply only for the player who sent the request (a reply landing after a sign-out or switch changes nothing), and every reply that carries a balance or a charge count is followed by a fresh read, so the server's numbers have the last word.

## 10. React Native notes

**Fonts**: `fontFamily` is one of `BarlowCondensed-ExtraBoldItalic`, `BarlowCondensed-BoldItalic`, `Barlow-Medium`, `Barlow-SemiBold`, `Barlow-Bold`, `Barlow-ExtraBold`. No `fontWeight`, no `fontStyle`. Capitals via `textTransform`. Letter spacing in points.

**What RN 0.88 takes as is** (checked in `node_modules/react-native/types_generated/Libraries/StyleSheet/StyleSheetTypes.d.ts` and reactnative.dev/docs/view-style-props for 0.88):
- `boxShadow`: a CSS string or array; several shadows, `inset`, blur and spread. Ledges, bevels, glows and spread rings in this file are written as the exact string to pass. New Architecture only. The BoxShadowValue doc says positive offsetY moves up; check on the first device build that ledges fall downward, and flip the sign if not.
- `backgroundImage`: `linear-gradient(...)` and `radial-gradient(...)` strings (not prefixed with `experimental_` in 0.88). Every gradient here is a string to pass. The Daily question card's `#121a33 72px` stop: if pixel stops misbehave, use a percentage of its 150 height (48%).
- `transform: [{ skewX: '-10deg' }]`; `translateY` takes `'100%'` for the roll.
- One text shadow per Text: `textShadowOffset {width: 0, height: 3}`, `textShadowRadius: 0`, `textShadowColor`.
- `borderStyle: 'dashed'` with radius, `textDecorationLine: 'line-through'`, `alignItems: 'baseline'`, `overflow: 'hidden'` clipping with radius, `outline*` props.

**Cached flex basis (found on the first device build)**: when a view's style changes, React Native marks its layout node dirty but keeps the node's cached flex basis, and Yoga reuses a cached basis on the `flex` / `flexBasis` path. A view that switches between two layouts in place (tall answer tiles to compact ones) can keep the size its old content needed. Give the view a `key` that changes with the layout so it is remounted, or size it with an explicit `height`, which is always re-read. Inside a ScrollView the same cache makes `flexBasis` useless as a floor: the first pass has no height to resolve it against, measures the view by its content and caches that. Use `minHeight` for a floor.

**Larger Text**: React Native scales every Text with the system text size. One-line labels and numerals inside a fixed-height control or card take `maxFontSizeMultiplier={1.3}`, or `{1}` where the box is exactly one line high (iOS scales the line height with the font, so 1.3 would clip): `RollingNumeral`, Power tokens, the answer key letter, the YOU tag, sheet heads. Body, question and answer text have no cap. Checked up to the largest standard size (1.35x). The five Larger Accessibility Sizes (up to 3.1x) are not laid out: display titles and questions outgrow the screen there.

**What it does not take, and the replacement**:
- `filter`: on iOS only `brightness` and `opacity`. The design uses none in content.
- `backdrop-filter` / blur: none in RN. Blur exists only in the system tab bar (`NativeTabs`) and the system sheet (`@expo/ui` `BottomSheet`); content never blurs.
- CSS `@keyframes` and `transition`: Reanimated 4 CSS animations and transitions (section 7). They ignore Reduce Motion; gate them with `useReducedMotion()`.
- CSS grid: rows of `flexDirection: 'row'` with `gap`.
- SVG `pathLength`: react-native-svg has none; use the real perimeter (300.5 clock, 526.8 crest ring). The countdown ring, the 50/50 glyph and every utility glyph (`Glyph`) are drawn with react-native-svg, from these paths: cross `M6 6l12 12M18 6L6 18`, check `M5 12.5l4.5 4.5L19 7.5`, arrow `M5 12h13M13 6l6 6-6 6`, chevron `M9 5l7 7-7 7`, plus `M12 5v14M5 12h14`, play (filled) `M7 4.5v15l12.5-7.5z`, pin (filled, `fillRule="evenodd"` so the hole shows what is behind it, never a painted disc) `M12 2.2c-4.2 0-7.6 3.3-7.6 7.5 0 5.5 7.6 12.1 7.6 12.1s7.6-6.6 7.6-12.1c0-4.2-3.4-7.5-7.6-7.5zM12 6.8a2.9 2.9 0 1 1 0 5.8 2.9 2.9 0 0 1 0-5.8z` (24 viewBox, round caps, stroke 3 to 4.5; cog 2). Strokes: 3 End run cross and suggestion chevron, 3.4 arrow and mode-tile chevron, 3.6 verdict and tile marks, 4 crest badges, pips and the stat-row check.
- The drawn caret: use the native caret, `selectionColor="#2de2ff"`.
- `role="status"` live regions: iOS has no live region; call `AccessibilityInfo.announceForAccessibility` for verdicts and rewards.
- `margin: auto` spacers: a `flex: 1` view.
- Tab labels and icons are the system's (SF Pro, SF Symbols), not Barlow.
- Sheet fill, corners, grabber and the 0.66 dimmer are the system's; only the content in 5.23 is ours.

**Line heights**: on RN 0.88 iOS a `lineHeight` below the font's own (1.2 x size for Barlow) takes the excess off the ascent, so the baseline sits at `lineHeight - 0.2 x size`, and Barlow's capitals need 0.71 x size above it. Display line heights are therefore at least 0.92 x the size (96/90, 60/56, 54/50, 40/37, 32/30, 36/34 on the price plate). Check on the first device build; the italic's last digit inside any clipping box still needs its `paddingRight`.

- Busy and loading: always the drawn ring `Spinner` (`src/components/spinner.tsx`, path `M12 3a9 9 0 1 0 9 9`, 800ms linear), never `ActivityIndicator`. `MessageBlock` loading: 24, stroke 3.4, white, centred, labelled with the title or "Loading".
- Numbers: every count that can pass 999 is printed through `num()` (`src/lib/format.ts`, "2,800"), in text and in VoiceOver labels. `RollingNumeral` formats its own value.
