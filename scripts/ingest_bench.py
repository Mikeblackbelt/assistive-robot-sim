"""Validate a weighted-dummy bench CSV and publish an aggregate only.

Install with python -m pip install 'jsonschema[format-nongpl]>=4.18'.
Copy templates/bench_log.csv into _fetch/ and keep the header. Use one coded ID
per test and yes/no flags. Leave inapplicable cells empty. Use seconds from a
common camera clock. Record four (x,y) floor-grid corners for coverage, and
leave flat_in_zone_s blank on a miss. Never enter identifying details.

    python scripts/ingest_bench.py _fetch/bench_log.csv
    python scripts/ingest_bench.py _fetch/example.csv --demo --out _fetch/demo.json

A demo must stay out of the real results directory. This command never changes
the launcher configuration. Use an empty floor, a weighted dummy and a drop
rig only. Keep people away from the launcher.
"""
import argparse
import csv
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import io
import json
import math
from pathlib import Path
from statistics import median, quantiles
import tempfile

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1]
DEFAULT = ROOT / 'viewer/data/real/bench.json'
VERSION = '1.0.0'
SCHEMA = json.loads((ROOT / 'schemas/bench.schema.json').read_text())
VALIDATOR = Draft202012Validator(SCHEMA, format_checker=FormatChecker())
PROPS = SCHEMA['properties']
TYPES = PROPS['test_type']['enum']
CORNERS = set(SCHEMA['$defs']['footprint']['required'])
DROP = {'drop_height_m', 'bare_peak_g', 'cushion_peak_g'}
ZONE = {'obstacle_present', 'fired'}


def parse_row(fields):
    if None in fields or None in fields.values():
        raise ValueError('wrong number of columns')
    row = {k: v.strip() for k, v in fields.items() if v.strip()}
    for key, value in row.items():
        if PROPS[key].get('type') == 'number':
            try:
                row[key] = float(value)
                if not math.isfinite(row[key]):
                    raise ValueError
            except ValueError as exc:
                raise ValueError(f'{key} must be a finite number') from exc
    errors = [f'{e.json_path}: {e.message}' for e in VALIDATOR.iter_errors(row)]
    if errors:
        raise ValueError(', '.join(errors))
    if 'flat_in_zone_s' in row:
        if row['flat_in_zone_s'] < row['trigger_s']:
            raise ValueError('flat_in_zone_s precedes trigger_s')
        if row.get('landed_in_zone') == 'no':
            raise ValueError('flat_in_zone_s contradicts landed_in_zone=no')
    if CORNERS.intersection(row) and not CORNERS.issubset(row):
        raise ValueError('supply all four footprint corners or leave all blank')
    if row['test_type'] != 'drop' and DROP.intersection(row):
        raise ValueError('drop height and peaks belong to drop tests only')
    if row['test_type'] != 'landing_zone' and ZONE.intersection(row):
        raise ValueError('obstacle_present and fired belong to landing_zone tests only')
    if row.get('fired') == 'no' and ('flat_in_zone_s' in row or row.get('landed_in_zone') == 'yes'):
        raise ValueError('a refused launch cannot land in the zone')
    return row


def read_log(raw):
    reader = csv.DictReader(io.StringIO(raw.decode('utf-8-sig'), newline=''), strict=True)
    errors, rows, ids = [], [], set()
    try:
        header = reader.fieldnames or []
        if len(header) != len(PROPS) or set(header) != set(PROPS):
            missing = sorted(set(PROPS) - set(header))
            extra = sorted(set(header) - set(PROPS))
            raise ValueError(f'row 1: expected template header without duplicates, missing {missing}, extra {extra}')
        for fields in reader:
            try:
                row = parse_row(fields)
                if row['test_id'] in ids:
                    raise ValueError('duplicate test_id')
                ids.add(row['test_id'])
                rows.append(row)
            except ValueError as exc:
                errors.append(f'row {reader.line_num}: {exc}')
    except csv.Error as exc:
        raise ValueError(f'row {reader.reader.line_num}: {exc}') from exc
    if errors:
        raise ValueError('\n'.join(errors))
    if not rows:
        raise ValueError('no bench measurements in log')
    return rows


def timing(values):
    if not values:
        return dict(n=0, median=None, iqr=None, range=None)
    # Linear interpolation at (n-1)*p. A single observation has zero spread.
    q1, _, q3 = quantiles(values, method='inclusive') if len(values) > 1 else values * 3
    return dict(n=len(values), median=median(values), iqr=q3-q1, range=[min(values), max(values)])


def summarize(raw, demo=False):
    rows = read_log(raw)
    groups = {kind: [r for r in rows if r['test_type'] == kind] for kind in TYPES}
    times = [float(Decimal(str(r['flat_in_zone_s'])) - Decimal(str(r['trigger_s'])))
             for r in groups['deployment'] if 'flat_in_zone_s' in r]
    attempts = groups['deployment'] + groups['coverage']
    hits = sum(r['landed_in_zone'] == 'yes' for r in attempts)
    drops = {}
    for row in groups['drop']:
        ratio = row['cushion_peak_g'] / row['bare_peak_g']
        drops.setdefault(row['drop_height_m'], []).append(ratio)
    blocked = [r for r in groups['landing_zone'] if r['obstacle_present'] == 'yes']
    failures = [r['test_id'] for r in blocked if r['fired'] == 'yes']
    clear_refusals = sum(r['obstacle_present'] == 'no' and r['fired'] == 'no'
                         for r in groups['landing_zone'])
    return dict(
        label='DEMO' if demo else 'RECORDED (bench, weighted dummy)',
        n={k: len(v) for k, v in groups.items()},
        deployment_s=timing(times),
        coverage=dict(hits=hits, n=len(attempts), share=hits/len(attempts) if attempts else None),
        attenuation=[dict(height_m=h, n=len(values), ratios=values, median_ratio=median(values))
                     for h, values in sorted(drops.items())],
        landing_zone=dict(obstacle_trials=len(blocked), refusals=len(blocked)-len(failures),
                          failures=len(failures), failed_test_ids=failures, clear_refusals=clear_refusals),
        provenance=dict(sha256=hashlib.sha256(raw).hexdigest(), script_version=VERSION,
                        date=datetime.now(timezone.utc).date().isoformat()))


def ingest(source, out, demo=False):
    target = out.resolve()
    if target in (source.resolve(), (ROOT / 'config/launcher.json').resolve()) or target.suffix != '.json':
        raise ValueError('choose a separate JSON output file, never the launcher configuration')
    if demo and target.is_relative_to(DEFAULT.parent.resolve()):
        raise ValueError('use --out outside viewer/data/real for a demo')
    data = summarize(source.read_bytes(), demo)
    encoded = json.dumps(data, indent=2, allow_nan=False) + '\n'
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        try:
            tmp.write(encoded.encode('utf-8'))
            tmp.close()
            Path(tmp.name).replace(target)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('csv', type=Path)
    parser.add_argument('--out', type=Path, default=DEFAULT)
    parser.add_argument('--demo', action='store_true', help='label a synthetic exercise DEMO')
    args = parser.parse_args()
    try:
        data = ingest(args.csv, args.out, args.demo)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(f"{data['label']} — {sum(data['n'].values())} rows validated")
    if data['landing_zone']['failures']:
        print('FAIL — fired with an obstacle:', ', '.join(data['landing_zone']['failed_test_ids']))


if __name__ == '__main__':
    main()
