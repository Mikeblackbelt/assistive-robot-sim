"""Synthetic bench exercises only. Run with python tests/test_bench.py."""
import csv
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import ingest_bench as bench

HEADER = (ROOT / 'templates/bench_log.csv').read_text().strip().split(',')


def make_log(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=HEADER)
    writer.writeheader()
    for i, row in enumerate(rows, 1):
        base = dict(test_id=f'T{i}', date='2026-01-01', side='left', spring_id='S',
                    fold_pattern='A', notes='Synthetic, private note')
        writer.writerow({**base, **row})
    return output.getvalue().encode()


def example():
    rows = [dict(test_type='deployment', trigger_s=5, flat_in_zone_s=5+t, landed_in_zone='yes')
            for t in [1, 2, 3, 6]]
    rows.append(dict(test_type='deployment', trigger_s=5, landed_in_zone='no'))
    rows.append(dict(test_type='coverage', landed_in_zone='no',
                     x1_m=-1, y1_m=0, x2_m=0, y2_m=0, x3_m=0, y3_m=1, x4_m=-1, y4_m=1))
    for height, peak in [(.5, 4), (.5, 6), (1, 8)]:
        rows.append(dict(test_type='drop', drop_height_m=height, bare_peak_g=10, cushion_peak_g=peak))
    for obstacle, fired in [('yes', 'no'), ('yes', 'yes'), ('no', 'no'), ('no', 'yes')]:
        rows.append(dict(test_type='landing_zone', obstacle_present=obstacle, fired=fired))
    return make_log(rows)


class Bench(unittest.TestCase):
    def test_schema_template_and_summary(self):
        bench.VALIDATOR.check_schema(bench.SCHEMA)
        self.assertEqual(HEADER, list(bench.PROPS))
        raw = example()
        data = bench.summarize(raw, demo=True)
        self.assertEqual(data['label'], 'DEMO')
        self.assertEqual(data['n'], dict(deployment=5, coverage=1, drop=3, landing_zone=4))
        self.assertEqual(data['deployment_s'], dict(n=4, median=2.5, iqr=2, range=[1, 6]))
        self.assertEqual(data['coverage'], dict(hits=4, n=6, share=4/6))
        self.assertEqual(data['attenuation'], [
            dict(height_m=.5, n=2, ratios=[.4, .6], median_ratio=.5),
            dict(height_m=1, n=1, ratios=[.8], median_ratio=.8)])
        self.assertEqual(data['provenance']['sha256'], hashlib.sha256(raw).hexdigest())
        self.assertEqual(data['provenance']['script_version'], bench.VERSION)
        self.assertRegex(data['provenance']['date'], r'^\d{4}-\d{2}-\d{2}$')
        self.assertNotIn('private note', json.dumps(data))

    def test_refusals_and_failures(self):
        data = bench.summarize(example(), demo=True)
        self.assertEqual(data['landing_zone'], dict(obstacle_trials=2, refusals=1, failures=1,
                                                    failed_test_ids=['T11'], clear_refusals=1))

    def test_invalid_rows(self):
        deployment = dict(test_type='deployment', trigger_s=5, flat_in_zone_s=6, landed_in_zone='yes')
        for changes, reason in [
            (dict(date='2025-02-29'), 'date'), (dict(test_type='unknown'), 'test_type'),
            (dict(side='up'), 'side'), (dict(landed_in_zone='maybe'), 'landed_in_zone'),
            (dict(trigger_s='nan'), 'finite'), (dict(flat_in_zone_s=4), 'precedes'),
            (dict(flat_in_zone_s=''), 'flat_in_zone_s'), (dict(x1_m=0), 'corners'),
            (dict(test_type='drop', drop_height_m=1, bare_peak_g=0, cushion_peak_g=2), 'bare_peak_g'),
            (dict(test_type='coverage'), 'x1_m'), (dict(test_type='landing_zone'), 'fired'),
            (dict(landed_in_zone='no'), 'contradicts'), (dict(fired='yes'), 'landing_zone'),
            (dict(test_id='T1'), 'duplicate')]:
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'row 3: .*' + reason):
                bench.summarize(make_log([deployment, {**deployment, **changes}]), demo=True)
        with self.assertRaisesRegex(ValueError, 'no bench'):
            bench.read_log(make_log([]))
        with self.assertRaisesRegex(ValueError, 'header'):
            bench.read_log(b'test_id,test_id\n')
        with self.assertRaisesRegex(ValueError, 'row 2: wrong number'):
            bench.read_log(make_log([]) + b'only,three,columns\n')

    def test_small_samples_and_empty_categories(self):
        one = dict(test_type='deployment', trigger_s=.1, flat_in_zone_s=.3, landed_in_zone='yes')
        data = bench.summarize(make_log([one]), demo=True)
        self.assertEqual(data['deployment_s'], dict(n=1, median=.2, iqr=0, range=[.2, .2]))
        drop = dict(test_type='drop', drop_height_m=.5, bare_peak_g=8, cushion_peak_g=4)
        data = bench.summarize(make_log([drop]), demo=True)
        self.assertIsNone(data['deployment_s']['median'])
        self.assertIsNone(data['coverage']['share'])
        self.assertEqual(data['landing_zone']['obstacle_trials'], 0)

    def test_validated_cli_and_no_partial_publish(self):
        with TemporaryDirectory() as temp:
            source, out = Path(temp) / 'test.csv', Path(temp) / 'summary.json'
            source.write_bytes(example())
            result = subprocess.run([sys.executable, bench.__file__, source, '--demo', '--out', out],
                                    capture_output=True, check=True, text=True)
            self.assertIn('FAIL', result.stdout)
            self.assertIn('T11', result.stdout)
            before = out.read_bytes()
            self.assertEqual(json.loads(before), bench.summarize(example(), demo=True))
            source.write_bytes(make_log([dict(test_type='drop'), dict(test_type='coverage')]))
            with self.assertRaisesRegex(ValueError, r'(?s)row 2:.*row 3:'):
                bench.ingest(source, out, demo=True)
            self.assertEqual(out.read_bytes(), before)

    def test_demo_and_configuration_guard(self):
        for target in [bench.DEFAULT, ROOT / 'config/launcher.json']:
            with self.assertRaises(ValueError):
                bench.ingest(Path('unused'), target, demo=True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
