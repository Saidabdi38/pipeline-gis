Pipeline thickness default detection fix

- Fixed line type detection so names like M1_L1_A or M1/L1/A are treated as sublines.
- Main-line default thickness remains 4.
- Subline default thickness remains 2.
- Saved custom thickness still overrides defaults.
- Applied to Configuration form, normal Pipeline Map renderer, and PDF Report Map renderer.
- No CSS files were added.
