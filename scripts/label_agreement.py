"""Compare independent labels. See tools/labeler/README.md for adjudication."""
import argparse
import json
import math
from collections import Counter
from decimal import Decimal
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

SCHEMA = Path(__file__).resolve().parents[1] / 'schemas/labels.schema.json'
VALIDATOR = Draft202012Validator(json.loads(SCHEMA.read_text()), format_checker=FormatChecker())


def read_folder(folder, independent=True):
    if not folder.is_dir():
        raise ValueError(f'{folder}: expected a folder')
    records = {}
    for path in sorted(folder.glob('*.json')):
        try:
            row = json.loads(path.read_text(encoding='utf-8'))
            error = next(VALIDATOR.iter_errors(row), None)
            if error:
                raise ValueError(f'{error.json_path}: {error.message}')
            if not all(math.isfinite(row[k]) for k in ('onset_s', 'impact_s', 'fps') if k in row):
                raise ValueError('times and frame rate must be finite')
            if row['onset_s'] > row['impact_s'] or row.get('onset_frame', 0) > row.get('impact_frame', 0):
                raise ValueError('impact precedes onset')
            key = row['recording_id']
            if key in records:
                raise ValueError(f'duplicate recording {key}')
            records[key] = row
        except ValueError as exc:
            raise ValueError(f'{path.name}: {exc}') from exc
    if independent and len({r['rater_id'] for r in records.values()}) > 1:
        raise ValueError(f'{folder}: expected one independent rater')
    return records


def compare(first, second, tolerance, decisions=None):
    """Compare absolute time gaps inclusively at the tolerance boundary."""
    decisions = decisions or {}
    if not math.isfinite(tolerance) or tolerance < 0:
        raise ValueError('tolerance must be finite and nonnegative')
    if first.keys() != second.keys():
        raise ValueError(f'unmatched recordings: {sorted(first.keys() ^ second.keys())}')
    sources = {r['label'] for rows in (first, second, decisions) for r in rows.values()}
    if len(sources) > 1:
        raise ValueError('compare simulated and recorded labels separately')
    source = next(iter(sources), None)
    label = 'RECORDED (team labels)' if source == 'RECORDED' else 'TBD'
    report = dict(label=label, source=source, n=len(first), tolerance_s=tolerance,
                  direction_agreement=None, cohen_kappa=None, recordings=[], needs_resolution=[])
    resolved = []
    for key in sorted(first):
        a, b = first[key], second[key]
        if a['rater_id'] == b['rater_id']:
            raise ValueError(f'{key}: raters must be distinct')
        gaps = {k: abs(Decimal(str(a[k])) - Decimal(str(b[k]))) for k in ('onset_s', 'impact_s')}
        same = a['direction'] == b['direction']
        conflict = not same or max(gaps.values()) > Decimal(str(tolerance))
        report['recordings'].append(dict(
            recording_id=key, onset_difference_s=float(gaps['onset_s']),
            impact_difference_s=float(gaps['impact_s']), direction_agrees=same,
            disagreement=conflict, adjudicated=key in decisions))
        if key in decisions:
            resolved.append(dict(decisions[key], method='adjudicated'))
        elif conflict:
            report['needs_resolution'].append(key)
        else:
            resolved.append(dict(recording_id=key, method='mean', direction=a['direction'],
                                 onset_s=a['onset_s']/2 + b['onset_s']/2,
                                 impact_s=a['impact_s']/2 + b['impact_s']/2))
    unknown = decisions.keys() - first.keys()
    if unknown:
        raise ValueError(f'unknown adjudications: {sorted(unknown)}')
    n = len(first)
    if n:
        counts = [Counter(r['direction'] for r in rows.values()) for rows in (first, second)]
        expected = sum(counts[0][d] * counts[1][d] for d in counts[0])
        matches = sum(r['direction_agrees'] for r in report['recordings'])
        report['direction_agreement'] = matches / n
        if expected != n*n:
            report['cohen_kappa'] = (n*matches - expected) / (n*n - expected)
    return report, resolved if n and not report['needs_resolution'] else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('first', type=Path)
    parser.add_argument('second', type=Path)
    parser.add_argument('--tolerance', type=float, required=True, help='maximum allowed gap in seconds')
    parser.add_argument('--decisions', type=Path, help='folder of adjudicated annotation JSON files')
    parser.add_argument('--out', type=Path, required=True, help='dedicated results directory')
    args = parser.parse_args()
    folders = [p.resolve() for p in (args.first, args.second, args.decisions) if p]
    if args.out.resolve() in folders:
        parser.error('keep results separate from annotations')
    try:
        report, resolved = compare(read_folder(args.first), read_folder(args.second), args.tolerance,
                                   read_folder(args.decisions, False) if args.decisions else {})
        args.out.mkdir(parents=True, exist_ok=True)
        target = args.out / 'resolved_labels.json'
        if resolved is None:
            target.unlink(missing_ok=True)
        else:
            data = dict(label=report['label'], source=report['source'], recordings=resolved)
            target.write_text(json.dumps(data, indent=2, allow_nan=False) + '\n', encoding='utf-8')
        (args.out / 'agreement.json').write_text(json.dumps(report, indent=2, allow_nan=False) + '\n',
                                                 encoding='utf-8')
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(f"{report['label']} — {report['n']} paired, {len(report['needs_resolution'])} unresolved")


if __name__ == '__main__':
    main()
