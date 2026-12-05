# Pictograms for equipment and utensils, legible in 1-bit at 1 m

No open icon set covers the 22 pictures the corpus needs: the best match by name is 4 of the 8 equipment kinds and 5 of the 17 utensils, none has a fryer, an air fryer or a grater, and 10 of the 17 utensils have no icon in any set checked, so every option with pictures means drawing most of them. Read from 1 m on the terminal's 124 ppi panel, a pictogram needs at least 23 px of height under the one public rule found (16 arcmin of visual angle) and 32 to 35 px to reach that rule's preferred range; an SVG passes evey's renderer only when `shape-rendering` turns anti-aliasing off (`crispEdges`), and its strokes stay even only at sizes that make the stroke a whole number of pixels (measured). Cooking for Engineers' footer says its tabular recipe notation is "Patent Pending", and no US patent or published application on it was found. This note is for [the ticket that judges pictures on the panel][i77], and it ends in options, not a decision.

Checked 2026-12-05. Facts come from each icon set's repository read at the pinned commit linked below (licence file, README and the list of icon names), from standards read in full or in their public previews, journal abstracts, the US patent office's search and manual, and the sites' own pages. "Measured" marks renders made for this note through evey's renderer in the `verify` image (Chromium 156.0.8078.129) with a hand-drawn test shape, not an icon from any set. "My reading" marks interpretation and "my arithmetic" a calculation. Nothing here is legal advice. Anything not confirmed is marked UNVERIFIED and collected at the end. This note answers [the research ticket][i74]. Whether a picture helps a cook understand a step is option 7 of [unfamiliar-words-novice-cook.md][words] and is not repeated here; this note covers whether a picture can be read and where it would come from.

**How strong the evidence is.** Strong on licences and on which icons each set has: read from source at pinned commits. Coverage is counted by icon name, alias and tag, not by eye, and no icon was judged on the panel, so a count says a picture exists, not that it reads at 1 m. Medium on size: one public standard gives a visual-angle rule for pictorial symbols, the ISO clauses on symbol size are paywalled, and the studies found are of road signs, read as abstracts; none tests kitchen pictograms or a 1-bit panel. Medium on 1-bit: vendors' design guides and this note's renders of one test shape, on no panel. Thin on rights over the layout: a footer claim, a search of one patent office and that office's general rules.

## Icon sets

Equipment is counted against the eight kinds in `equipmentKinds` [recipe]; which five the corpus uses was not read. Utensils are counted against the 17 in the private store, as a count only ([ADR 0001][adr1]). "In an MIT repo" is my reading of each licence.

| Set, as pinned | Equipment, of 8 | Utensils, of 17 | Format | Grid and stroke | Licence | In an MIT repo | Attribution |
|---|---|---|---|---|---|---|---|
| Tabler Icons 3.55.0 [tabler-readme] | 2: microwave, rice cooker (`cooker`, tagged rice-cooker [tabler-cooker]) | 2 | SVG: 5,525 outline, 1,373 filled | "24x24 grid with a 2px stroke" | MIT [tabler-lic] | Yes, with its notice | Copyright and permission notice |
| Lucide 1.88.0 [lucide-dp] | 2: pot, microwave | 1 | SVG: 2,181, outline only | 24 × 24 canvas, 2 px stroke, round caps and joins | ISC, and MIT for the icons taken from Feather [lucide-lic] | Yes, with its notice | Copyright and permission notice |
| Phosphor 2.1.1 [phosphor-readme] | 2: pot, oven | 1 | SVG: 1,512 icons in each of six weights, one of them filled | 256-unit viewBox (one file read); grid not stated in the README | MIT [phosphor-lic] | Yes, with its notice | Copyright and permission notice |
| Material Symbols [ms-readme] | 4: frying pan (`skillet`), pot (`stockpot`), oven, microwave | 1 | Variable font in three styles, static icons beside it; 4,304 names | Axes for fill, weight 100 to 700, grade and optical size 20 to 48 px; "only the 20 and 24 px versions are designed with perfect pixel-grid alignment" | Apache-2.0 [ms-lic] | Yes, as Apache-2.0 files: ship the licence, mark changed files | Keep its notices |
| Remix Icon 4.9.1 [remix-readme] | 0 | 1 | SVG: 3,200+ in line and fill | "24x24 grid" | Remix Icon License v1.0, its own text since January 2026 [remix-lic]; 4.8.0 was Apache-2.0 [remix-old] | Its section 9 allows it; the icons stay under its terms, which forbid reuse in an icon library. Not an open-source licence | "appreciated but not required"; keep notices |
| Font Awesome Free 7.3.1 | 0 | 2 | SVG and fonts: 2,001 solid, 273 regular | Not read | Icons CC BY 4.0, fonts OFL 1.1, code MIT [fa-lic] | Yes, as CC BY 4.0 files | Required; the comment embedded in each file is "sufficient", and it asks that the comments stay |
| OpenMoji 17.0.0 [om-readme] | 2: frying pan (`cooking`, tagged egg and pan), pot (`pot of food`) | 1 | SVG and PNG, colour and black; 4,495 black SVGs | Emoji drawings; grid not read | CC BY-SA 4.0 [om-lic] | As separate files, yes; anything redrawn from them stays CC BY-SA | Required: credit and licence |
| Noto Emoji, monochrome [noto-readme] | As OpenMoji (inference: the same Unicode emoji) | As OpenMoji (inference) | Variable font, weight 300 to 700 [noto-meta] | Font glyphs | OFL 1.1 [noto-ofl] | Yes, bundled with its notice and licence | Copyright notice and licence in each copy |
| Pictogrammers MDI, master of 2025-01 | 3: pot, oven (`stove`, alias oven), microwave | 3 | SVG: 7,447, filled, some with outline variants | 24-unit viewBox (one file read) | "Pictogrammers Free License": icons Apache-2.0 or "their respective licenses" [mdi-lic] | Yes for the Apache-2.0 icons; the file does not say which icons are not | Keep notices |
| Game-icons, master [gi-readme] | 4: pot, small pot (`saucepan`), oven (`chicken-oven`, `gas-stove`), rice cooker | 5 | SVG: 4,239 filled silhouettes, "white foreground on a black background" | 512-unit viewBox (one file read) | CC BY 3.0, CC0 for two of its authors, by author folder [gi-lic] | Yes, as CC BY 3.0 files | Required: "Icons made by {author}"; the equipment matches alone come from two authors |
| Fluent UI System Icons [fluent-list] | 2: oven, microwave | 0 | SVG: regular and filled | Drawn per size: the oven at 20, 24, 32 and 48 px, the microwave at 16 and 20 | MIT [fluent-lic] | Yes, with its notice | Copyright and permission notice |
| IconPark [ip-readme] | 3: pot, oven, microwave | 2 | SVG: 2,658, outline and filled themes | "48x48 grid, using SVG stroke" | Apache-2.0 [ip-lic] | Yes, as Apache-2.0 files | Keep notices |
| MingCute [mc-readme] | 2: pot, rice cooker (`electric-cooker`) | 1 | SVG: 2,263 in regular and filled | "24 × 24 grid", "2 px stroke" | Apache-2.0 | Yes, as Apache-2.0 files | Keep notices |
| Streamline, free set [sl-readme] | 2: pot (on a hob), microwave | 2 | SVG | Not read | CC BY 4.0, stated in the README; no licence file | Yes, as CC BY 4.0 files | Required: credit and a link to its site |

Across all 14: no fryer, no air fryer, no grater; a spatula in four (Tabler, Fluent, MingCute, Streamline), none called wooden; 7 of the 17 utensils have an icon somewhere and 10 have none. The nearest things to the gaps are a wok in Game-icons and `multicooker` in Material Symbols.

Ruled out, or weakened:

- **Solar**: no licence file or statement in its repository; the README says only "free" [solar-readme]. Iconify's index labels it CC BY 4.0 [iconify], which is not its author's word, so it is unclear in [ADR 0001][adr1]'s sense. By name it has none of the eight kinds and 3 of the 17 utensils.
- **Noun Project**: a licence per icon (public domain, CC BY 3.0 with credit to its creator, or paid); its terms prohibit "large scale copying of Content", public-domain icons included, and there is no repository to pin [noun].
- **IconPark**: its repository is archived, last pushed in February 2023.
- **Remix Icon**: usable under its own terms, but it has none of the eight kinds, and its licence is its own text, not an open-source licence.
- **The emoji sets**: two kinds, and both are named as food being cooked, not as equipment.

## Size at 1 m

Inputs: viewing distance 1 m; panel 800×480 over 7.5″, so √(800² + 480²) ÷ 7.5 = 124.4 ppi and 0.204 mm per pixel; 1 arcmin at 1 m is 1000 mm × tan(1/60°) = 0.291 mm, or 1.42 px (my arithmetic).

| Rule | Asks for | Height at 1 m | Pixels, rounded up |
|---|---|---|---|
| FAA floor, information "not critical to the task" [faa] | 10 arcmin | 2.9 mm | 15 |
| FAA floor, "when readability is important" [faa] | 16 arcmin | 4.7 mm | **23** |
| FAA preferred [faa] | 22 to 24 arcmin | 6.4 to 7.0 mm | **32 to 35** |
| Playdate's smallest player sprite, taken as pixels [playdate] | 32 px | 6.5 mm on this panel (22.5 arcmin) | 32 |
| German workplace safety signs [asr] | 25 mm at 1 m | 25 mm (86 arcmin) | 123 |

On a 24-unit grid, 24 px is 16.8 arcmin, 36 px is 25.3 and 48 px is 33.7 (my arithmetic). The owner read the process grid's 3.1 mm type at 1 m and not its 2.5 mm type [i21]: 3.1 mm is a 15 px font size, 10.5 arcmin for the whole em and less for the letters, so on this panel text was read at or under the FAA's 10 arcmin floor. My reading: 23 px is the floor to design to, 32 to 36 px the size to try first, and the safety-sign figure an upper bound from a different job (any worker, any light, a warning). Confidence is medium for the angle rule and low for whether an unfamiliar utensil's shape is recognised at that size: no source tests that, and it is what [the panel check][i77] decides.

## Options

**1. No pictures: names in type.** Nothing to draw, license or maintain, and nothing new in the repo. The sources that set sizes also say a symbol that is not understood alone needs words beside it [iso9186-1] [faa], so a name is needed in every option; this one stops there. It costs the glance: on road signs, symbols were identified from about twice the distance of text [kline93]. What a picture adds to understanding is weighed in [the note on unfamiliar words][words].

**2. An outline set as the base, the rest drawn in its style.** Tabler or Lucide: MIT or ISC, a 24-unit grid, a 2 px stroke, and Lucide publishes the drawing rules to follow for the gaps [lucide-dp]. Tabler has 2 of the 8 kinds and 2 of the 17 utensils, Lucide 2 and 1, so 18 or more of the 22 are still drawn here. Thin outlines are the style most exposed to 1-bit: a stroke that lands off the pixel grid changes weight (measured, below).

**3. Filled shapes as the base, the rest drawn to match.** Game-icons has the widest cover (4 of 8, 5 of 17) and Material Symbols 4 of 8 with a fill axis; MDI has 3 of 8. Signs redrawn to survive blur were seen from farther than standard ones [kline93], and a filled shape has no stroke to go uneven (my reading). Game-icons means CC BY 3.0 files with a credit per author, drawn on 512 units; Material Symbols is a font first, and the text path was not measured with it.

**4. Draw all 22 as SVG on one grid.** No licence, no credit, no third-party files, and one style across equipment and utensils. Lucide's rules give the constraints (24 units, 2-unit strokes, 2 units between elements, on the grid); a text editor or Inkscape is enough, and the files go through the renderer that already exists. The cost is the drawing and the rounds on the panel.

**5. Draw all 22 as 1-bit bitmaps at native size.** What Flipper Zero and u8g2 ship: a bitmap per size, so each pixel is chosen when drawing and nothing depends on how Chromium rasterises a shape. One bitmap serves one size, so a second size on the session start or the step screen is a second drawing, as is a denser panel.

**Whichever option.** Files from a set kept in the repo are a new dependency in [ADR 0009][adr9]'s sense; options 1, 4 and 5 add none. Pictures can cover only the kinds that read well, with names alone for the rest. No option is proven until a picture has been read at 1 m on the panel [i77].

## Findings

### Size and recognition

- **The one public rule in visual angle.** The FAA's Human Factors Design Standard, HF-STD-001B (2016): "The height of alphanumeric characters and geometric or pictorial symbols shall subtend a visual angle of at least 10 min arc for information not critical to the task or not time critical and 16 min arc for information critical to the task or when readability is important as measured from the longest anticipated viewing distance, with 22-24 min of arc preferred" (5.3.1.7.10) [faa]. The same standard says "Iconic representation shall not be used if display resolution is low" (5.6.13.3.2), that each icon "should have a text label" (5.6.13.3.4), and that icons "should be simple line drawings that suggest the physical object or operation they represent" (5.6.13.3.7). It does not say what counts as low.
- **A safety-sign table gives far larger sizes.** Germany's workplace rule ASR A1.3 (2013, last amended 2022) defines recognition distance as the greatest distance at which a safety sign is still legible and recognisable in shape and colour (3.16). Its Table 3, on page 10 of the PDF linked from the page, preferred sizes for lit signs, gives for 1 m a prohibition or mandatory sign 25 mm across, a warning sign 50 mm along its base, and letters 4 mm high; for 0.5 m, 12.5 mm, 25 mm and 2 mm [asr]. For the round signs that is a distance of 40 times the diameter (my arithmetic).
- **ISO defines the ratio and sells the numbers.** ISO 3864-1 defines the factor of distance z as the "relationship between the height (h) of a sign and the observation distance (l)", z = l/h, and its Annex A is titled "Relationship between dimensions of safety signs and distance of observation"; the annex is not in the public preview [iso3864]. ISO 7001 has a clause 4.1 "Size", also not public, and says its symbols "can be used in conjunction with text to improve comprehension" [iso7001].
- **ISO tests two things separately.** ISO 9186-1 tests comprehension: "what proportion of people can comprehend a graphical symbol correctly"; when a symbol cannot be made to work alone, "it might be necessary to present a graphical symbol together with supplementary text" [iso9186-1]. This is the preview that [the note on unfamiliar words][words] lists as unread; its pass mark is still not public. ISO 9186-2 tests whether a symbol's parts can be made out, a need that arises "when the symbol subtends a small visual angle (due to small symbol size and/or large viewing distance)"; the method is to show the symbol and "have them describe what they see" [iso9186-2]. Both are within reach of one owner and one panel (my reading).
- **ISO has a part on turning equipment symbols into icons.** ISO 80416-4 has clauses on cell sizes, line drawing, alternative versions by resolution, filled areas and distinguishability; only its informative front matter is public [iso80416].
- **Road signs: symbols beat text at distance, and blur-proof symbols beat both.** Icon signs "were visible at much greater distances than were text signs", with "considerable variability from one icon sign to another" in comprehension [kline90]. Standard symbolic signs were identified at "about two times" the distance of text signs, and signs redesigned with "an optical blur (i.e., low-pass) approach in order to avoid higher spatial frequencies" beat both [kline93]. On variable message signs a single word was read from farther than a pictogram, and the outcome depends on "the particular design and size of critical details in letters and pictograms" [roca18]. All three are abstracts.

### Surviving 1-bit

- **The renderer rejects grey; it does not threshold.** `toBitmap` throws on any pixel that is not pure black or white [renderer]. The ticket says an SVG "is thresholded, not hinted"; the code is the source of truth, so a pictogram must be drawn with no grey pixel at all.
- **`crispEdges` is what makes an SVG pass (measured).** A 24-unit test shape (a pot: a rounded rectangle, short lines and a circle, plus one diagonal; stroke 2, round caps and joins) failed with the default `shape-rendering` and with `geometricPrecision` at 24, 32, 36, 48 and 64 px, for example `pixel (19, 11) is rgb(62, 62, 62), not black or white`. With `crispEdges` or `optimizeSpeed` it rendered with no grey at all five sizes, with strokes of 1, 1.5, 2 and 3 units at 48 px, and as an `<img>`. The SVG specification only permits this: with `crispEdges` "the user agent might turn off anti-aliasing for all lines and curves" [svg2]. It therefore holds for the Chromium the image pins; after an upgrade, the renderer's own check is what would show a change (my reading).
- **Even strokes need a whole number of pixels per stroke (measured).** At 24 px every stroke was 2 px and the shape symmetric. At 36 and 48 px strokes were 3 and 4 px, with round caps and corners a pixel off on one side. At 32 px, where a 2-unit stroke is 2.67 px, strokes came out 2 or 3 px and the circle lopsided. So a 24-unit drawing with a 2-unit stroke suits 24, 36 and 48 px, and is exact only at 24 (my reading).
- **Fill against outline: the sources pull both ways.** The FAA asks for "simple line drawings" [faa]; the road signs that won were redrawn to lose fine detail [kline93]; Tabler, Phosphor, Remix, MingCute and Fluent ship both. No source compares the two in 1-bit at this size. My reading: a filled shape has no stroke to come out uneven, and an outline keeps inner detail such as a lid.
- **Lucide's rules are written for this.** A 24 × 24 canvas, "Strokes **must** be 2 pixels wide", "Distinct elements **must** have at least 2 pixels of visual spacing between them", inner gaps of at least 2 pixels, and geometry aligned "to the pixel grid when possible" so icons "look sharp at small sizes, including on low-density displays". Its density check is the road-sign finding as a habit: "View the icon at its intended size and blur it. Areas that turn dark may have too much detail" [lucide-dp].
- **Playdate, a pocket-sized 1-bit panel at 173 ppi.** "A reasonable minimum size for your player sprite is somewhere around 32 × 32 pixels", and "We recommend that you make your font strokes at least 2 pixels thick. Thinner fonts will be rather wispy" [playdate].
- **TRMNL, e-paper frames from a browser.** Grey pixels "are forced to become either fully black or fully white", leaving text "randomly bold or distorted" [trmnl-pixel]. Its small image classes cap width at 80 and 40 px, and its outline utility for vector images has strokes of 1 to 3 px [trmnl-image] [trmnl-stroke].
- **Two monochrome projects ship a bitmap per size.** Flipper Zero's app icon is a "`.png` file, 1-bit color depth, 10x10px" [flipper]. u8g2 ships the Open Iconic set as bitmaps of 8, 16, 32, 48 and 64 px [u8g2].

### Licences

- **What evey's own rules ask.** "Code under a noncommercial or unclear licence is never copied", and "Adapted code cites its source and licence" [adr1]. "Adding another dependency is a roadmap decision" [adr9].
- **Remix Icon changed licence in January 2026.** Version 4.8.0 carries Apache-2.0 [remix-old]; 4.9.1 carries "Remix Icon License v1.0", which forbids selling the icons alone, building "a competing icon library" and logo use, and says projects under permissive licences may include the icons provided "The Icons themselves remain governed by this License" [remix-lic].
- **Font Awesome Free is three licences.** "Icons: CC BY 4.0", "Fonts: SIL OFL 1.1", "Code: MIT"; "Attribution is required", and the downloaded files "already contain embedded comments with sufficient attribution" [fa-lic].
- **Game-icons credits by author.** "Icons provided under the Creative Commons 3.0 BY or CC0 if mentioned below. Each sub-folders in this archive correspond to a different contributor", and "Please, include a mention "Icons made by {author}" in your derivative work" [gi-lic].
- **OpenMoji's share-alike reaches redrawn versions.** Adapted material must carry "a Creative Commons license with the same License Elements" (3.b.1) [om-lic]; the README asks for "All emojis designed by OpenMoji – the open-source emoji and icon project. License: CC BY-SA 4.0" [om-readme].
- **Fonts and Apache-2.0 files.** OFL 1.1 lets a font be "bundled, redistributed and/or sold with any software, provided that each copy contains the above copyright notice and this license" [noto-ofl]. Apache-2.0 asks for a copy of the licence and "prominent notices" on changed files (section 4) [ms-lic].

### Drawing our own

- **Tools.** Lucide's contributor guide has pages for Figma, Illustrator, Inkscape and Affinity Designer beside its design rules [lucide-guides]. An SVG written by hand needs none: this note's test shape, a pot, is three elements, and it went through the existing renderer unchanged (measured). A 1-bit bitmap needs any editor that saves a 1-bit PNG [flipper].
- **Effort.** No source read gives a time per pictogram. My estimate, not a finding: a first pass of 22 simple shapes is about a day, and the larger and unknown cost is the rounds of reading them on the panel and redrawing [i77]. Set icons do not remove that cost: none was designed for 1 m in 1-bit, and Material Symbols says of itself that only two sizes sit on the pixel grid [ms-readme].

### The layout the process grid shares

- **The claim.** Cooking for Engineers' home page, About page, user agreement and article pages carry the footer "Tabular Recipe Notation Patent Pending (Michael Chu)" beside "All content published by CFE Enterprises, Inc. under license with copyright holders" [cfe]. The user agreement's own text claims the site's content and "look and feel" and does not mention the notation [cfe-terms]. No page read gives an application number.
- **What the notation is, in its author's words (2005).** "Ingredients are listed on the left most column. Actions are listed in subsequent columns to the right. The further right an action is listed, the later in time that action should take place", and "Actions span ingredients" [cfe-forum]. That is the process grid's layout (my reading). The site started in June 2004 [cfe-about], and its "recipe summaries" were tables by August 2004 [cfe-summaries].
- **Patent office records.** In the US Patent Public Search, across granted patents, published applications and the OCR back file, on 2026-12-05: inventor "Chu Michael" returns 872 documents, and none with the word recipe; inventor Chu with recipe, ingredient and cooking returns 5, none about a notation; the phrase "tabular recipe" returns 2, both about semiconductor process recipes (US 7,542,820 and US 2008/0188970) [ppubs].
- **What the absence can mean.** A provisional application allows "Patent Pending", is "not examined", lasts 12 months and then "automatically becomes abandoned" [uspto-prov]; provisional applications are not published, and neither is an application "recognized by the Office as no longer pending" [mpep1120]. A patent's term "ends on the date that is twenty years from the date on which the application for the patent was filed" [mpep2701]. My reading: a granted patent would be in the records searched, so none was granted if those searches are complete, and a patent from an application filed when the notation appeared, in 2004 or 2005, would have run out by 2025.
- **Copyright does not reach a layout.** "As a general rule, the Office will not accept a claim to copyright in "format" or "layout."" It "is uncopyrightable because it is a template for expression" [circ33]. The cells' words are another matter, and evey's are its own or the recipe author's.
- **Earlier use: 1985.** David Mundie's *Computerized Cooking* ("Copyright © 1985") treats a recipe as a tree of ingredients and operations: "no traditional recipe notation has been designed to bring out the essential tree structure of recipes". In its RxOL notation "The ingredients are still lined up in a nice column on the left, but the operations on them are immediately attached, hanging off to the right", and "A third option is to display the RxOL tree graphically in two dimensions" [mundie]. Its figure is a node-and-line tree, not a table of spanning cells. A reader of the Cooking for Engineers forum pointed to it in October 2005: "So I'd call RxOL a predecessor to the Tabular Recipe Notation" [cfe-forum].
- **Later use by others.** Recipe Grid, GPL-3.0, describes itself as "for describing recipes in a tabular form" and does not mention Cooking for Engineers in its README [recipe-grid].

## UNVERIFIED

- **ISO's numbers.** The distance factors in ISO 3864-1 Annex A, ISO 7001 clause 4.1, the pass criteria of ISO 9186, and every clause of ISO 80416-4 past the definitions are paywalled. ISO 7000 and IEC 60417, the registers of symbols for equipment that ISO 80416-4 names, were not opened; whether they hold symbols for an oven or a microwave, and on what terms, is unknown.
- **The standards behind the FAA rule** (MIL-STD-1472G, BSR/HFES 2002, ISO 9241-3) were not opened. NUREG-0700's host refused the request.
- **The papers' full texts.** The three road-sign studies were read as abstracts. Lindberg and Näsänen's 2003 study of icon size and search time (Displays 24(3), doi 10.1016/S0141-9382(03)00035-0) could not be opened at all.
- **Recognition on the panel.** No pictogram was read at 1 m on the terminal, and no set's icon was rendered.
- **Icon fonts in the renderer.** Whether Material Symbols or Noto Emoji come out with no grey through the text path was not measured.
- **Sets not swept.** Iconify indexed 289 sets on the day [iconify]; its API rate-limited the sweep, so candidates were found by name and read from their own repositories. A set outside the table may cover more. IconOven's free set is MIT by its site [iconoven], and its icon names were not read. Flaticon's and Icons8's terms pages refused the request.
- **The corpus's five kinds.** Which five of the eight equipment kinds the corpus uses was not read; the counts are against all eight.
- **The patent claim.** Whether an application for the notation was ever filed is unknown: an unpublished one leaves no public record. Only the US office was searched; Espacenet refused the request, and the search was by inventor name and text, not by assignee.
- **Solar's licence** is stated nowhere in its repository. Streamline's own licence page was rate-limited; its README was read.

## Sources

Links to repositories are pinned to the commit or tag read. The ISO previews and the ASR page were read in a browser; they refuse plain requests. The three abstracts were read through NCBI's E-utilities, for the same records the links show.

[i74]: https://github.com/gariasf/evey/issues/74
[i77]: https://github.com/gariasf/evey/issues/77
[i21]: https://github.com/gariasf/evey/issues/21
[adr1]: ../adr/0001-the-repo-is-public-recipe-content-stays-out.md
[adr9]: ../adr/0009-the-server-is-typescript-on-node-rendering-with-headless-chromium.md
[words]: unfamiliar-words-novice-cook.md
[recipe]: https://github.com/gariasf/evey/blob/f310b3c29034731c54cd054eb972528a1f4d4e05/server/recipe.ts
[renderer]: https://github.com/gariasf/evey/blob/f310b3c29034731c54cd054eb972528a1f4d4e05/server/renderer.ts

[faa]: https://hf.tc.faa.gov/publications/2016-12-human-factors-design-standard/full_text.pdf
[asr]: https://www.baua.de/DE/Angebote/Regelwerk/ASR/ASR-A1-3.html
[iso3864]: https://www.iso.org/obp/ui/en/#iso:std:iso:3864:-1:ed-2:v1:en
[iso7001]: https://www.iso.org/obp/ui/en/#iso:std:iso:7001:ed-4:v1:en
[iso9186-1]: https://www.iso.org/obp/ui/en/#iso:std:iso:9186:-1:ed-2:v1:en
[iso9186-2]: https://www.iso.org/obp/ui/en/#iso:std:iso:9186:-2:ed-1:v1:en
[iso80416]: https://www.iso.org/obp/ui/en/#iso:std:iso:80416:-4:ed-1:v1:en
[kline90]: https://pubmed.ncbi.nlm.nih.gov/2074112/
[kline93]: https://pubmed.ncbi.nlm.nih.gov/8509103/
[roca18]: https://pubmed.ncbi.nlm.nih.gov/29320216/
[svg2]: https://www.w3.org/TR/SVG2/painting.html#ShapeRenderingProperty
[playdate]: https://help.play.date/developer/designing-for-playdate/
[trmnl-pixel]: https://github.com/usetrmnl/trmnl-framework/blob/4f6b617c7b3bfbc663dfc12e1b96d96dd55da82e/public/framework/docs/3.4/pixel_perfect.md
[trmnl-image]: https://github.com/usetrmnl/trmnl-framework/blob/4f6b617c7b3bfbc663dfc12e1b96d96dd55da82e/public/framework/docs/3.4/image.md
[trmnl-stroke]: https://github.com/usetrmnl/trmnl-framework/blob/4f6b617c7b3bfbc663dfc12e1b96d96dd55da82e/public/framework/docs/3.4/image_stroke.md
[flipper]: https://github.com/flipperdevices/flipperzero-firmware/blob/b5c0f5945306c3852e3d9003c35bbc7d2a6b9242/documentation/AppManifests.md
[u8g2]: https://github.com/olikraus/u8g2/wiki/fntgrpiconic
[tabler-readme]: https://github.com/tabler/tabler-icons/blob/61253b1946364dd4bb187b423eb43ff5b52ed8fd/README.md
[tabler-lic]: https://github.com/tabler/tabler-icons/blob/61253b1946364dd4bb187b423eb43ff5b52ed8fd/LICENSE
[tabler-cooker]: https://github.com/tabler/tabler-icons/blob/61253b1946364dd4bb187b423eb43ff5b52ed8fd/icons/outline/cooker.svg
[lucide-dp]: https://github.com/lucide-icons/lucide/blob/2f44fd7ca3943a86f73de4416ab316c8261eb232/docs/contribute/icons/design-principles.md
[lucide-guides]: https://github.com/lucide-icons/lucide/tree/2f44fd7ca3943a86f73de4416ab316c8261eb232/docs/contribute/icons
[lucide-lic]: https://github.com/lucide-icons/lucide/blob/2f44fd7ca3943a86f73de4416ab316c8261eb232/LICENSE
[phosphor-readme]: https://github.com/phosphor-icons/core/blob/2b75f3ad12b420c9504ef05df8d2564a28f8500e/README.md
[phosphor-lic]: https://github.com/phosphor-icons/core/blob/2b75f3ad12b420c9504ef05df8d2564a28f8500e/LICENSE
[ms-readme]: https://github.com/google/material-design-icons/blob/10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7/README.md
[ms-lic]: https://github.com/google/material-design-icons/blob/10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7/LICENSE
[remix-readme]: https://github.com/Remix-Design/RemixIcon/blob/39eab8b69cadaa47e1bed6a41777b1cd22227c74/README.md
[remix-lic]: https://github.com/Remix-Design/RemixIcon/blob/39eab8b69cadaa47e1bed6a41777b1cd22227c74/License
[remix-old]: https://github.com/Remix-Design/RemixIcon/blob/8e543a8983790c20d7d8c696ae74023c69f379b7/License
[fa-lic]: https://github.com/FortAwesome/Font-Awesome/blob/14c65a3747d0f3b751f15831fc719236aea8729d/LICENSE.txt
[om-readme]: https://github.com/hfg-gmuend/openmoji/blob/f9fc506a3f913be9897ab0181d611d4c910a4104/README.md
[om-lic]: https://github.com/hfg-gmuend/openmoji/blob/f9fc506a3f913be9897ab0181d611d4c910a4104/LICENSE.txt
[noto-readme]: https://github.com/googlefonts/noto-emoji/blob/e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e/README.md
[noto-ofl]: https://github.com/google/fonts/blob/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/notoemoji/OFL.txt
[noto-meta]: https://github.com/google/fonts/blob/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/notoemoji/METADATA.pb
[mdi-lic]: https://github.com/Templarian/MaterialDesign/blob/2424e748e0cc63ab7b9c095a099b9fe239b737c0/LICENSE
[gi-readme]: https://github.com/game-icons/icons/blob/82d948812bfe3f269ef8f731dcdb07b08160edc4/README.md
[gi-lic]: https://github.com/game-icons/icons/blob/82d948812bfe3f269ef8f731dcdb07b08160edc4/license.txt
[fluent-list]: https://github.com/microsoft/fluentui-system-icons/blob/a3de63245b4fa49c30e20d9838593a105affe774/icons_regular.md
[fluent-lic]: https://github.com/microsoft/fluentui-system-icons/blob/a3de63245b4fa49c30e20d9838593a105affe774/LICENSE
[ip-readme]: https://github.com/bytedance/IconPark/blob/8dc132da4c85671ba6a5962c87aa2bdafbf158e9/README.md
[ip-lic]: https://github.com/bytedance/IconPark/blob/8dc132da4c85671ba6a5962c87aa2bdafbf158e9/LICENSE
[mc-readme]: https://github.com/mingcute-design/mingcute-icons/blob/9dc7d3ad074fb16477096a6a8109a6467d0e2fe3/README.md
[sl-readme]: https://github.com/webalys-hq/streamline-vectors/blob/52d750c9ce051e51cb181b7a78932120c48541d0/README.md
[solar-readme]: https://github.com/480-Design/Solar-Icon-Set/blob/44017167688b49109d88ae6a98979b23d8950db0/README.md
[noun]: https://thenounproject.com/legal/
[iconify]: https://api.iconify.design/collections
[iconoven]: https://iconoven.com/

[cfe]: https://www.cookingforengineers.com/
[cfe-about]: https://www.cookingforengineers.com/article/138/About-Cooking-For-Engineers
[cfe-terms]: https://www.cookingforengineers.com/article/190/User-Agreement
[cfe-summaries]: https://www.cookingforengineers.com/article/29/Recipe-Summaries-Standards-and-Microsoft
[cfe-forum]: https://www.cookingforengineers.com/forums/viewtopic.php?p=1465
[ppubs]: https://ppubs.uspto.gov/basic/
[uspto-prov]: https://www.uspto.gov/patents/basics/apply/provisional-application
[mpep1120]: https://www.uspto.gov/web/offices/pac/mpep/s1120.html
[mpep2701]: https://www.uspto.gov/web/offices/pac/mpep/s2701.html
[circ33]: https://www.copyright.gov/circs/circ33.pdf
[mundie]: http://web.archive.org/web/20050117090618/http://www.anthus.com:80/Recipes/CompCook.html
[recipe-grid]: https://github.com/mossblaser/recipe_grid/blob/9c1690b03f604f4e0272e7013268d0c0b06bf80a/README.rst
