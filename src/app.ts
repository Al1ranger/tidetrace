import './style.css';
import type { Hash } from 'genlayer-js/types';
import {
  address, explorer, hashPattern, manifest, pause, reader, readCheckpoint, submit, successful, wallet, within,
  type Checkpoint,
} from './chain';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const input = (id: string) => el<HTMLInputElement>(id);
const link = (id: string) => el<HTMLAnchorElement>(id);
const checkpointId = input('checkpoint-id');
const station = el<HTMLSelectElement>('station');
const time = input('sample-time');
const threshold = input('threshold');
const idPattern = /^[a-f0-9]{32}$/;
const sessionKey = 'tidetrace-studio-61999-' + address;
const names: Record<string, string> = { '9414290': 'San Francisco', '8518750': 'The Battery', '9447130': 'Seattle' };
type Job = { hash: Hash; id: string };
let record: { id: string; value: Checkpoint } | undefined;
let pending: Job | undefined;
let busy = false;

function say(message: string) { el('status').textContent = message; }

function refreshControls() {
  button('connect').disabled = busy;
  button('create-button').disabled = busy || Boolean(pending) || !address;
  button('lookup-button').disabled = busy || !address;
  button('load-example').disabled = busy;
  button('verify').disabled = busy || Boolean(pending) || record?.value.verdict !== 'UNVERIFIED';
  button('resume').hidden = !pending || busy;
}

function noaaUrl(stationId: string, minutesUtc: string) {
  const slot = minutesUtc.slice(0, 10).replaceAll('-', '') + ' ' + minutesUtc.slice(11);
  const args = new URLSearchParams({
    begin_date: slot, end_date: slot, station: stationId,
    product: 'water_level', datum: 'MLLW', time_zone: 'gmt', units: 'metric', format: 'json',
  });
  return 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?' + args;
}

function shareUrl(id: string) {
  const url = new URL(window.location.href);
  url.search = new URLSearchParams({ id }).toString();
  url.hash = 'workspace';
  return url;
}

function formatHeight(mm: number) { return (mm / 1000).toFixed(3) + ' m'; }

function show(id: string, value: Checkpoint) {
  record = { id, value };
  checkpointId.value = id;
  window.history.replaceState(null, '', shareUrl(id));
  el('verdict').textContent = {
    UNVERIFIED: 'Awaiting verification',
    MET: 'Threshold met',
    BELOW: 'Below threshold',
  }[value.verdict];
  const detail = el('details');
  const entries = [
    ['Station', names[value.station] + ' · ' + value.station], ['Observation', value.observed_at + ' UTC'],
    ['Threshold', formatHeight(value.threshold_mm)], ['Creator', value.creator],
    ...(value.verdict === 'UNVERIFIED' ? [] : [
      ['Water level', formatHeight(value.measured_mm)], ['Evidence SHA-256', value.digest],
    ]),
  ];
  detail.replaceChildren();
  for (const [name, content] of entries) {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = name;
    description.textContent = content;
    detail.append(term, description);
  }
  link('proof-source').href = noaaUrl(value.station, value.observed_at);
  button('verify').hidden = value.verdict !== 'UNVERIFIED';
  el('record').hidden = false;
  el('no-record').hidden = true;
  refreshControls();
}

function setReceipt(hash: Hash) {
  link('tx-link').href = explorer + '/tx/' + hash;
  link('tx-link').hidden = false;
}

function remember(job?: Job) {
  pending = job;
  try {
    if (job) sessionStorage.setItem(sessionKey, JSON.stringify(job));
    else sessionStorage.removeItem(sessionKey);
  } catch { /* The current tab can still track the hash without storage. */ }
  if (job) setReceipt(job.hash);
  refreshControls();
}

function message(error: unknown) {
  const reason = error as { code?: number; message?: string };
  if (reason?.code === 4001 || /rejected by|denied/i.test(String(error))) return 'Wallet request declined.';
  const text = String(reason?.message ?? reason).split('\n', 1)[0];
  return text.length > 200 ? 'Studio or your wallet could not complete the request.' : text;
}

async function task(action: () => Promise<void>) {
  if (busy) return;
  busy = true;
  refreshControls();
  try { await action(); }
  catch (error) {
    say(pending ? 'A transaction was submitted. Resume tracking or open its explorer receipt.' : message(error));
  } finally {
    busy = false;
    refreshControls();
  }
}

async function inspect(id: string) {
  if (!idPattern.test(id)) throw new Error('Enter a 32-character checkpoint ID');
  record = undefined;
  el('record').hidden = true;
  el('no-record').hidden = false;
  say('Reading finalized Studio state…');
  show(id, await readCheckpoint(id));
  say('Finalized checkpoint loaded.');
}

async function track(job: Job) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const receipt = await within(reader.getTransaction({ hash: job.hash }), 6500).catch(() => undefined);
    if (receipt?.statusName === 'FINALIZED') {
      remember();
      if (!successful(receipt)) {
        const receiptText = JSON.stringify(receipt.consensus_data?.leader_receipt ?? []);
        say(receiptText.includes('NOAA verified observation is unavailable')
          ? 'NOAA has no verified sample for this slot yet. The checkpoint is still open.'
          : 'The transaction finalized with an error. View its explorer receipt.');
        return;
      }
      try {
        show(job.id, await readCheckpoint(job.id));
        say('Transaction finalized successfully.');
      } catch {
        checkpointId.value = job.id;
        say('Transaction finalized. Look up the checkpoint once Studio indexes it.');
      }
      return;
    }
    if (receipt?.statusName === 'CANCELED') {
      remember();
      say('Studio canceled the transaction.');
      return;
    }
    say(receipt ? 'Studio status · ' + receipt.statusName : 'Submitted. Waiting for the Studio receipt…');
    await pause(4000);
  }
  say('Still waiting for finality. Resume tracking without sending a new transaction.');
}

async function write(method: string, id: string, args: (string | number)[]) {
  if (pending) throw new Error('Resume the current transaction first');
  say('Confirm the transaction in your wallet…');
  window.history.replaceState(null, '', shareUrl(id));
  checkpointId.value = id;
  const hash = await submit(method, [id, ...args], hash => remember({ hash, id }));
  const job = { hash, id };
  remember(job);
  await track(job);
}

function fillExample() {
  station.value = '9414290';
  time.value = '2025-01-15T12:00';
  threshold.value = '1.000';
}

button('connect').onclick = () => void task(async () => {
  const { account } = await wallet(true);
  button('connect').textContent = account.slice(0, 6) + '…' + account.slice(-4);
  say('Wallet connected.');
});
window.ethereum?.on?.('accountsChanged', () => { button('connect').textContent = 'Connect wallet'; });

el<HTMLFormElement>('create').onsubmit = event => {
  event.preventDefault();
  void task(async () => {
    const mm = Math.round(threshold.valueAsNumber * 1000);
    if (!Number.isFinite(mm) || mm < -10000 || mm > 20000 || !time.validity.valid) {
      throw new Error('Choose a valid six-minute UTC slot and threshold');
    }
    const id = crypto.randomUUID().replaceAll('-', '');
    await write('create_checkpoint', id, [station.value, time.value.replace('T', ' '), mm]);
  });
};
el<HTMLFormElement>('lookup').onsubmit = event => {
  event.preventDefault();
  void task(() => inspect(checkpointId.value.trim().toLowerCase()));
};
button('verify').onclick = () => {
  if (record?.value.verdict === 'UNVERIFIED') {
    const { id } = record;
    void task(() => write('verify_checkpoint', id, []));
  }
};
button('load-example').onclick = () => {
  fillExample();
  if (!manifest.exampleId) {
    say('Example inputs loaded. Studio deployment is unavailable in this build.');
    return;
  }
  if (hashPattern.test(manifest.verifyTx)) setReceipt(manifest.verifyTx as Hash);
  void task(() => inspect(manifest.exampleId));
};
button('copy').onclick = async () => {
  if (!record) return;
  try {
    await navigator.clipboard.writeText(shareUrl(record.id).href);
    say('Checkpoint link copied.');
  } catch { say('Copy the checkpoint URL from your address bar.'); }
};
button('resume').onclick = () => {
  if (pending) {
    const job = pending;
    void task(() => track(job));
  }
};

fillExample();
link('sample-source').href = noaaUrl('9414290', '2025-01-15 12:00');
if (address) {
  link('contract-link').href = explorer + '/address/' + address;
  link('contract-link').hidden = false;
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Job | null;
    if (saved && hashPattern.test(saved.hash) && idPattern.test(saved.id)) remember(saved);
  } catch { /* An unavailable session store does not block navigation. */ }
  const requested = new URLSearchParams(location.search).get('id');
  if (pending) {
    checkpointId.value = pending.id;
    say('Resume tracking the last submitted transaction.');
  } else if (requested && idPattern.test(requested)) {
    if (requested === manifest.exampleId && hashPattern.test(manifest.verifyTx)) {
      setReceipt(manifest.verifyTx as Hash);
    }
    void task(() => inspect(requested));
  }
} else {
  say('Studio deployment is unavailable in this build.');
}
refreshControls();
