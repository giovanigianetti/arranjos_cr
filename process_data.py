"""
Processa a planilha resultados_credito.xlsx para uso no dashboard estático.

Uso:
    python process_data.py resultados_credito.xlsx

Saídas geradas em /data:
    plan_geral.csv, plan_programa.csv, plan_finalidade.csv, plan_atividade.csv,
    dicionario_variaveis.csv e metadata.json.

O script lê o XLSX como ZIP/XML e usa lxml para processar rapidamente bases grandes.
"""
from __future__ import annotations

import csv
import json
import math
import posixpath
import re
import sys
import zipfile
from collections import OrderedDict
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Iterator

from lxml import etree

PROJECT_DIR = Path(__file__).resolve().parent
DATA_DIR = PROJECT_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)

MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
M = f"{{{MAIN_NS}}}"
R = f"{{{REL_NS}}}"
P = f"{{{PKG_REL_NS}}}"

FILTER_FIELDS = [
    "ano", "uf", "nm_rgint", "municipio", "porte_imovel", "tipificacao_car",
    "car_contrata_credit", "car_superior_uma_operacao", "multi_car", "finalidade",
    "atividade", "modalidade", "produto", "nome_programa",
]
NUMERIC_FIELDS = {"area_ha", "m_fiscal", "ano", "vl_parc_credito", "contratos", "cd_uf", "cod_municipio_ibge", "id"}
EXPECTED_SHEETS = ["dicionario_variaveis", "plan_geral", "plan_programa", "plan_finalidade", "plan_atividade"]


def col_index(cell_ref: str) -> int:
    letters = re.sub(r"[^A-Z]", "", cell_ref.upper())
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def excel_serial_to_iso(value: str) -> str:
    try:
        serial = float(value)
    except Exception:
        return value
    if serial <= 0:
        return value
    dt = datetime(1899, 12, 30) + timedelta(days=serial)
    if dt.hour == 0 and dt.minute == 0 and dt.second == 0:
        return dt.date().isoformat()
    return dt.isoformat(sep=" ", timespec="seconds")


def format_cell_text(value: str | None, header: str | None = None) -> str:
    if value is None:
        return ""
    text = str(value)
    if header == "data_insercao_curupira" and re.fullmatch(r"\d+(\.\d+)?", text):
        return excel_serial_to_iso(text)
    return text


def as_float(value: Any) -> float:
    if value in (None, ""):
        return 0.0
    try:
        return float(value)
    except Exception:
        try:
            return float(str(value).replace(".", "").replace(",", "."))
        except Exception:
            return 0.0


def as_intish(value: Any) -> int | None:
    if value in (None, ""):
        return None
    try:
        return int(float(value))
    except Exception:
        return None


def load_shared_strings(zf: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in zf.namelist():
        return []
    out: list[str] = []
    with zf.open("xl/sharedStrings.xml") as f:
        for _, elem in etree.iterparse(f, events=("end",), tag=f"{M}si"):
            texts = [t.text or "" for t in elem.iter(f"{M}t")]
            out.append("".join(texts))
            elem.clear()
    return out


def load_sheet_paths(zf: zipfile.ZipFile) -> OrderedDict[str, str]:
    rels = {}
    rel_root = etree.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
    for rel in rel_root:
        rid = rel.attrib.get("Id")
        target = rel.attrib.get("Target")
        if rid and target:
            rels[rid] = posixpath.normpath(posixpath.join("xl", target))

    sheets = OrderedDict()
    wb_root = etree.fromstring(zf.read("xl/workbook.xml"))
    for sheet in wb_root.findall(f".//{M}sheet"):
        name = sheet.attrib.get("name")
        rid = sheet.attrib.get(f"{R}id")
        if name and rid in rels:
            sheets[name] = rels[rid]
    return sheets


def cell_value(cell, shared_strings: list[str]) -> str:
    cell_type = cell.attrib.get("t")
    if cell_type == "inlineStr":
        return "".join([t.text or "" for t in cell.iter(f"{M}t")])
    v = cell.find(f"{M}v")
    if v is None or v.text is None:
        return ""
    raw = v.text
    if cell_type == "s":
        try:
            return shared_strings[int(raw)]
        except Exception:
            return raw
    if cell_type == "b":
        return "TRUE" if raw == "1" else "FALSE"
    return raw


def iter_sheet_rows(zf: zipfile.ZipFile, sheet_path: str, shared_strings: list[str]) -> Iterator[list[str]]:
    with zf.open(sheet_path) as f:
        for _, elem in etree.iterparse(f, events=("end",), tag=f"{M}row"):
            row: list[str] = []
            for cell in elem.findall(f"{M}c"):
                ref = cell.attrib.get("r", "A1")
                idx = col_index(ref)
                if idx >= len(row):
                    row.extend([""] * (idx - len(row) + 1))
                row[idx] = cell_value(cell, shared_strings)
            yield row
            elem.clear()
            while elem.getprevious() is not None:
                del elem.getparent()[0]


def normalize_headers(headers: list[str], rename_contracts: bool = False) -> list[str]:
    out = [str(h).strip() for h in headers]
    if rename_contracts:
        out = ["contratos" if h == "cotratos" else h for h in out]
    return out


def write_simple_sheet(zf: zipfile.ZipFile, sheet_path: str, sheet_name: str, out_name: str, shared_strings: list[str], rename_contracts: bool = False) -> dict[str, Any]:
    rows = iter_sheet_rows(zf, sheet_path, shared_strings)
    headers = normalize_headers(next(rows), rename_contracts=rename_contracts)
    n = 0
    out_path = DATA_DIR / out_name
    with out_path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(headers)
        for row in rows:
            n += 1
            if len(row) < len(headers):
                row.extend([""] * (len(headers) - len(row)))
            writer.writerow([format_cell_text(row[i] if i < len(row) else "", headers[i]) for i in range(len(headers))])
    return {"sheet": sheet_name, "file": f"data/{out_name}", "rows": n, "columns": headers}


def process_plan_geral(zf: zipfile.ZipFile, sheet_path: str, shared_strings: list[str]) -> dict[str, Any]:
    rows = iter_sheet_rows(zf, sheet_path, shared_strings)
    headers = normalize_headers(next(rows))
    idx = {h: i for i, h in enumerate(headers)}
    out_path = DATA_DIR / "plan_geral.csv"

    uniques: dict[str, set[str]] = {f: set() for f in FILTER_FIELDS}
    anos: set[int] = set()
    unique_cars: dict[str, float] = {}
    unique_muns: set[str] = set()
    totals = {"valor_credito": 0.0, "contratos": 0.0, "cars_unicos": 0, "municipios": 0, "area_ha_cars_unicos": 0.0}
    n = 0

    def get_from_clean(cleaned: list[str], field: str) -> str:
        i = idx.get(field)
        if i is None or i >= len(cleaned):
            return ""
        return cleaned[i]

    with out_path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(headers)
        for row in rows:
            n += 1
            if len(row) < len(headers):
                row.extend([""] * (len(headers) - len(row)))
            cleaned = [format_cell_text(row[i] if i < len(row) else "", headers[i]) for i in range(len(headers))]
            writer.writerow(cleaned)

            for field in FILTER_FIELDS:
                val = get_from_clean(cleaned, field)
                if val != "":
                    if field == "ano":
                        y = as_intish(val)
                        if y is not None:
                            anos.add(y)
                            uniques[field].add(str(y))
                    else:
                        uniques[field].add(str(val))

            totals["valor_credito"] += as_float(get_from_clean(cleaned, "vl_parc_credito"))
            totals["contratos"] += as_float(get_from_clean(cleaned, "contratos"))
            cod = get_from_clean(cleaned, "cod_imovel")
            if cod and cod not in unique_cars:
                unique_cars[cod] = as_float(get_from_clean(cleaned, "area_ha"))
            mun_code = get_from_clean(cleaned, "cod_municipio_ibge") or get_from_clean(cleaned, "municipio")
            if mun_code:
                unique_muns.add(str(mun_code))

    totals["cars_unicos"] = len(unique_cars)
    totals["municipios"] = len(unique_muns)
    totals["area_ha_cars_unicos"] = sum(unique_cars.values())

    def sort_key(value: str):
        try:
            return (0, int(float(value)))
        except Exception:
            return (1, value.casefold())

    return {
        "sheet_info": {"sheet": "plan_geral", "file": "data/plan_geral.csv", "rows": n, "columns": headers},
        "filters": {k: sorted(v, key=sort_key) for k, v in uniques.items()},
        "years": sorted(anos),
        "totals": totals,
    }


def main() -> None:
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else PROJECT_DIR / "resultados_credito.xlsx"
    if not source.exists():
        raise FileNotFoundError(f"Planilha não encontrada: {source}")

    for item in DATA_DIR.glob("*.csv"):
        item.unlink()
    if (DATA_DIR / "metadata.json").exists():
        (DATA_DIR / "metadata.json").unlink()

    with zipfile.ZipFile(source) as zf:
        shared_strings = load_shared_strings(zf)
        sheet_paths = load_sheet_paths(zf)
        missing = [s for s in EXPECTED_SHEETS if s not in sheet_paths]
        if missing:
            raise ValueError(f"Abas ausentes: {missing}")

        generated = []
        geral = process_plan_geral(zf, sheet_paths["plan_geral"], shared_strings)
        generated.append(geral["sheet_info"])
        generated.append(write_simple_sheet(zf, sheet_paths["plan_programa"], "plan_programa", "plan_programa.csv", shared_strings, rename_contracts=True))
        generated.append(write_simple_sheet(zf, sheet_paths["plan_finalidade"], "plan_finalidade", "plan_finalidade.csv", shared_strings, rename_contracts=True))
        generated.append(write_simple_sheet(zf, sheet_paths["plan_atividade"], "plan_atividade", "plan_atividade.csv", shared_strings, rename_contracts=True))
        generated.append(write_simple_sheet(zf, sheet_paths["dicionario_variaveis"], "dicionario_variaveis", "dicionario_variaveis.csv", shared_strings))

    metadata = {
        "source_file": source.name,
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "sheets": generated,
        "filters": geral["filters"],
        "years": geral["years"],
        "periodo": {"min": min(geral["years"]) if geral["years"] else None, "max": max(geral["years"]) if geral["years"] else None},
        "totals": geral["totals"],
        "field_roles": {
            "metrics": ["vl_parc_credito", "contratos"],
            "numeric": sorted(NUMERIC_FIELDS),
            "filters": FILTER_FIELDS,
            "territories": ["uf", "nm_rgint", "municipio"],
            "dimensions": ["nome_programa", "finalidade", "atividade", "modalidade", "produto", "porte_imovel", "tipificacao_car"],
        },
        "notes": [
            "A coluna cotratos das abas agregadas foi padronizada como contratos.",
            "Os filtros usam apenas variáveis existentes na planilha enviada.",
            "Os campos vazios são preservados na base; nos gráficos aparecem como Não informado.",
            "A área total é calculada sem duplicar CARs repetidos por múltiplas operações.",
            "Se houver 2026 na base, o dashboard informa que o ano pode representar período parcial.",
        ],
    }
    (DATA_DIR / "metadata.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "rows_plan_geral": geral["sheet_info"]["rows"], "periodo": metadata["periodo"], "files": [g["file"] for g in generated]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
