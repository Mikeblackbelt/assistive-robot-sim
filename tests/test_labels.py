"""Run with python tests/test_labels.py. All inputs are synthetic."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import label_agreement as agreement


def sample(rater='A', **changes):
    row = dict(label='SIMULATED', rater_id=rater, recording_id='trial', onset_s=1.1,
               impact_s=1.8, direction='left', notes='', tool_version='test',
               timestamp='2026-01-01T10:00:00Z')
    return {**row, **changes}


class Labels(unittest.TestCase):
    def test_schema(self):
        validator = agreement.VALIDATOR
        validator.check_schema(validator.schema)
        validator.validate(sample())
        validator.validate(sample(fps=25, onset_frame=2, impact_frame=4))
        for invalid in [dict(direction='sideways'), dict(impact_s=-1), dict(onset_frame=1),
                        dict(rater_id='../demo'), dict(timestamp='yesterday'), dict(score=1)]:
            self.assertFalse(validator.is_valid(sample(**invalid)), invalid)

    def test_kappa(self):
        def labels(rater, directions):
            return {str(i): sample(rater, recording_id=str(i), direction=d)
                    for i, d in enumerate(directions)}
        first = labels('A', ['left', 'left', 'right', 'right'])
        second = labels('B', ['left', 'right', 'right', 'right'])
        report, resolved = agreement.compare(first, second, 0)
        self.assertEqual(report['direction_agreement'], .75)
        self.assertEqual(report['cohen_kappa'], .5)
        self.assertEqual(report['needs_resolution'], ['1'])
        self.assertIsNone(resolved)
        self.assertEqual(report['label'], 'TBD')

    def test_inclusive_tolerance_and_undefined_kappa(self):
        a, b = {'trial': sample()}, {'trial': sample('B', onset_s=1.2, impact_s=1.9)}
        report, resolved = agreement.compare(a, b, .1)
        self.assertIsNone(report['cohen_kappa'])
        self.assertEqual(report['recordings'][0]['onset_difference_s'], .1)
        self.assertEqual(report['recordings'][0]['impact_difference_s'], .1)
        self.assertAlmostEqual(resolved[0]['onset_s'], 1.15)
        self.assertIsNone(agreement.compare(a, b, .099)[1])
        for value in [-1, float('nan'), float('inf')]:
            with self.assertRaises(ValueError):
                agreement.compare(a, b, value)

    def test_reject_incomplete_or_nonindependent_inputs(self):
        a = {'trial': sample()}
        for b in [{}, a, {'trial': sample('B', label='RECORDED')}]:
            with self.assertRaises(ValueError):
                agreement.compare(a, b, 0)
        report, resolved = agreement.compare({}, {}, 0)
        self.assertEqual(report['label'], 'TBD')
        self.assertIsNone(resolved)

    def test_reader(self):
        with TemporaryDirectory() as folder:
            folder = Path(folder)
            for row in [sample(impact_s=.2), sample(onset_s=float('nan')), sample(impact_s='2')]:
                (folder / 'a.json').write_text(json.dumps(row))
                with self.assertRaisesRegex(ValueError, 'a.json'):
                    agreement.read_folder(folder)
            for name in ['a', 'b']:
                (folder / (name + '.json')).write_text(json.dumps(sample()))
            with self.assertRaisesRegex(ValueError, 'duplicate'):
                agreement.read_folder(folder)

    def test_resolution_round_trip(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name, row in [('a', sample()), ('b', sample('B', impact_s=2.1)),
                              ('decisions', sample('team', impact_s=2.0))]:
                (root / name).mkdir()
                (root / name / 'trial.json').write_text(json.dumps(row))
            command = [sys.executable, agreement.__file__, 'a', 'b', '--out', 'result', '--tolerance', '.1']
            subprocess.run(command + ['--decisions', 'decisions'], cwd=root, check=True)
            path = root / 'result/resolved_labels.json'
            self.assertEqual(json.loads(path.read_text())['recordings'][0]['impact_s'], 2)
            subprocess.run(command, cwd=root, check=True)
            self.assertFalse(path.exists())
            report = json.loads((root / 'result/agreement.json').read_text())
            self.assertEqual(report['needs_resolution'], ['trial'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
