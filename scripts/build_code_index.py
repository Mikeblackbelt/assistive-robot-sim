"""Collect the code behind every stage for the viewer's "show code" button.

Reads pipeline.json; for each "path:function" entry extracts that function's source
(Python via ast); for a bare path includes the whole file. Writes
viewer/data/code_index.json and copies pipeline.json next to it."""
import ast
import json
import os
import shutil

ROOT = os.path.join(os.path.dirname(__file__), "..")


def extract(path, name):
    src = open(os.path.join(ROOT, path), encoding="utf8").read()
    if name is None:
        return src
    tree = ast.parse(src)
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name == name:
            lines = src.splitlines()
            start = node.lineno - 1 - len(node.decorator_list)
            return "\n".join(lines[start:node.end_lineno])
    raise KeyError(f"{name} not found in {path}")


def main():
    pipe = json.load(open(os.path.join(ROOT, "pipeline.json"), encoding="utf8"))
    index = {}
    for st in pipe["stages"]:
        for ref in st["code"]:
            path, _, name = ref.partition(":")
            if ref in index:
                continue
            try:
                index[ref] = dict(path=path, name=name or None, source=extract(path, name or None))
            except (OSError, KeyError) as e:
                print("MISSING", ref, e)
                index[ref] = dict(path=path, name=name or None, source=None)
    out = os.path.join(ROOT, "viewer", "data")
    os.makedirs(out, exist_ok=True)
    json.dump(index, open(os.path.join(out, "code_index.json"), "w", encoding="utf8"))
    shutil.copy(os.path.join(ROOT, "pipeline.json"), os.path.join(out, "pipeline.json"))
    print(f"{len(index)} code entries")


if __name__ == "__main__":
    main()
