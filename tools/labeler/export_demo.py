"""Write only the simulated waist measurements, never predictions or event times."""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def export(path):
    imu = json.loads((ROOT / 'viewer/data/sim_fall.json').read_text())['imu']
    with path.open('w', newline='', encoding='utf-8') as f:
        writer = csv.writer(f)
        writer.writerow(['label', 'time_s', 'ax', 'ay', 'az', 'gx', 'gy', 'gz'])
        for i, (acc, gyro) in enumerate(zip(imu['acc'], imu['gyro'], strict=True)):
            writer.writerow(['SIMULATED', round(imu['t0'] + i / imu['rate_hz'], 9), *acc, *gyro])


if __name__ == '__main__':
    target = ROOT / '_fetch' / 'simulated-fall.csv'
    target.parent.mkdir(exist_ok=True)
    export(target)
    print('SIMULATED:', target.relative_to(ROOT))
