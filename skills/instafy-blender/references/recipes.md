# Measured parts with JSON

For simple assemblies write a short recipe JSON file in the workspace, using an unused name. Use the confirmed dimensions. Explain any defaults. See `examples/radio.json` for an assembly.

```json
{"parts":[{"name":"Shelf","shape":"box","size":[240,110,12],"center":[0,0,6],"color":"#315966","bevel":2}]}
```

- Use 1–96 unique, readable part names up to 48 characters. Use one solid color per part. Choose `box`, `cylinder` or `turned`.
- Measurements are millimetres in Blender XYZ order, with Z up and front at negative Y. Size is the local width, depth and height before rotation, from 0.1 to 10,000 mm each. A cylinder runs along Z. Its first two dimensions are diameters. Center is absolute. Optional `rotation` is XYZ degrees. Optional `bevel` is a radius up to 49% of the smallest dimension.
- Use only simple filenames at the workspace root. For a recipe named `shelf.json`, run `blend-scene build shelf.json shelf`. Choose an unused output stem. The command creates a new editable scene, a GLB and a small scene record.
