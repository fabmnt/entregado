"""Compare snapshot contents without printing documents or credentials."""
import json
import sys
import zipfile


def contents(path):
    with zipfile.ZipFile(path) as archive:
        result = {}
        for name in archive.namelist():
            if name.endswith("/documents.jsonl"):
                rows = [json.loads(line) for line in archive.read(name).splitlines() if line]
                result[name] = sorted(json.dumps(row, sort_keys=True) for row in rows)
            elif (name.startswith("_storage/") or "/_storage/" in name) and not name.endswith("/"):
                result[name] = archive.read(name)
        return result


source, restored = map(contents, sys.argv[1:])
if source != restored:
    raise SystemExit("Fallo: el respaldo restaurado difiere del original")
rows = sum(len(value) for name, value in source.items() if name.endswith("documents.jsonl"))
if rows == 0:
    raise SystemExit("Fallo: el ensayo requiere al menos un documento sintético")
print(f"Restauración verificada: {len(source)} entradas, {rows} documentos; contenido idéntico")
