# External IFC acceptance

Groundwork's in-app checks remain internal preflight and source-metadata checks. They are not an external geometry round trip. The separate acceptance command below exports synthetic IFC4 fixtures and opens them with pinned **IfcOpenShell 0.8.5**, using its EXPRESS validator and OpenCASCADE geometry kernel.

## Run

Use an isolated Python 3.12 environment; these packages are validation tools, not application dependencies:

```sh
python3 -m venv .ifc-validation
.ifc-validation/bin/python -m pip install -r scripts/ifc-validation-requirements.txt
GROUNDWORK_IFC_PYTHON="$PWD/.ifc-validation/bin/python" npm run test:ifc
```

On Windows, set `GROUNDWORK_IFC_PYTHON` to the environment's `Scripts/python.exe`. Install Node dependencies with `npm ci` first. CI installs the same pinned requirements, requires the check to pass and retains only synthetic evidence for 14 days. The command fails on missing tooling or any failed assertion.

## Measured contract

`scripts/generate-ifc-validation-fixtures.mjs` exports three synthetic files. The canonical file covers seven independently dimensioned products. Expected bounds and volumes come from the fixture dimensions.

| Product | Acceptance |
|---|---|
| Rectangular column, translated and rotated 90 degrees | World bounds, solid volume, IFC class and material |
| Circular column | Analytic profile radius, world bounds and faceted solid volume |
| Wall with a window and an unfilled void | Two host void relationships, one filling and net physical volume |
| Wall rotated 37 degrees on an upper level | The same opening checks, transformed bounds and storey assignment |
| Concave L-shaped slab rotated 30 degrees | Polygon solid volume, transformed bounds and level/base-offset placement |
| Legacy east room wall | Correct width/depth axes and world placement |
| Legacy room space | Bounds align with its shell; spatial decomposition under its storey |

The other two files contain successive revisions of a two-storey home with two 40 × 25 ft floor plates. The second revision moves an upper partition by 304.8 mm and reverses the order in which its storeys are listed. The reader checks six measured products per revision, storey placement and elevation, containment, wall-relative opening offsets, opening-relative door and window placements, and stable IFC identities across the reissue.

Every fixture also checks metre units, unique GUIDs and source IDs. The external reader writes and reopens each file and repeats the geometry and relationship checks. Planar bounds allow 0.1 mm. The tessellated circle allows 1 mm bounds and 0.005 m³ volume difference, and its analytic radius must agree to 1 nm. Other solid volumes allow 0.000001 m³. The command writes raw measurements, schema error counts and failure messages to `artifacts/ifc-interop/report.json`.

The expanded readback caught authored storeys duplicated as furnishing records, rounded elevations and opening placement detached from the host wall. Storey containment identities now derive from the stable storey ID. Authored voids follow the wall placement, and their fills follow the opening placement.

## Boundaries

Passing establishes this named reader/version and fixture contract. It does not establish Revit, Archicad, Solibri, arbitrary IFC import fidelity, every exported object, survey georeferencing, certification against an official MVD/IDS, or professional construction suitability. Each intended receiving application still needs representative project acceptance. The UI must continue to disclose unsupported/approximate coverage.

Reader API references: [IfcOpenShell geometry processing](https://docs.ifcopenshell.org/ifcopenshell-python/geometry_processing.html), [EXPRESS validation](https://docs.ifcopenshell.org/autoapi/ifcopenshell/validate/index.html).
