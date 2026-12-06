"""External IFC4 acceptance checks, not interoperability certification.

Uses pinned IfcOpenShell's EXPRESS validator and OpenCASCADE geometry kernel:
https://docs.ifcopenshell.org/ifcopenshell-python/geometry_processing.html
https://docs.ifcopenshell.org/autoapi/ifcopenshell/validate/index.html
Only processes synthetic files produced by generate-ifc-validation-fixtures.mjs.
"""
import json
import math
from pathlib import Path
import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.element
import ifcopenshell.util.placement
import ifcopenshell.util.shape
import ifcopenshell.util.unit
import ifcopenshell.validate

ROOT = Path("artifacts/ifc-interop")
report = {"reader": "IfcOpenShell", "version": ifcopenshell.version, "scope": "Synthetic IFC4 fixtures; schema, geometry, units, hierarchy, identity, authored hosts and properties.", "fixtures": [], "failures": []}


def check(condition, message):
    if not condition:
        report["failures"].append(message)


def source_details(product):
    return ifcopenshell.util.element.get_psets(product).get("Groundwork Source", {})


def check_hosted_openings(product, expected, label):
    if "voids" not in expected and "openings" not in expected:
        return []
    links = product.HasOpenings
    if "voids" in expected:
        check(len(links) == expected["voids"], f"{label} opening relationship count changed")
        check(sum(len(link.RelatedOpeningElement.HasFillings) for link in links) == expected["fills"], f"{label} filled/unfilled openings changed")
    if "openings" not in expected:
        return []
    observed = {source_details(link.RelatedOpeningElement).get("SourceId"): link for link in links}
    check(len(links) == len(observed), f"{label} duplicate opening source identity")
    check(set(observed) == {opening["id"] for opening in expected["openings"]}, f"{label} host opening IDs changed")
    relationships = []
    for reference in expected["openings"]:
        link = observed.get(reference["id"])
        if link is None:
            continue
        opening = link.RelatedOpeningElement
        check(link.RelatingBuildingElement == product and opening.is_a("IfcOpeningElement"), f"{label} opening host or class changed")
        check(opening.ObjectPlacement.PlacementRelTo == product.ObjectPlacement, f"{label} opening placement is detached from the host")
        local = opening.ObjectPlacement.RelativePlacement.Location.Coordinates
        offsets = [reference["offsetM"], 0., reference["sillM"]]
        check(all(abs(value - target) <= 1e-6 for value, target in zip(local, offsets, strict=True)), f"{label} opening offsets changed: {local}")
        fill_links = opening.HasFillings
        filled = "fillId" in reference
        check(len(fill_links) == int(filled), f"{label} incorrect fill on {reference['id']}")
        receipt = {"sourceId": reference["id"], "globalId": opening.GlobalId, "voidRelationshipGuid": link.GlobalId, "localOffsetM": list(local)}
        if filled and len(fill_links) == 1:
            fill = fill_links[0].RelatedBuildingElement
            check(source_details(fill).get("SourceId") == reference["fillId"], f"{label} opening fill identity changed")
            check(fill.ObjectPlacement.PlacementRelTo == opening.ObjectPlacement, f"{label} fill placement is detached from the opening")
            receipt.update({"fillSourceId": reference["fillId"], "fillGuid": fill.GlobalId, "fillRelationshipGuid": fill_links[0].GlobalId})
        relationships.append(receipt)
    return relationships


def check_storeys(model, fixture, stage):
    if "storeys" not in fixture:
        return []
    label = f"{fixture['name']} {stage}"
    storeys = model.by_type("IfcBuildingStorey")
    by_name = {storey.Name: storey for storey in storeys}
    check(len(storeys) == len(by_name) and set(by_name) == {expected["name"] for expected in fixture["storeys"]}, f"{label} storey layout changed")
    check(not any(source_details(product).get("SourceType") == "BUILDING_STOREY" for product in model.by_type("IfcFurnishingElement")), f"{label} contains spurious furnishing elements for storeys")
    readback = []
    for reference in fixture["storeys"]:
        if reference["name"] not in by_name:
            continue
        storey = by_name[reference["name"]]
        elevation = float(ifcopenshell.util.placement.get_local_placement(storey.ObjectPlacement)[2, 3])
        check(abs(elevation - reference["elevationM"]) <= 1e-6 and abs(storey.Elevation - reference["elevationM"]) <= 1e-6, f"{label} storey elevation changed for {storey.Name}: {elevation}")
        parent = ifcopenshell.util.element.get_aggregate(storey)
        check(parent is not None and parent.is_a("IfcBuilding"), f"{label} storey decomposition changed for {storey.Name}")
        readback.append({"name": storey.Name, "globalId": storey.GlobalId, "elevationM": elevation})
    return readback


def read_products(model, fixture, settings, stage):
    measurements = []
    for expected in fixture["products"]:
        label = f"{fixture['name']} {stage} {expected['id']}"
        try:
            product = model.by_guid(expected["guid"])
            check(product.is_a() == expected["type"], f"{label} IFC class changed")
            check(source_details(product).get("SourceId") == expected["id"], f"{label} lost its source identity")
            if expected.get("storey"):
                container = ifcopenshell.util.element.get_container(product)
                check(container is not None and container.Name == expected["storey"], f"{label} storey changed")
            if expected.get("aggregateStorey"):
                parent = ifcopenshell.util.element.get_aggregate(product)
                check(parent is not None and parent.is_a("IfcBuildingStorey") and parent.Name == expected["aggregateStorey"], f"{label} storey decomposition changed")
                check(not any(product in relation.RelatedElements for relation in model.by_type("IfcRelContainedInSpatialStructure")), f"{label} space is contained as an ordinary element")
            if expected.get("material"):
                material = ifcopenshell.util.element.get_material(product)
                check(material is not None and material.Name == expected["material"], f"{label} material changed")
            openings = check_hosted_openings(product, expected, label)
            if "radius" in expected:
                solid = product.Representation.Representations[0].Items[0]
                check(solid.SweptArea.is_a("IfcCircleProfileDef") and abs(solid.SweptArea.Radius - expected["radius"]) < 1e-9, f"{label} analytic circle radius differs")
            shape = ifcopenshell.geom.create_shape(settings, product)
            vertices = shape.geometry.verts
            bounds = [[min(vertices[axis::3]), max(vertices[axis::3])] for axis in range(3)]
            for axis in range(3):
                for side in range(2):
                    check(abs(bounds[axis][side] - expected["bounds"][axis][side]) <= expected.get("boundsTolerance", 1e-4), f"{label} world bounds differ on axis {axis}: {bounds[axis]}")
            volume = ifcopenshell.util.shape.get_volume(shape.geometry)
            check(math.isfinite(volume) and abs(volume - expected["volume"]) <= expected["volumeTolerance"], f"{label} physical volume differs: {volume} vs {expected['volume']}")
            measurement = {"sourceId": expected["id"], "globalId": product.GlobalId, "boundsM": bounds, "volumeM3": volume}
            if openings:
                measurement["hostedOpenings"] = openings
            measurements.append(measurement)
        except Exception as error:
            report["failures"].append(f"{label} external readback failed: {type(error).__name__}: {error}")
    return measurements


saved_guids = {}
settings = ifcopenshell.geom.settings()
settings.set("use-world-coords", True)
for fixture in json.loads((ROOT / "manifest.json").read_text())["fixtures"]:
    name = fixture["name"]
    source = ROOT / (name + ".ifc")
    model = ifcopenshell.open(str(source))
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, logger, express_rules=True)
    errors = [item for item in logger.statements if item["level"] == "error"]
    for item in errors:
        report["failures"].append(f"{name} schema: {item['message']} ({item.get('instance', '')})")
    check(model.schema == fixture["schema"], f"{name} unexpected IFC schema")
    check(ifcopenshell.util.unit.calculate_unit_scale(model) == 1, f"{name} length unit must be metres")
    guids = sorted(element.GlobalId for element in model.by_type("IfcRoot"))
    check(len(guids) == len(set(guids)), f"{name} IFC identities must be unique")
    if previous := fixture.get("previous"):
        check(saved_guids.get(previous) == guids, f"{name} IFC root identities changed across the measured revision")
    saved_guids[name] = guids
    storeys = check_storeys(model, fixture, "initial IFC")
    measurements = read_products(model, fixture, settings, "initial IFC")
    rewritten = ROOT / (fixture["name"] + "-ifcopenshell.ifc")
    model.write(str(rewritten))
    received = ifcopenshell.open(str(rewritten))
    check(sorted(element.GlobalId for element in received.by_type("IfcRoot")) == guids, f"{name} reader write/reopen changed GUIDs")
    check(ifcopenshell.util.unit.calculate_unit_scale(received) == 1, f"{name} length unit changed after write/reopen")
    check(check_storeys(received, fixture, "rewritten IFC") == storeys, f"{name} reader write/reopen changed storey readback")
    reopened = read_products(received, fixture, settings, "rewritten IFC")
    summary = {"name": name, "schemaErrorCount": len(errors), "measurements": measurements, "roundTripReadbackCount": len(reopened)}
    if storeys:
        summary["storeys"] = storeys
    if previous:
        summary["comparedWith"] = previous
        summary["unchangedIfcRootGuids"] = len(guids)
    report["fixtures"].append(summary)

report["ok"] = not report["failures"]
(ROOT / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps({"ok": report["ok"], "reader": report["reader"], "version": report["version"], "fixtures": len(report["fixtures"]), "failures": len(report["failures"]), "report": str(ROOT / "report.json")}))
for failure in report["failures"][:20]:
    print(failure)
raise SystemExit(0 if report["ok"] else 1)
