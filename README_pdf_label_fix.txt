PDF map label behavior fix:
- PDF no longer uses stale liveMapState rendered label positions.
- PDF fits to visible pipeline coordinates in the PDF frame instead of reusing the normal map viewport.
- PDF labels are regenerated after PDF fit/zoom using the same main/subline/repeat zoom rules.
- Sublines appear when the PDF map zoom is large enough, like the normal Pipeline Map.
- Existing CSS is used; no duplicate CSS files were added.
