# Independent fall annotation

Open [index.html](index.html) directly in Chrome or Edge. No server, upload or build is needed.
Use coded identifiers only. Keep original data, downloads and review decisions outside version control.
Each rater works independently before seeing any predictions or another rater's marks.

## Try the simulated recording

Run `python tools/labeler/export_demo.py` from the repository root. Choose
`_fetch/simulated-fall.csv` on the page. Only time and waist measurements are exported.

- Supply a numeric CSV with a header, increasing nonnegative `time_s` in seconds, and
  `ax,ay,az` (acceleration) or `gx,gy,gz` (angular velocity) or both. Values retain their
  original units. Other data columns are ignored. A `label` column is required, with
  SIMULATED or RECORDED on every row. A file without it is rejected, so no trace is unlabelled.
- Optionally choose one constant-rate video or one folder of consecutive PNG, JPEG or WebP
  frames, sorted numerically by name. Enter its actual frame rate. Frame zero must coincide
  with the first CSV timestamp. Pre-align the inputs and convert variable-rate footage first.
  Only the overlapping interval is selectable. Changing media or rate clears the marks.
- Seek on the trace or slider, then step with the arrows. Mark onset and impact, select
  the direction from the subject's perspective, add optional notes and download the JSON.
  Save one file per recording in each rater's separate directory. Keep IDs consistent.

## Compare and settle labels

Install the schema validator with `python -m pip install 'jsonschema[format-nongpl]>=4.18'`.
Use a tolerance in seconds agreed by the team **before** comparing. From the repository root:

```sh
python tests/test_labels.py
python scripts/label_agreement.py _fetch/a _fetch/b --tolerance "$TOLERANCE" --out _fetch/result
```

The folders must cover identical recording IDs with different raters. The report gives absolute
time differences and unweighted direction agreement including unclear. Kappa is null if
undefined. SIMULATED exercises and empty inputs leave the team result TBD.

A difference strictly above tolerance or a different direction requires review. For each
flagged recording, agree on a new annotation together and download it under a team ID.
Re-run the command with `--decisions _fetch/decisions`. Decisions override individual
marks without changing the original agreement statistics. Other pairs use the mean of
the two timestamps and the shared direction. A dedicated output directory holds
`agreement.json` and, only for a complete settled set, `resolved_labels.json`.
Re-running with unresolved cases removes an obsolete resolved file from that directory.
