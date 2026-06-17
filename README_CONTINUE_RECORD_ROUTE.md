# Continue Record Route update

This update adds a new Continue Record Route page while keeping the existing Record Route and Import GPS Route pages unchanged.

Added:
- `/continue-record-route/` page
- Menu item under Pipelines: Continue Record Route
- Existing route GPS point loader endpoint: `/api/route-points/<id>/`
- Mobile GPS continuation mode using the same Record Pipeline Route design and CSS

Behavior:
- Select Main Line and an existing route/subline.
- Previous GPS points load onto the map.
- Saved point count and total length show the existing route values.
- Press Start Continue Recording to append new GPS points to the same route.
- Length recalculates from all saved points.
