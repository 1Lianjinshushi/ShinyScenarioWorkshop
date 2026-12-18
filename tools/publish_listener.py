"""Check / publish just the workshop userscript. No local Git operations."""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from urllib.error import URLError
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
REPO = "1Lianjinshushi/ShinyScenarioWorkshop"
MAIN = "main"
STEM = "scripts/ShinyScenarioUpdateMonitor"
USER, META = STEM + ".user.js", STEM + ".meta.js"
FILES = (USER, META)
LIMIT = 2 * 1024 * 1024


class ReleaseError(Exception):
    pass


def url(ref, path):
    return f"https://raw.githubusercontent.com/{REPO}/{ref}/{path}"


def canonical(raw):
    return raw.replace(b"\r\n", b"\n")


def checked_version(pair):
    versions = []
    for path in FILES:
        text = canonical(pair[path]).decode("utf-8")
        header, sep, tail = text.partition("// ==/UserScript==")
        if not sep or not header.startswith("// ==UserScript==\n") or (path == META and tail.strip()):
            raise ReleaseError(f"Invalid userscript header: {path}")
        fields = {}
        for k, val in re.findall(r"^//[ \t]*@(\w+)[ \t]+(.+)$", header, re.M):
            if k in ("name", "namespace", "version", "updateURL", "downloadURL"):
                if k in fields:
                    raise ReleaseError(f"Duplicate @{k}: {path}")
                fields[k] = val.strip()
        expected = {"name": "Shiny Colors 剧情更新监听器", "namespace": "shiny-scenario-workshop",
                    "updateURL": url(MAIN, META), "downloadURL": url(MAIN, USER)}
        for k, value in expected.items():
            if fields.get(k) != value:
                raise ReleaseError(f"Unexpected @{k}: {path}")
        version = fields.get("version", "")
        if not re.fullmatch(r"(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}", version):
            raise ReleaseError(f"Invalid @version: {path}")
        if path == USER and re.findall(r"""^\s*const SCRIPT_VERSION = ['"]([^'"]+)['"];""", tail, re.M) != [version]:
            raise ReleaseError("Runtime SCRIPT_VERSION does not match @version.")
        versions.append(version)
    if versions[0] != versions[1]:
        raise ReleaseError("Installer and update metadata have different versions.")
    return versions[0]


def read_public(ref):
    pair = {}
    for path in FILES:
        req = Request(url(ref, path), headers={"User-Agent": "ShinyScenarioWorkshop-release-check"})
        with urlopen(req, timeout=20) as response:
            raw = response.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise ReleaseError(f"Oversized response: {path}")
        pair[path] = canonical(raw)
    return pair


def verify_public(local):
    remote = read_public(MAIN)  # exact user-facing URLs, not a cache-busting variant
    if remote != local:
        different = ", ".join(path for path in FILES if remote[path] != local[path])
        raise ReleaseError("Public URLs do not yet serve the local contents: " + different
                           + ". Do not announce completion; retry the read-only check later.")


def gh(*args, payload=None):
    bundled = ROOT.parent / "tools/github-cli-2.97.0/bin/gh.exe"
    exe = shutil.which("gh") or (str(bundled) if bundled.is_file() else None)
    if not exe:
        raise ReleaseError("GitHub CLI (gh) not found; use a configured maintainer environment.")
    # Respect the caller's existing gh credential setup; never retrieve or print a token.
    opts = ["--input", "-"] if payload is not None else []
    result = subprocess.run([exe, "api", "--hostname", "github.com", *args, *opts],
                            input=json.dumps(payload).encode() if payload is not None else None,
                            capture_output=True, timeout=45, env={**os.environ, "GH_PROMPT_DISABLED": "1"})
    if result.returncode:
        raise ReleaseError("GitHub request failed. Check authorization and main HEAD; do not force-push.")
    return json.loads(result.stdout)


def publish(local, version):
    head = gh(f"repos/{REPO}/git/ref/heads/{MAIN}")["object"]["sha"]
    if not re.fullmatch(r"[a-f0-9]{40}", head):
        raise ReleaseError("Invalid main HEAD.")
    old = read_public(head)  # compare the immutable pair from one commit
    if old == local:
        print("main already contains both files; no commit made.")
        return
    old_version = checked_version(old)
    if tuple(map(int, version.split("."))) <= tuple(map(int, old_version.split("."))):
        raise ReleaseError(f"Content changed without a version increase: main {old_version}, local {version}.")
    mutation = """mutation Publish($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) { commit { oid } }
    }"""
    args = {"branch": {"repositoryNameWithOwner": REPO, "branchName": MAIN},
            "expectedHeadOid": head, "message": {"headline": f"Update workshop userscript to {version}"},
            "fileChanges": {"additions": [{"path": p, "contents": base64.b64encode(local[p]).decode("ascii")}
                                          for p in FILES]}}
    response = gh("graphql", payload={"query": mutation, "variables": {"input": args}})
    oid = (((response.get("data") or {}).get("createCommitOnBranch") or {}).get("commit") or {}).get("oid")
    if response.get("errors") or not re.fullmatch(r"[a-f0-9]{40}", str(oid)):
        raise ReleaseError("No confirmed publish commit; recheck main before retrying.")
    print(f"Commit confirmed: {oid}. Checking both public installation URLs next.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--local", action="store_true", help="validate local sources only (offline)")
    mode.add_argument("--publish", action="store_true", help="atomically publish the pair before online checks")
    opts = parser.parse_args(argv)
    local = {p: canonical((ROOT / p).read_bytes()) for p in FILES}
    version = checked_version(local)
    if opts.local:
        print(f"Local validation OK: {version}. Online release not checked.")
        return
    if opts.publish:
        publish(local, version)
    verify_public(local)
    print(f"Public install and update URLs both verified: {version}.")


if __name__ == "__main__":
    try:
        main()
    except (ReleaseError, URLError, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
        print(f"Release not verified: {exc}", file=sys.stderr)
        sys.exit(1)
