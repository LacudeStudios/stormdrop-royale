# Third-party art packs (CC0)

Free ("Standard") versions by Quaternius, all CC0 1.0 (public domain, no credit required):

| Pack | Where | Used for |
|---|---|---|
| Universal Animation Library | https://quaternius.itch.io/universal-animation-library | clips |
| Universal Animation Library 2 | https://quaternius.itch.io/universal-animation-library-2 | clips (tree chop, drink, hit) |
| Universal Base Characters | https://quaternius.itch.io/universal-base-characters | bodies, eyes, brows, hair |
| Modular Character Outfits - Fantasy | https://quaternius.itch.io/modular-character-outfits-fantasy | Peasant and Ranger outfits |

The zips (~430 MB) go in `downloads/` and are extracted to `extracted/` (both git-ignored):

```
unzip downloads/UAL1_Standard.zip -d extracted
unzip downloads/UAL2_Standard.zip -d extracted
unzip downloads/UBC_Standard.zip -d extracted
unzip downloads/Outfits_Fantasy_Standard.zip -d extracted
```

Then `tools/blender/ubc_character.py` builds the game's characters from them.
