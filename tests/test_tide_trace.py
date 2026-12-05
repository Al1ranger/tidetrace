import hashlib
import json
import re

import pytest
from glsim.engine import SimEngine
from glsim.state import StateStore


CREATOR = "0x" + "11" * 20
REVIEWER = "0x" + "22" * 20
ID = "a" * 32
STATION = "9414290"
SAMPLE = "2025-01-15 12:00"
SOURCE = (
    "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?"
    "begin_date=20250115%2012%3A00&end_date=20250115%2012%3A00"
    "&station=9414290&product=water_level&datum=MLLW&time_zone=gmt&units=metric&format=json"
)


@pytest.fixture
def world():
    engine = SimEngine(StateStore(chain_id=61999, seed="tidetrace-tests"))
    engine.activate()
    try:
        engine.vm.warp("2025-01-16T00:00:00+00:00")
        address, _ = engine.deploy("contracts/tide_trace.py", sender=CREATOR)

        def call(method, args, sender=CREATOR):
            import genlayer.gl as gl
            gl.message_raw["datetime"] = engine.vm._datetime
            return engine.call_method(address, method, args, sender=sender)

        yield engine.vm, call
    finally:
        engine.deactivate()


def mock_observation(vm, *, station=STATION, observed_at=SAMPLE, quality="v", value="1.097", http=200):
    vm.clear_mocks()
    payload = {"metadata": {"id": station}, "data": [{"t": observed_at, "v": value, "q": quality}]}
    vm.mock_web(re.escape(SOURCE) + "$", {"status": http, "body": json.dumps(payload)})


@pytest.mark.parametrize("value,threshold,verdict", [("1.097", 1000, "MET"), ("1.097", 1097, "MET"),
                                                        ("1.097", 1098, "BELOW"), ("-0.130", 0, "BELOW")])
def test_verified_observation_is_final_and_permissionless(world, value, threshold, verdict):
    vm, call = world
    call("create_checkpoint", [ID, STATION, SAMPLE, threshold])
    assert json.loads(call("get_checkpoint", [ID]))["verdict"] == "UNVERIFIED"
    mock_observation(vm, value=value)
    call("verify_checkpoint", [ID], REVIEWER)
    record = json.loads(call("get_checkpoint", [ID]))
    assert record["verdict"] == verdict
    assert record["creator"].lower() == CREATOR
    assert record["source_url"] == SOURCE
    assert record["measured_mm"] == int(value.replace(".", ""))
    canonical = ["tidetrace/v1", STATION, SAMPLE, "MLLW", "verified", record["measured_mm"]]
    assert record["digest"] == hashlib.sha256(json.dumps(canonical, separators=(",", ":")).encode()).hexdigest()
    with pytest.raises(Exception, match="already verified"):
        call("verify_checkpoint", [ID])
    with pytest.raises(Exception, match="already exists"):
        call("create_checkpoint", [ID, STATION, SAMPLE, threshold + 1], REVIEWER)


@pytest.mark.parametrize("changes", [{"quality": "p"}, {"http": 503}, {"station": "8518750"},
                                     {"observed_at": "2025-01-15 12:06"}, {"value": ""}, {"value": 1.097}])
def test_ineligible_evidence_leaves_checkpoint_open(world, changes):
    vm, call = world
    call("create_checkpoint", [ID, STATION, SAMPLE, 1000])
    mock_observation(vm, **changes)
    with pytest.raises(Exception, match="observation is unavailable"):
        call("verify_checkpoint", [ID], REVIEWER)
    assert json.loads(call("get_checkpoint", [ID]))["verdict"] == "UNVERIFIED"
    mock_observation(vm)
    call("verify_checkpoint", [ID], REVIEWER)
    assert json.loads(call("get_checkpoint", [ID]))["verdict"] == "MET"


@pytest.mark.parametrize("station,date,threshold,message", [
    ("example.com", SAMPLE, 1000, "Unsupported"),
    (STATION, "2025-02-30 12:00", 1000, "Invalid UTC date"),
    (STATION, "2025-01-15 12:01", 1000, "six-minute"),
    (STATION, "2026-01-15 12:00", 1000, "30 days"),
    (STATION, SAMPLE, 20001, "Threshold"),
])
def test_checkpoint_scope_is_validated(world, station, date, threshold, message):
    _, call = world
    with pytest.raises(Exception, match=message):
        call("create_checkpoint", [ID, station, date, threshold])


def test_future_commitment_cannot_be_checked_early(world):
    _, call = world
    call("create_checkpoint", [ID, STATION, "2025-01-17 12:00", 1000])
    with pytest.raises(Exception, match="has not passed"):
        call("verify_checkpoint", [ID])
    assert json.loads(call("get_checkpoint", [ID]))["verdict"] == "UNVERIFIED"
