# v0.2.0
# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re

from genlayer import *


STATIONS = ("9414290", "8518750", "9447130")
NOAA = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
MIN_SAMPLE = datetime(2000, 1, 1, tzinfo=timezone.utc)


def source_url(station: str, observed_at: str) -> str:
    slot = observed_at[:10].replace("-", "") + "%20" + observed_at[11:13] + "%3A" + observed_at[14:]
    return (
        NOAA + "?begin_date=" + slot + "&end_date=" + slot + "&station=" + station
        + "&product=water_level&datum=MLLW&time_zone=gmt&units=metric&format=json"
    )


def observation_mm(url: str, station: str, observed_at: str) -> list:
    """Return a canonical report suitable for exact agreement."""
    try:
        response = gl.nondet.web.get(url)
        if response.status != 200 or len(response.body) > 8192:
            return ["UNAVAILABLE"]
        document = json.loads(response.body.decode("utf-8"))
        if document["metadata"]["id"] != station or len(document["data"]) != 1:
            return ["UNAVAILABLE"]
        row = document["data"][0]
        if row["t"] != observed_at or row["q"] != "v":
            return ["UNAVAILABLE"]
        height = row["v"]
        if not isinstance(height, str) or not re.fullmatch(r"-?[0-9]{1,2}\.[0-9]{3}", height):
            return ["UNAVAILABLE"]
        return ["VERIFIED", int(height.replace(".", ""))]
    except Exception:
        return ["UNAVAILABLE"]


@allow_storage
@dataclass
class Checkpoint:
    creator: Address
    station: str
    observed_at: str
    threshold_mm: i32
    verdict: str
    measured_mm: i32
    digest: str


class TideTrace(gl.Contract):
    checkpoints: TreeMap[str, Checkpoint]

    def __init__(self):
        pass

    @gl.public.write
    def create_checkpoint(self, checkpoint_id: str, station: str, observed_at: str, threshold_mm: int) -> None:
        self._validate_id(checkpoint_id)
        if checkpoint_id in self.checkpoints:
            raise gl.vm.UserError("Checkpoint already exists")
        if station not in STATIONS:
            raise gl.vm.UserError("Unsupported NOAA station")
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}", observed_at):
            raise gl.vm.UserError("Time must use YYYY-MM-DD HH:MM in UTC")
        try:
            instant = self._parse_utc(observed_at)
        except ValueError:
            raise gl.vm.UserError("Invalid UTC date")
        if instant < MIN_SAMPLE or instant.minute % 6 != 0:
            raise gl.vm.UserError("Use a six-minute sample from 2000 onward")
        if instant > self._now() + timedelta(days=30):
            raise gl.vm.UserError("Choose a time within 30 days")
        if not -10000 <= threshold_mm <= 20000:
            raise gl.vm.UserError("Threshold must be between -10 and 20 meters")
        self.checkpoints[checkpoint_id] = Checkpoint(
            creator=gl.message.sender_address, station=station, observed_at=observed_at,
            threshold_mm=i32(threshold_mm), verdict="UNVERIFIED", measured_mm=i32(0), digest="",
        )

    @gl.public.write
    def verify_checkpoint(self, checkpoint_id: str) -> None:
        checkpoint = self._checkpoint(checkpoint_id)
        if checkpoint.verdict != "UNVERIFIED":
            raise gl.vm.UserError("Checkpoint already verified")
        if self._parse_utc(checkpoint.observed_at) >= self._now():
            raise gl.vm.UserError("Observation time has not passed")
        station = checkpoint.station
        observed_at = checkpoint.observed_at
        url = source_url(station, observed_at)
        def fetch():
            return observation_mm(url, station, observed_at)

        report = gl.eq_principle.strict_eq(fetch)
        if report[0] != "VERIFIED":
            raise gl.vm.UserError("NOAA verified observation is unavailable")
        measured_mm = report[1]
        checkpoint.measured_mm = i32(measured_mm)
        checkpoint.verdict = "MET" if measured_mm >= checkpoint.threshold_mm else "BELOW"
        evidence = ["tidetrace/v1", station, observed_at, "MLLW", "verified", measured_mm]
        checkpoint.digest = hashlib.sha256(json.dumps(evidence, separators=(",", ":")).encode()).hexdigest()
        self.checkpoints[checkpoint_id] = checkpoint

    @gl.public.view
    def get_checkpoint(self, checkpoint_id: str) -> str:
        checkpoint = self._checkpoint(checkpoint_id)
        return json.dumps({
            "creator": str(checkpoint.creator), "station": checkpoint.station,
            "observed_at": checkpoint.observed_at, "threshold_mm": int(checkpoint.threshold_mm),
            "verdict": checkpoint.verdict, "measured_mm": int(checkpoint.measured_mm),
            "digest": checkpoint.digest, "source_url": source_url(checkpoint.station, checkpoint.observed_at),
        }, separators=(",", ":"))

    def _validate_id(self, checkpoint_id: str) -> None:
        if not re.fullmatch(r"[a-f0-9]{32}", checkpoint_id):
            raise gl.vm.UserError("Invalid checkpoint ID")

    def _checkpoint(self, checkpoint_id: str) -> Checkpoint:
        self._validate_id(checkpoint_id)
        if checkpoint_id not in self.checkpoints:
            raise gl.vm.UserError("Checkpoint not found")
        return self.checkpoints[checkpoint_id]

    def _parse_utc(self, observed_at: str) -> datetime:
        return datetime.fromisoformat(observed_at + ":00+00:00")

    def _now(self) -> datetime:
        return datetime.fromisoformat(gl.message_raw["datetime"].replace("Z", "+00:00"))
