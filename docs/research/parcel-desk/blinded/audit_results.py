"""Audit saved requests and verified findings against the published Git objects."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


def read(path):
    return json.loads(path.read_text())


def edge_key(edge):
    return edge["dependent"]["id"], edge["target"], edge["relationship"], edge["line"]


def audit(trials):
    protocol = read(trials / "protocol.json")
    manifest = protocol["revision_manifest"]
    original = trials.parent.parent / "evidence"
    graph = read(original / "graph-elements.json")
    graph_edges = {
        (edge["source"], edge["target"], edge["kind"], edge["properties"].get("line"))
        for edge in graph["edges"]
    }
    branches = {pr["number"]: branch for branch, pr in manifest["pull_requests"].items()}
    inputs_by_pr = defaultdict(set)
    records = []
    with TemporaryDirectory(prefix="parcel-blinded-audit-") as clone:
        subprocess.run(["git", "clone", "--quiet", manifest["repository"] + ".git", clone], check=True)

        def git(*args):
            return subprocess.check_output(["git", "-C", clone, *args]).decode()

        for position, number in enumerate(protocol["order_by_pr_number"], 1):
            slot = trials / f"{position:02d}-pr-{number}"
            attempt = read(slot / "attempt.json")
            assert attempt["pr"] == number and attempt["provider_attempts"] <= 1
            record = {"trial": slot.name, "status": attempt["status"], "findings": []}
            records.append(record)
            if not (slot / "request.json").exists():
                assert not attempt["provider_attempts"]
                continue
            request = read(slot / "request.json")
            body = request["body"]
            payload = json.loads(body["contents"][0]["parts"][0]["text"])
            metadata = payload["pull_request"]
            assert set(metadata) == {
                "repository", "number", "base", "head", "merge_base", "changed_files", "additions", "deletions",
            }
            assert set(payload) == {"pull_request", "coverage", "graph_status", "ci", "sources", "paths"}
            assert request["url"].endswith("/models/" + protocol["model"] + ":generateContent")
            assert body["generationConfig"]["temperature"] == protocol["temperature"]
            assert body["generationConfig"]["maxOutputTokens"] == protocol["max_output_tokens"]
            assert metadata["base"] == metadata["merge_base"] == manifest["baseline"]
            branch = branches[number]
            assert metadata["head"] == manifest["heads"][branch]
            assert git("merge-base", metadata["base"], metadata["head"]).strip() == metadata["merge_base"]
            inputs_by_pr[number].add(hashlib.sha256((slot / "request.json").read_bytes()).hexdigest())
            assert payload["ci"]["checks"] == {} and payload["ci"]["statuses_count"] == 0
            sources = {source["id"]: source for source in payload["sources"]}
            paths = {item["id"]: item for item in payload["paths"]}
            impact = read(original / (branch + "-impact.json"))
            known_paths = {
                tuple(map(edge_key, path["edges"]))
                for affected in impact["affected"] for path in affected["paths"]
            }
            for source in sources.values():
                revision = metadata["head"] if source["side"] == "head" else metadata["merge_base"]
                assert source["revision"] == revision
                lines = git("show", f"{revision}:{source['path']}").splitlines()
                assert source["lines"] == [
                    [line, lines[line - 1]] for line in range(source["start_line"], source["end_line"] + 1)
                ]
            for path in paths.values():
                edges = tuple(map(edge_key, path["path"]["edges"]))
                assert edges in known_paths and all(edge in graph_edges for edge in edges)
                assert set(path["anchor_ids"] + path["source_ids"]) <= sources.keys()
            record.update(source_records_verified=len(sources), supplied_paths_verified=len(paths))
            if attempt["status"] != "completed":
                continue
            outcome = read(slot / "result.json")
            findings = outcome["findings"]
            assert outcome["model"] == protocol["model"] and outcome["graph"]["status"] == "verified"
            assert outcome["base_sha"] == metadata["base"] and outcome["head_sha"] == metadata["head"]
            assert len(findings) == attempt["accepted"] and outcome["rejected_findings"] == attempt["rejected"]
            record["rejected"] = outcome["rejected_findings"]
            for finding in findings:
                assert finding["verification"] == "location_validated"
                citations = []
                for citation in finding["citations"]:
                    source = sources[citation["evidence_id"]]
                    quoted_lines = [
                        text for number, text in source["lines"]
                        if citation["start_line"] <= number <= citation["end_line"]
                    ]
                    assert citation["quote"] == "\n".join(quoted_lines)
                    citations.append({**citation, "path": source["path"], "revision": source["revision"]})
                primary = sources[citations[0]["evidence_id"]]
                assert finding["diff_line"] in primary["changed_lines"]
                for identifier in finding["path_ids"]:
                    assert primary["id"] in paths[identifier]["anchor_ids"]
                    assert set(paths[identifier]["source_ids"]).intersection(finding["evidence_ids"])
                record["findings"].append({
                    "title": finding["title"], "severity": finding["severity"], "category": finding["category"],
                    "citations": citations, "paths": [paths[identifier] for identifier in finding["path_ids"]],
                })
    assert all(len(hashes) == 1 for hashes in inputs_by_pr.values())
    result = {"identical_request_sha256_by_pr": {pr: sorted(hashes) for pr, hashes in inputs_by_pr.items()},
              "trials": records}
    (trials.parent / "independent-audit.json").write_text(json.dumps(result, indent=2) + "\n")
    print(f"Audited {len(records)} recorded attempts")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trials", type=Path)
    audit(parser.parse_args().trials.resolve())
