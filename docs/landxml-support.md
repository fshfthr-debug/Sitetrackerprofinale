# LandXML support in SiteTrackerPro

LandXML import/export is intentionally limited to a tested subset. It is an interoperability aid, not a full LandXML implementation.

## Supported on import

- `LandXML` root
- `Alignments` / `Alignment`
  - `CoordGeom`
    - `Line`
    - `Curve` (uses `Start`, `End`, and `Center` when present; otherwise derives the centre from chord and radius)
    - `Spiral` (clothoid using `length`, `radiusStart`, `radiusEnd`, `rot`, and `dirStart` or a `PI` point)
- `Profiles` / `Profile`
  - `PVI` points
  - grade segments derived between consecutive PVI points
- `Surfaces` / `Surface`
  - `Pnt` elements with x/y/z values

## Supported on export

- Alignments: tangents, circular curves, and clothoid spirals
- Profiles: PVI points
- Surfaces: TIN point lists

## Unsupported or ignored

- Full LandXML schema validation
- DTD or external entities
- CRS and unit conversion
- Vertical curves and superelevation
- Road assemblies, corridors, and quantities
- Breaklines, boundaries, and holes in surfaces
- Most metadata and provenance elements
- Unknown elements are ignored and may produce warnings

## Known limitations

- Coordinates are imported as drawing coordinates; no CRS transformation or unit rescaling is performed.
- Inconsistent geometry produces warnings instead of a hard failure.
- Spiral end points are checked against the calculated end point and warned about when they differ.
- Curves use the supplied centre when available; otherwise the centre is derived from the chord and radius.

## Security notes

The XML parser is a small dependency-free parser. It does not resolve DTDs or external entities. It only decodes the predefined XML entities.
