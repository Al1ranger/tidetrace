import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { createAccount, createClient } from 'genlayer-js';
import { studionet } from 'genlayer-js/chains';
import { TransactionHashVariant } from 'genlayer-js/types';
import { getAddress } from 'viem';

const reader = createClient({ chain: studionet });
const source = (await readFile('contracts/tide_trace.py', 'utf8')).replaceAll('\r\n', '\n');
const digest = text => createHash('sha256').update(text).digest('hex');
const target = 'deployments/studio.json';
const journal = 'artifacts/studio-run.json';
const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');
const demo = ['9414290', '2025-01-15 12:00', 1000];
const expectedHeightMm = 1097;

const chainId = Number(await reader.request({ method: 'eth_chainId', params: [] }));
assert.equal(chainId, 61999, 'Only the GenLayer Studio simulator is supported');

async function receipt(hash, wait = false) {
  console.log('Transaction', hash);
  for (let attempt = 0; attempt < (wait ? 60 : 1); attempt++) {
    const item = await reader.getTransaction({ hash }).catch(() => undefined);
    if (item?.statusName === 'FINALIZED') {
      assert.equal(item.result_name ?? item.resultName, 'MAJORITY_AGREE');
      assert.notEqual(item.leader_only, true);
      assert.equal(item.txExecutionResultName, 'FINISHED_WITH_RETURN',
        JSON.stringify(item.consensus_data?.leader_receipt ?? []).slice(0, 1600));
      return item;
    }
    if (item?.statusName === 'CANCELED') throw new Error('Transaction canceled');
    if (wait) await pause(5000);
  }
  throw new Error('Finality has not been confirmed. Inspect the recorded hash.');
}

async function view(address, exampleId) {
  const raw = await reader.readContract({
    address, functionName: 'get_checkpoint', args: [exampleId],
    transactionHashVariant: TransactionHashVariant.LATEST_FINAL,
  });
  return JSON.parse(String(raw));
}

async function verify(record) {
  assert.equal(record.sourceSha256, digest(source));
  assert.equal(digest(await reader.getContractCode(record.address)), record.sourceSha256);
  const proof = await view(record.address, record.exampleId);
  assert.deepEqual([proof.station, proof.observed_at, proof.threshold_mm], demo);
  assert.equal(proof.measured_mm, expectedHeightMm);
  assert.equal(proof.verdict, 'MET');
  assert.equal(proof.digest, digest(JSON.stringify(['tidetrace/v1', ...demo.slice(0, 2), 'MLLW', 'verified', expectedHeightMm])));
  console.log(JSON.stringify({ chainId, address: record.address, proof }));
}

if (process.argv.length === 2) {
  const record = JSON.parse(await readFile(target, 'utf8'));
  for (const key of ['deploymentTx', 'createTx', 'verifyTx']) await receipt(record[key]);
  await verify(record);
} else {
  assert.deepEqual(process.argv.slice(2), ['--studio-demo'], 'Expected --studio-demo');
  await mkdir('artifacts', { recursive: true });
  const record = existsSync(journal) ? JSON.parse(await readFile(journal, 'utf8'))
    : { address: '', deploymentTx: '', exampleId: randomUUID().replaceAll('-', ''), createTx: '', verifyTx: '', sourceSha256: digest(source) };
  assert.equal(record.sourceSha256, digest(source));
  const account = createAccount();
  const writer = createClient({ chain: studionet, account });
  const quote = await writer.estimateTransactionFees({
    leaderTimeunitsAllocation: 100n, validatorTimeunitsAllocation: 200n,
    rotations: [3n], appealRounds: 0n, totalMessageFees: 0n,
  });
  assert.ok(quote.feeValue <= 110_000_000_000_000_000n, 'Unexpected Studio fee');
  const fees = { distribution: quote.distribution, feeValue: quote.feeValue };
  if (!record.verifyTx) await writer.request({ method: 'sim_fundAccount', params: [account.address, 1_000_000_000_000_000_000] });

  async function send(key, submit) {
    if (!record[key]) {
      record[key] = await submit();
      await save(journal, record);
    }
    return await receipt(record[key], true);
  }

  const deployed = await send('deploymentTx', () => writer.deployContract({ code: Buffer.from(source), args: [], fees, leaderOnly: false }));
  record.address = getAddress(deployed.data?.contract_address ?? deployed.txDataDecoded?.contractAddress);
  await save(journal, record);
  console.log('Contract', record.address);
  const write = (functionName, args) => writer.writeContract({ address: record.address, functionName, args, value: 0n, fees, leaderOnly: false });
  await send('createTx', () => write('create_checkpoint', [record.exampleId, ...demo]));
  await send('verifyTx', () => write('verify_checkpoint', [record.exampleId]));
  await verify(record);
  await save(target, record);
}
