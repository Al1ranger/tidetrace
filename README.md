# TideTrace

TideTrace lets coastal data teams, researchers, and agent operators record
whether a NOAA tide gauge met a precommitted water-level threshold. A
checkpoint fixes a station, a six-minute UTC timestamp, and an integer
threshold in millimetres above Mean Lower Low Water (MLLW).

GenLayer validators independently fetch the NOAA CO-OPS water-level endpoint.
The contract requires exact agreement on a canonical observation report.
It checks the station, sample time and NOAA's verified quality flag before
writing `MET` or `BELOW`. It retains the measured value and a portable SHA-256
digest. When NOAA has no matching verified observation, the checkpoint stays
open for another attempt.

## Review the project

1. Open [TideTrace](https://al1ranger.github.io/tidetrace/) and select **Load
   example**. The historical San Francisco observation for 2025-01-15 12:00
   UTC is NOAA station 9414290. The demo threshold is 1.000 m.
2. For the write flow, connect an injected EIP-1193 wallet, keep the example
   inputs and choose **Create on GenLayer**. Confirm the wallet request on
   GenLayer Studio (61999). The app follows the transaction through finality
   and reads the new checkpoint.
3. Select **Verify on GenLayer**, confirm, then inspect the finalized record.
   The expected water level is 1.097 m, which meets the 1.000 m threshold.
   Open the NOAA response and the explorer receipt from the workspace.
4. Copy the checkpoint link and open it in another tab to read the same record
   without connecting a wallet.

The [Studio manifest](deployments/studio.json) holds the exact deployment,
checkpoint and receipt references. With project dependencies installed,
`npm run studio:verify` checks the deployed source hash, all three finalized
receipts, and the sample's finalized state.

A checkpoint supports historical samples and can be created up to 30 days in
advance. NOAA may take time to mark recent observations verified. The contract
records the first successful verification. The digest is SHA-256 of this
compact UTF-8 JSON array:
`["tidetrace/v1", stationId, utcMinute, "MLLW", "verified", measuredMm]`.
The checkpoint separately stores its threshold, owner, and verdict.

## Run locally

Use Node 24 and Python 3.12.

```sh
npm ci
npm run dev
npm run build
python -m pip install -r requirements.txt
genvm-lint check contracts/tide_trace.py --json
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python -m pytest -p gltest.direct.pytest_plugin tests -q
```

Direct tests execute the real contract source with the pinned GenVM SDK archive
and NOAA response fixtures. `npm run studio:demo` deploys a fresh Studio test instance using
a disposable wallet. It journals submitted hashes in `artifacts/studio-run.json`.

[NOAA CO-OPS Data API](https://api.tidesandcurrents.noaa.gov/api/prod/) ·
[GenLayer Studio documentation](https://docs.genlayer.com/developers/intelligent-contracts/tools/genlayer-studio)
