"""Run the pinned, six-trial protocol through the unmodified review pipeline.

From the DevGraph root, use PYTHONPATH=Backend Backend/.venv/bin/python
docs/research/parcel-desk/blinded/run_experiment.py --output <new directory>.
Uses the existing Git credential helper and configured Gemini and Neo4j.
"""
import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
import subprocess
from unittest.mock import patch

import httpx
from fastapi import HTTPException

from app import pr_review
from app.agent import GEMINI_MODELS, ModelError, _get_llm_config
from app.config import configure_tls, get_settings
from app.graph import create_neo4j_driver
from app.pr_impact import analyze_pull_impact
from app.pull_requests import GitHubPullRequests
from main import _get_github_headers


EVIDENCE = Path(__file__).resolve().parent.parent / "evidence"
REPO = "roshini018/parcel-desk-demo"
MODEL = "gemini-3.5-flash-lite"
ORDER = (1, 2, 2, 1, 1, 2)
REMOVED_FIELDS = {"title", "description"}
IMPACT_FIELDS = ("summary", "files", "seeds", "affected", "merge_base_sha")


def save(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def read(name):
    return json.loads((EVIDENCE / name).read_text())


def github_token():
    result = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\npath=" + REPO + ".git\n\n",
        text=True,
        capture_output=True,
        check=True,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_ASKPASS": "/usr/bin/false"},
    )
    return dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)["password"]


def confirm_impact(context, original):
    current = context.model_dump(mode="json")
    if context.snapshot.status != "verified" or context.snapshot.commit != original["merge_base_sha"]:
        raise RuntimeError("The production graph is not verified against the disclosed merge base.")
    if any(current[field] != original[field] for field in IMPACT_FIELDS):
        raise RuntimeError("Published impact evidence differs from the disclosed run.")


async def trial(github, pr, driver, settings, config, token, original, directory):
    directory.mkdir()
    production_collect = pr_review.collect_evidence
    production_generate = pr_review.generate_model
    production_verify = pr_review.verify_findings
    transport_post = httpx.AsyncClient.post
    guard = pr_review.SecretGuard(settings, token, config[1])
    details = {"pr": pr.number, "provider_attempts": 0}

    async def collect(*args):
        context = await production_collect(*args)
        confirm_impact(context.impact, original)
        return context

    async def generate(provider, key, system, payload, **kwargs):
        source = json.loads(payload)
        supplied = source["pull_request"]
        if not REMOVED_FIELDS <= supplied.keys():
            raise RuntimeError("The production payload omitted one of the experimental fields.")
        for field in REMOVED_FIELDS:
            del supplied[field]
        blinded = json.dumps(source, ensure_ascii=False, separators=(",", ":"))
        details["removed_metadata_fields"] = sorted(REMOVED_FIELDS)
        details["source_count"] = len(source["sources"])
        details["path_count"] = len(source["paths"])
        if guard.contains(system) or guard.contains(blinded):
            raise RuntimeError("The blinded input did not pass the secret guard.")
        completion = await production_generate(provider, key, system, blinded, **kwargs)
        if guard.contains(completion.text) or guard.contains(completion.model):
            raise ModelError(502, "The secret guard blocked raw response retention.")
        (directory / "model-response.txt").write_text(completion.text)
        details["actual_model"] = completion.model
        if completion.model != MODEL:
            raise ModelError(502, "The provider reported a different model version.")
        return completion

    async def post(client, url, **kwargs):
        expected = "https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent"
        if str(url) != expected or details["provider_attempts"] != 0:
            raise ModelError(502, "The fixed-model protocol disallows fallback or retries.")
        request_body = kwargs["json"]
        save(directory / "request.json", {"url": expected, "body": request_body})
        details["provider_attempts"] += 1
        response = await transport_post(client, url, **kwargs)
        details["provider_http_status"] = response.status_code
        return response

    def verify(raw, context, secret_guard):
        accepted, count = production_verify(raw, context, secret_guard)
        individually = [production_verify([entry], context, secret_guard)[0] for entry in raw]
        remaining_ids = [item.id for item in accepted]
        decisions = []
        for number, single in enumerate(individually, 1):
            accepted_id = single[0].id if single else None
            if accepted_id in remaining_ids:
                remaining_ids.remove(accepted_id)
                decision = "accepted"
            else:
                decision = "deduplicated" if single else "failed_standalone_validation"
            decisions.append({"proposal": number, "decision": decision, "finding_id": accepted_id})
        save(directory / "validation.json", {"proposals": decisions, "accepted": len(accepted), "rejected": count})
        return accepted, count

    async def check_revision():
        current = await github.detail(pr.number)
        if (current.base, current.head) != (pr.base, pr.head):
            raise HTTPException(409, "Pinned PR revision changed.")

    try:
        with (
            patch.object(pr_review, "collect_evidence", collect),
            patch.object(pr_review, "generate_model", generate),
            patch.object(pr_review, "verify_findings", verify),
            patch.object(httpx.AsyncClient, "post", post),
        ):
            result = await pr_review.generate_review(github, pr, driver, settings, config, token, check_revision)
        save(directory / "result.json", result.model_dump(mode="json"))
        details.update(status="completed", accepted=len(result.findings), rejected=result.rejected_findings)
    except HTTPException as exc:
        details.update(status="failed", http_status=exc.status_code, detail=exc.detail)
    except (httpx.RequestError, RuntimeError) as exc:
        details.update(status="failed", error=type(exc).__name__, detail=str(exc))
    finally:
        save(directory / "attempt.json", details)
    print(directory.name, details, flush=True)


async def main(output):
    configure_tls()
    settings = get_settings()
    config = _get_llm_config()
    if not config or config[0] != "gemini" or GEMINI_MODELS[0] != MODEL:
        raise RuntimeError("The disclosed Gemini configuration is unavailable.")
    manifest = read("revisions.json")
    trials = {item["number"]: (branch, item) for branch, item in manifest["pull_requests"].items()}
    token = github_token()
    driver = create_neo4j_driver(settings.NEO4J_URI, settings.NEO4J_USERNAME, settings.NEO4J_PASSWORD.get_secret_value())
    try:
        async with httpx.AsyncClient(base_url="https://api.github.com", headers=_get_github_headers(token),
                                     timeout=12, follow_redirects=False) as http:
            github = GitHubPullRequests(http, REPO, signed_in=True)
            await github.authorize()
            pinned = {}
            originals = {}
            for number, (branch, item) in trials.items():
                pr = await github.detail(number)
                if pr.base.sha != manifest["baseline"] or pr.head.sha != manifest["heads"][branch]:
                    raise RuntimeError("GitHub does not match the pinned revision manifest.")
                originals[number] = read(branch + "-impact.json")
                confirm_impact(await analyze_pull_impact(github, pr, 2, driver, settings.NEO4J_DATABASE), originals[number])
                pinned[number] = pr
            output.mkdir()
            save(output / "protocol.json", {
                "order_by_pr_number": ORDER, "trials_per_pr": 3,
                "model": MODEL, "temperature": 0.1, "max_output_tokens": 4500,
                "removed_fields": ["pull_request.title", "pull_request.description"],
                "retry_or_fallback": False,
                "revision_manifest": manifest,
                "source_fingerprints": {
                    filename: hashlib.sha256(Path(filename).read_bytes()).hexdigest()
                    for filename in ("Backend/app/pr_review.py", "Backend/app/pr_review_evidence.py",
                                     "Backend/app/pr_review_models.py", "Backend/app/agent.py")
                },
            })
            for slot, number in enumerate(ORDER, 1):
                github = GitHubPullRequests(http, REPO, signed_in=True)
                await trial(github, pinned[number], driver, settings, config, token, originals[number],
                            output / f"{slot:02d}-pr-{number}")
    finally:
        await driver.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    asyncio.run(main(parser.parse_args().output))
