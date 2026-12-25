import argparse
import json
import logging
import math
import shutil
import time
import unicodedata
from collections import defaultdict
from collections.abc import Sequence
from pathlib import Path

import numpy as np

from .config import get_settings, setup_logging
from .download import iter_tasks, task_fingerprint
from .features import Features, file_hash, read_jsonl, write_jsonl
from .rights import RightsStatus, merge_rights
from .sources.fetch import write_json

log = logging.getLogger(__name__)

# Duplicate-image cutoff for pca512 vectors; see docs/experiments/README.md.
EMBEDDING_MERGE_COSINE = 0.93


MUSEUM_SOURCES = {"met", "aic", "cma", "fng"}


def priority(key: str) -> tuple[bool, str]:
    return (key.split(":", 1)[0] not in MUSEUM_SOURCES, key)


def accession(value: str | None) -> str:
    normalized = " ".join(unicodedata.normalize("NFKC", value or "").casefold().split())
    return normalized if any(c.isalnum() for c in normalized) else ""


def artist(value: str) -> str:
    normalized = " ".join(unicodedata.normalize("NFKC", value).casefold().split())
    unknown = {"", "unknown", "unknown artist", "anonymous", "unidentified", "unidentified artist"}
    return "" if any(name.strip() in unknown for name in normalized.split(";")) else normalized


def find_merges(
    objects: list[dict],
    vectors: dict,
    artists: dict,
    *,
    block_size=1024,
    frozen: dict[str, str] | None = None,
    fresh: set[str] | None = None,
):
    """`frozen` maps an imported corpus's objects to their survivors. Those decisions stand: two imported survivors
    never merge, and an imported survivor outranks any new record merging into it. With `fresh`, only pairs that
    involve a fresh object are compared."""
    frozen = frozen or {}
    fixed = set(frozen.values())
    parents = {row["key"]: frozen.get(row["key"], row["key"]) for row in objects}
    sources, accessions = defaultdict(set), defaultdict(set)
    for row in objects:
        sources[parents[row["key"]]].add(row["key"].split(":", 1)[0])
        if number := accession(row.get("accession")):
            accessions[parents[row["key"]]].add(number)
    rules = {}

    def root(key):
        while parents[key] != key:
            parents[key] = parents[parents[key]]
            key = parents[key]
        return key

    def merge(a, b, rule):
        a, b = root(a), root(b)
        if a == b or (a in fixed and b in fixed):
            return
        # An alias must not bridge distinct source records or conflicting accessions.
        if rule == "embedding" and (
            sources[a] & sources[b] or len(accessions[a] | accessions[b]) > 1
        ):
            return
        survivor, duplicate = sorted((a, b), key=lambda key: (key not in fixed, priority(key)))
        parents[duplicate] = survivor
        sources[survivor].update(sources.pop(duplicate))
        accessions[survivor].update(accessions.pop(duplicate, set()))
        rules[duplicate] = rule

    for row in objects:
        if target := row.get("aliasOf"):
            merge(target, row["key"], "feed")
    groups = defaultdict(list)
    for row in sorted(objects, key=lambda o: priority(o["key"])):
        if row.get("ownerKey") and (number := accession(row.get("accession"))):
            groups[row["ownerKey"], number].append(row["key"])
    for keys in groups.values():
        # Shared accession numbers can identify an album or set of distinct panels.
        if len({key.split(":", 1)[0] for key in keys}) != len(keys):
            continue
        for key in keys[1:]:
            merge(keys[0], key, "accession")
    groups.clear()
    for row in sorted(objects, key=lambda o: priority(o["key"])):
        key = row["key"]
        if row.get("ownerKey") and key in vectors and (name := artist(artists.get(key, ""))):
            groups[row["ownerKey"], name].append(key)
    for keys in groups.values():
        rows = [i for i, key in enumerate(keys) if fresh is None or key in fresh]
        if len(keys) < 2 or not rows:
            continue
        compared = set(rows)
        matrix = np.stack([vectors[key] for key in keys])
        for start in range(0, len(rows), block_size):
            block = rows[start : start + block_size]
            for other in range(0, len(keys), 20000):
                scores = matrix[block] @ matrix[other : other + 20000].T
                left, right = np.where(scores >= EMBEDDING_MERGE_COSINE)
                for i, j in zip(left, right + other, strict=True):
                    i = block[i]
                    # Each pair once: compared rows meet later compared rows and every other row.
                    if i != j and (j not in compared or i < j):
                        merge(keys[i], keys[j], "embedding")
    mapping = {key: root(key) for key in sorted(parents)}
    audit = [{"from": key, "into": mapping[key], "rule": rules[key]} for key in sorted(rules)]
    return mapping, audit


def admit_thumbnails(
    objects: dict[str, dict], mapping: dict[str, str], rights: dict[str, RightsStatus]
) -> None:
    """Keeps only thumbnails of public-domain artworks and gives each survivor the first one in its merge group."""
    thumbnails = {}
    for row in sorted(objects.values(), key=lambda row: priority(row["key"])):
        if rights[row["artworkKey"]] != "public_domain":
            row.pop("thumbnailUrl", None)
        elif row.get("thumbnailUrl"):
            thumbnails.setdefault(mapping[row["key"]], row["thumbnailUrl"])
    for key, thumbnail in thumbnails.items():
        # An imported survivor is never rewritten, and a new one can have narrower rights than its alias.
        if key in objects and rights[objects[key]["artworkKey"]] == "public_domain":
            objects[key]["thumbnailUrl"] = thumbnail


def merge_display_metadata(artworks: list[dict], objects: list[dict], mapping: dict[str, str]):
    works = {row["key"]: dict(row) for row in artworks}
    merged = {row["key"]: dict(row) for row in objects}
    linked_works = defaultdict(set)
    for key, target in mapping.items():
        artwork, other = merged[key]["artworkKey"], merged[target]["artworkKey"]
        if artwork != other:
            linked_works[artwork].add(other)
            linked_works[other].add(artwork)
        if key != target:
            merged[key]["mergedIntoKey"] = target

    # An artwork can span several object groups; rights must reach every connected artwork.
    visited = set()
    for key in linked_works:
        if key in visited:
            continue
        component, pending = set(), [key]
        while pending:
            current = pending.pop()
            if current in component:
                continue
            component.add(current)
            pending.extend(linked_works[current] - component)
        visited.update(component)
        rights = merge_rights(works[key]["rightsStatus"] for key in component)
        for key in component:
            works[key]["rightsStatus"] = rights

    admit_thumbnails(merged, mapping, {key: row["rightsStatus"] for key, row in works.items()})
    return list(works.values()), sorted(
        merged.values(), key=lambda row: ("mergedIntoKey" in row, priority(row["key"]))
    )


def run(features: Path, metadata: Path, out: Path) -> dict:
    started = time.monotonic()
    if out.resolve() in {features.resolve(), metadata.resolve()}:
        raise ValueError("Merged output must be separate from its inputs")
    metadata_stats = json.loads((metadata / "stats.json").read_text())
    artworks = read_jsonl(metadata / "artworks.jsonl")
    objects = read_jsonl(metadata / "objects.jsonl")
    placements = read_jsonl(metadata / "placements.jsonl")
    for name, rows in (("artworks", artworks), ("objects", objects), ("placements", placements)):
        if len(rows) != metadata_stats[name]:
            raise ValueError(f"Metadata {name} count disagrees with stats.json")
    works = {row["key"]: row for row in artworks}
    by_key = {row["key"]: row for row in objects}
    if len(works) != len(artworks) or len(by_key) != len(objects):
        raise ValueError("Duplicate metadata keys")
    if any("aliasOf" in row for row in objects):
        raise ValueError("Feed rows describe imported objects; dedupe them with --base")
    data = Features(features)
    if data.manifest.get("downloadInputsSha256") != task_fingerprint(
        iter_tasks(metadata / "objects.jsonl")
    ):
        raise ValueError("Feature download inputs do not match metadata; rebuild the features")
    if set(data.vectors) - by_key.keys():
        raise ValueError("Feature keys missing from metadata")
    artists = {row["key"]: works[row["artworkKey"]]["artist"] for row in objects}
    mapping, merges = find_merges(objects, data.vectors, artists)
    artworks, merged_objects = merge_display_metadata(artworks, objects, mapping)
    merged_placements = {}
    # Prefer the survivor's placement when two source records describe the same placement.
    for row in sorted(
        placements,
        key=lambda p: (mapping[p["objectKey"]] != p["objectKey"], priority(p["objectKey"])),
    ):
        target = mapping[row["objectKey"]]
        key = target, row["venueKey"], row["source"]
        merged_placements.setdefault(key, {**row, "objectKey": target})
    vector_index = [
        {"objectKey": mapping[key], "viewKey": key, "source": by_key[key]["source"]}
        for key in sorted(data.vectors, key=priority)
    ]
    descriptor_keys = {}
    for row in vector_index:
        descriptor_keys.setdefault(row["objectKey"], row["viewKey"])
    out.mkdir(parents=True, exist_ok=True)
    (out / "stats.json").unlink(missing_ok=True)
    # Copy only files named by the captured manifest; the producer may be writing another shard.
    for name in data.files:
        if name != "manifest.json":
            temporary = out / (name + ".tmp")
            shutil.copyfile(features / name, temporary)
            temporary.replace(out / name)
    write_json(out / "manifest.json", data.manifest)
    for name, rows in (
        ("artworks", artworks),
        ("objects", merged_objects),
        ("placements", [merged_placements[k] for k in sorted(merged_placements)]),
        ("merges", merges),
        ("vector-index", vector_index),
        (
            "descriptor-index",
            [
                {"objectKey": key, "viewKey": value}
                for key, value in sorted(descriptor_keys.items())
            ],
        ),
    ):
        write_jsonl(out / f"{name}.jsonl", rows)
    planned_images = sum(bool(row.get("imageRef")) for row in objects)
    shard_size = data.manifest.get("shardSize")
    expected_shards = math.ceil(planned_images / shard_size) if shard_size else None
    complete_features = (
        data.manifest.get("limit") is None
        and expected_shards is not None
        and set(data.manifest["shards"]) == {str(i) for i in range(expected_shards)}
    )
    stats = {
        "expectedShards": expected_shards,
        "completeFeatures": complete_features,
        "artworks": len(artworks),
        "objects": len(objects),
        "placements": len(merged_placements),
        "vectors": len(vector_index),
        "descriptors": len(descriptor_keys),
        "merges": len(merges),
        "objectsWithoutFeatures": len(by_key.keys() - data.vectors.keys()),
        "seconds": round(time.monotonic() - started, 2),
    }
    files = data.files + [
        f"{name}.jsonl"
        for name in (
            "artworks",
            "objects",
            "placements",
            "merges",
            "vector-index",
            "descriptor-index",
        )
    ]
    stats["files"] = {name: file_hash(out / name) for name in sorted(files)}
    write_json(out / "stats.json", stats)
    log.info("Dedupe: %s", {k: v for k, v in stats.items() if k != "files"})
    return stats


def run_delta(
    bases: list[Path],
    features: Path,
    metadata: Path,
    out: Path,
    owner_corrections: Sequence[dict] = (),
) -> dict:
    """Dedupes objects an imported package lacks against it and packages only those additions.

    Imported rows are never rewritten: a new object that duplicates an imported one becomes its alias, and its
    placement and views attach to the imported survivor. `external-references.jsonl` lists the imported rows the
    additions point at, so an import can check they exist first. The one exception is `owner_corrections`
    (from `pipeline.reown`): imported rows that only gain the owner they lacked, packaged for re-import.
    """
    started = time.monotonic()
    if out.resolve() in {
        *(base.resolve() for base in bases),
        features.resolve(),
        metadata.resolve(),
    }:
        raise ValueError("Merged output must be separate from its inputs")
    base_objects, base_works, base_placements, base_vectors = {}, {}, set(), {}
    base_descriptors = set()
    for base in bases:
        base_stats = json.loads((base / "stats.json").read_text())
        for name in (
            "artworks.jsonl",
            "objects.jsonl",
            "placements.jsonl",
            "descriptor-index.jsonl",
        ):
            if file_hash(base / name) != base_stats["files"][name]:
                raise ValueError(f"Base package {name} does not match its stats.json")
        base_objects |= {row["key"]: row for row in read_jsonl(base / "objects.jsonl")}
        base_works |= {row["key"]: row for row in read_jsonl(base / "artworks.jsonl")}
        base_placements |= {
            (row["objectKey"], row["venueKey"], row["source"])
            for row in read_jsonl(base / "placements.jsonl")
        }
        base_vectors |= Features(base).vectors
        base_descriptors.update(
            row["objectKey"] for row in read_jsonl(base / "descriptor-index.jsonl")
        )
    for row in owner_corrections:
        imported = base_objects.get(row["key"])
        if (
            not imported
            or imported.get("ownerKey")
            or {**imported, "ownerKey": row["ownerKey"]} != row
        ):
            raise ValueError(f"Owner correction for {row['key']} must only fill a missing owner")
        base_objects[row["key"]] = row
    frozen = {key: row.get("mergedIntoKey", key) for key, row in base_objects.items()}

    metadata_stats = json.loads((metadata / "stats.json").read_text())
    artworks = read_jsonl(metadata / "artworks.jsonl")
    objects = read_jsonl(metadata / "objects.jsonl")
    placements = read_jsonl(metadata / "placements.jsonl")
    for name, rows in (("artworks", artworks), ("objects", objects), ("placements", placements)):
        if len(rows) != metadata_stats[name]:
            raise ValueError(f"Metadata {name} count disagrees with stats.json")
    works = {row["key"]: row for row in artworks}
    by_key = {row["key"]: row for row in objects}
    if len(works) != len(artworks) or len(by_key) != len(objects):
        raise ValueError("Duplicate metadata keys")
    if by_key.keys() & base_objects.keys():
        raise ValueError("Additions repeat imported objects; build metadata with --exclude-objects")
    data = Features(features)
    if data.manifest.get("downloadInputsSha256") != task_fingerprint(
        iter_tasks(metadata / "objects.jsonl")
    ):
        raise ValueError("Feature download inputs do not match metadata; rebuild the features")
    if set(data.vectors) - by_key.keys():
        raise ValueError("Feature keys missing from metadata")
    if any(row["aliasOf"] not in base_objects for row in objects if row.get("aliasOf")):
        raise ValueError("A feed row names an object outside the imported packages")

    def artist_of(row):
        work = works.get(row["artworkKey"]) or base_works[row["artworkKey"]]
        return work["artist"]

    combined = [*base_objects.values(), *objects]
    mapping, merges = find_merges(
        combined,
        {**base_vectors, **data.vectors},
        {row["key"]: artist_of(row) for row in combined},
        frozen=frozen,
        fresh=set(by_key),
    )

    # Rights reach every artwork an alias links; imported artworks keep theirs, so additions can only lose rights.
    linked = defaultdict(set)
    for key, row in by_key.items():
        target = mapping[key]
        target_work = (by_key.get(target) or base_objects[target])["artworkKey"]
        linked[row["artworkKey"]].add(target_work)
        linked[target_work].add(row["artworkKey"])
    rights = {key: row["rightsStatus"] for key, row in works.items()}
    visited = set()
    for key in linked:
        if key in visited:
            continue
        component, pending = set(), [key]
        while pending:
            current = pending.pop()
            if current not in component:
                component.add(current)
                pending.extend(linked[current] - component)
        visited.update(component)
        merged_rights = merge_rights(
            (works.get(work) or base_works[work])["rightsStatus"] for work in component
        )
        for work in component & works.keys():
            rights[work] = merged_rights

    new_works = [
        {**row, "rightsStatus": rights[row["key"]]}
        for row in artworks
        if row["key"] not in base_works
    ]
    additions = {row["key"]: dict(row) for row in objects}
    for key, row in additions.items():
        row.pop("aliasOf", None)
        if mapping[key] != key:
            row["mergedIntoKey"] = mapping[key]
    # An imported artwork keeps its row, so its rights are the ones a thumbnail answers to.
    imported_rights = {key: row["rightsStatus"] for key, row in base_works.items()}
    admit_thumbnails(additions, mapping, rights | imported_rights)
    merged_objects = sorted(
        [*owner_corrections, *additions.values()],
        key=lambda row: ("mergedIntoKey" in row, priority(row["key"])),
    )

    merged_placements = {}
    for row in sorted(
        placements,
        key=lambda p: (mapping[p["objectKey"]] != p["objectKey"], priority(p["objectKey"])),
    ):
        target = mapping[row["objectKey"]]
        key = target, row["venueKey"], row["source"]
        if key not in base_placements:
            merged_placements.setdefault(key, {**row, "objectKey": target})
    vector_index = [
        {"objectKey": mapping[key], "viewKey": key, "source": by_key[key]["source"]}
        for key in sorted(data.vectors, key=priority)
    ]
    descriptor_keys = {}
    for row in vector_index:
        if row["objectKey"] not in base_descriptors:
            descriptor_keys.setdefault(row["objectKey"], row["viewKey"])
    referenced_objects = {target for key in by_key if (target := mapping[key]) in base_objects} | {
        key for key, *_ in merged_placements if key in base_objects
    }
    referenced_works = {
        row["artworkKey"]
        for row in (*objects, *owner_corrections)
        if row["artworkKey"] in base_works
    }
    external = [{"table": "objects", "key": key} for key in sorted(referenced_objects)] + [
        {"table": "artworks", "key": key, "rightsStatus": base_works[key]["rightsStatus"]}
        for key in sorted(referenced_works)
    ]

    out.mkdir(parents=True, exist_ok=True)
    (out / "stats.json").unlink(missing_ok=True)
    for name in data.files:
        if name != "manifest.json":
            temporary = out / (name + ".tmp")
            shutil.copyfile(features / name, temporary)
            temporary.replace(out / name)
    write_json(out / "manifest.json", data.manifest)
    names = ("artworks", "objects", "placements", "merges", "vector-index", "descriptor-index")
    for name, rows in zip(
        names,
        (
            new_works,
            merged_objects,
            [merged_placements[k] for k in sorted(merged_placements)],
            [row for row in merges if row["from"] in by_key],
            vector_index,
            [
                {"objectKey": key, "viewKey": value}
                for key, value in sorted(descriptor_keys.items())
            ],
        ),
        strict=True,
    ):
        write_jsonl(out / f"{name}.jsonl", rows)
    write_jsonl(out / "external-references.jsonl", external)
    planned_images = sum(bool(row.get("imageRef")) for row in objects)
    shard_size = data.manifest.get("shardSize")
    expected_shards = math.ceil(planned_images / shard_size) if shard_size else None
    stats = {
        "expectedShards": expected_shards,
        "completeFeatures": data.manifest.get("limit") is None
        and expected_shards is not None
        and set(data.manifest["shards"]) == {str(i) for i in range(expected_shards)},
        "artworks": len(new_works),
        "objects": len(merged_objects),
        "placements": len(merged_placements),
        "vectors": len(vector_index),
        "descriptors": len(descriptor_keys),
        "merges": sum(row["from"] in by_key for row in merges),
        "objectsWithoutFeatures": len(by_key.keys() - data.vectors.keys()),
        "delta": {
            "baseStatsSha256": [file_hash(base / "stats.json") for base in bases],
            "aliasesOfImported": sum(mapping[key] in base_objects for key in by_key),
            "viewsOfImported": sum(row["objectKey"] in base_objects for row in vector_index),
            "placementsOnImported": sum(key in base_objects for key, *_ in merged_placements),
            "ownerCorrections": len(owner_corrections),
            "externalObjects": len(referenced_objects),
            "externalArtworks": len(referenced_works),
        },
        "seconds": round(time.monotonic() - started, 2),
    }
    files = data.files + [f"{name}.jsonl" for name in (*names, "external-references")]
    stats["files"] = {name: file_hash(out / name) for name in sorted(files)}
    write_json(out / "stats.json", stats)
    log.info("Delta dedupe: %s", {k: v for k, v in stats.items() if k != "files"})
    return stats


def main():
    parser = argparse.ArgumentParser(description="Deduplicate within an owner and retain all views")
    parser.add_argument("--features", type=Path, required=True)
    parser.add_argument("--metadata", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--base",
        type=Path,
        action="append",
        help="imported merged package, repeatable; package only the additions to them",
    )
    parser.add_argument(
        "--owner-corrections",
        type=Path,
        help="pipeline.reown output: imported objects that gain their missing owner",
    )
    args = parser.parse_args()
    if args.owner_corrections and not args.base:
        parser.error("--owner-corrections applies to imported packages; pass --base")
    setup_logging(get_settings())
    result = (
        run_delta(
            args.base,
            args.features,
            args.metadata,
            args.out,
            read_jsonl(args.owner_corrections) if args.owner_corrections else [],
        )
        if args.base
        else run(args.features, args.metadata, args.out)
    )
    print(json.dumps({k: v for k, v in result.items() if k != "files"}))


if __name__ == "__main__":
    main()
