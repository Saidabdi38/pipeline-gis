# Subline full label source fix

This update makes Pipeline Map and PDF Report Map use a server-provided `map_label` for each pipeline.

It preserves full subline suffixes such as `L9/A` and `L17/A` instead of shortening them to `L9` or `L17`.

No duplicate CSS was added.
