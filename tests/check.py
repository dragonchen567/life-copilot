"""Validate the Git index without opening untracked personal files."""
from hashlib import sha256
from pathlib import Path
import posixpath
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CREATOR = "dragonchen567"
PROFILE = f"https://github.com/{CREATOR}"
STARTER = PROFILE + "/life-copilot/releases/latest/download/life-copilot-starter.zip"
PUBLIC = set("""
.agents/skills/copilot-choice/SKILL.md
.agents/skills/copilot-choice/agents/openai.yaml
.agents/skills/copilot-intake/SKILL.md
.agents/skills/copilot-intake/agents/openai.yaml
.agents/skills/copilot-intake/references/questions.md
.agents/skills/copilot-memory/SKILL.md
.agents/skills/copilot-memory/agents/openai.yaml
.agents/skills/copilot-review/SKILL.md
.agents/skills/copilot-review/agents/openai.yaml
.gitattributes
.gitignore
AGENTS.md
CHANGELOG.md
CONTRIBUTING.md
HANDOFF.md
LICENSE
PRIVACY.md
README.md
docs/images/after-work.webp
docs/images/cover.svg
docs/images/homecoming.webp
docs/images/questionnaire.png
start.html
templates/decisions.md
templates/episodes.md
templates/now.md
templates/preferences.md
templates/profile.md
templates/settings.md
tests/check.py
tests/form.cjs
tools/package.py
""".split())


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT).decode("utf-8")


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def validate():
    files = set(git("ls-files", "-z").rstrip("\0").split("\0"))
    require(files == PUBLIC, "Unexpected or missing tracked files. Check the index privately.")
    require(all(row.startswith("100644 ") for row in git("ls-files", "--stage").splitlines()),
            "Only ordinary non-executable files expected")
    require(not git("diff", "--name-only", "--", ".gitignore"), "Stage ignore changes first")
    samples = ["personal/settings.md", "personal/now.md", "personal/episodes.md",
               "personal/outputs/example.txt", "copilot-answers.md", "dist/release.zip",
               "copilot-draft.json", ".env", "templates/extra.md", "notes.txt", "photo.jpg",
               "docs/images/unreviewed.png", "docs/images/unreviewed.webp", "tools/private.txt",
               ".agents/skills/copilot-memory/agents/draft.json",
               ".agents/skills/copilot-intake/references/private.md"]
    ignored = git("check-ignore", "--no-index", "--", *samples).splitlines()
    require(set(ignored) == set(samples), "A private test path is not ignored")

    # Only include reviewed fictional scenes and the demo, never personal photos.
    images = {
        "docs/images/after-work.webp": "32799f393563246fe222e79cc99a835d069d1d8627a9a5409a8d1516f50a5985",
        "docs/images/homecoming.webp": "70ac3b6378a68503534c7c4b2e17f8ab476b240231732ed0c9b888da8e5af5eb",
        "docs/images/questionnaire.png": "d00ed4e8e9b6f4ab1ab7dc65777ed6cbcb0e813928910a31e1eb9fcedd987f8f",
    }
    for name, approved in images.items():
        image = subprocess.check_output(["git", "show", ":" + name], cwd=ROOT)
        require(sha256(image).hexdigest() == approved,
                f"Review the image and metadata before updating the approved hash for {name}")
    content = {p: git("show", ":" + p) for p in PUBLIC if p not in images}
    require(f"[@{CREATOR}]({PROFILE})" in content["README.md"]
            and f"]({STARTER})" in content["README.md"]
            and f"@{CREATOR}" in content["start.html"]
            and f"Copyright (c) 2026 {CREATOR}" in content["LICENSE"],
            "Check the creator credit and starter download")
    refs = re.findall(r"!\[[^\]]+\]\(([^)]+)\)", content["README.md"])
    require(set(refs) == set(images) | {"docs/images/cover.svg"}, "Check README illustrations")
    forbidden = re.compile(
        r"(?i)(?:[a-z]:[\\/](?:users|documents and settings)[\\/]|/(?:home|users)/[^/\s]+/"
        r"|[\w.+-]+@[\w.-]+\.[a-z]{2,}|gh[pousr]_[\w]{20,}|github_pat_\w{20,}"
        r"|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[\w-]{24,}|\x00)"
    )
    # Check the reviewed blank templates, including headings and fields outside tables.
    blanks = sha256()
    for name in sorted(content):
        data = content[name]
        require(not forbidden.search(data), f"Review possible personal data in {name}")
        if name.endswith(".md"):
            for url in re.findall(r"\[[^\]]*\]\(([^)]+)\)", data):
                if name == "README.md" and url in (PROFILE, STARTER):
                    continue
                target = posixpath.normpath(posixpath.join(posixpath.dirname(name), url))
                require(target in PUBLIC or any(f.startswith(target + "/") for f in PUBLIC),
                        f"Check local links in {name}")
        if name.endswith("SKILL.md"):
            skill = name.split("/")[-2]
            require(data.startswith("---\nname: " + skill + "\n"),
                    f"Skill folder must match name in {name}")
            agent = content[posixpath.dirname(name) + "/agents/openai.yaml"]
            require(re.search(r'(?m)^  default_prompt: .*\$' + re.escape(skill) + r'(?![\w-])', agent),
                    f"Check default prompt for {skill}")
            require(all(f"]({name})" in content[doc] for doc in ("AGENTS.md", "README.md")),
                    f"Missing skill link for {skill}")
        if name.startswith("templates/"):
            blanks.update(name.encode() + b"\0" + data.encode() + b"\0")

    modes = re.findall(r"^mode: (.*)$", content["templates/settings.md"], re.M)
    require(modes == ["paused"], "Blank settings must default to paused")
    require(blanks.hexdigest() ==
            "b645e755eeb4d0fb6f6f6691825594433cbcc72c0528fb039e7cc08485fdd33c",
            "Check every template is blank before approving a new digest: " + blanks.hexdigest())

    page = content["start.html"]
    require("default-src 'none'" in page and "form-action 'none'" in page, "Check offline policy")
    require(not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|sendBeacon)\b",
                          page), "Review storage or network access")
    bank = page.split('id="bank">\n', 1)[1].split("</script>", 1)[0].strip().split("\n\n")
    require([len(b.splitlines())-1 for b in bank] == [10] + [8]*10, "Check question groups")
    questions = [q for block in bank for q in block.splitlines()[1:]]
    ids = [f"{mode}{i:02}" for mode, count in [("Q", 10), ("D", 80)] for i in range(1, count+1)]
    reference = content[".agents/skills/copilot-intake/references/questions.md"]
    require(re.findall(r"^([QD]\d\d) (.+)$", reference, re.M) == list(zip(ids, questions)),
            "Question reference differs from the offline form")
    brief = re.findall(r"^\d+\. \*\*([QD]\d\d)\*\*\s+(.+)$", reference, re.M)
    require([q[0] for q in brief] == ["Q01", "D73", "Q02", "Q08", "Q10"] and
            brief == re.findall(r"^  \['([QD]\d\d)','([^']+)',", page, re.M),
            "Check the first five questions and their original IDs")
    intro = re.search(r'<textarea id="introText"[^>]*>([^<]+)</textarea>', page)
    require(intro and all(intro[1] in content[p] for p in ("README.md", "HANDOFF.md")),
            "Check the copyable introduction in both guides")
    print(f"PASS: {len(files)} public files, {len(samples)} ignored paths, {len(ids)} questions")


if __name__ == "__main__":
    validate()
