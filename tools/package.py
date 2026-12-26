"""Build a local starter ZIP using only approved files from a checked Git tag."""
from io import BytesIO
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
FILES = {
    "start.html", "AGENTS.md", "HANDOFF.md", "PRIVACY.md", "LICENSE", ".gitignore",
    ".agents/skills/copilot-intake/references/questions.md",
    *(f"templates/{name}.md" for name in
      ("decisions", "episodes", "now", "preferences", "profile", "settings")),
    *(f".agents/skills/copilot-{name}/{part}"
      for name in ("choice", "intake", "memory", "review")
      for part in ("SKILL.md", "agents/openai.yaml")),
}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def build(tag):
    if not re.fullmatch(r"v\d+\.\d+\.\d+(?:-rc\.\d+)?", tag):
        raise SystemExit("Expected a local tag like v1.2.0 or v1.2.0-rc.1")
    commit = git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").strip().decode("ascii")
    if commit != git("rev-parse", "HEAD").strip().decode("ascii") or git("status", "--porcelain"):
        raise SystemExit("Use a clean checkout at the requested tag")
    subprocess.run([sys.executable, "tests/check.py"], check=True, cwd=ROOT)
    source = BytesIO(git("archive", "--format=zip", commit, "--", *sorted(FILES)))
    result = BytesIO()
    with ZipFile(source) as src, ZipFile(result, "w") as dst:
        if {f.filename for f in src.infolist() if not f.is_dir()} != FILES:
            raise SystemExit("Unexpected archive contents")
        for name in sorted(FILES):
            path = "从这里开始.html" if name == "start.html" else "长期陪伴/" + name
            info = ZipInfo("人生副驾驶/" + path)
            info.external_attr = 0o100644 << 16
            dst.writestr(info, src.read(name), compress_type=ZIP_DEFLATED)
    output = ROOT / "dist" / f"人生副驾驶-{tag[1:]}.zip"
    output.parent.mkdir(exist_ok=True)
    if output.parent.resolve() != ROOT / "dist":
        raise SystemExit("Expected a local dist directory")
    with output.open("xb") as file:
        file.write(result.getvalue())
    print(f"Created {output.name} ({len(FILES)} files)")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python tools/package.py <tag>")
    build(sys.argv[1])
