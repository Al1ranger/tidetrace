import { createClient } from 'genlayer-js';
import { studionet } from 'genlayer-js/chains';
import { TransactionHashVariant, type Hash } from 'genlayer-js/types';
import { getAddress } from 'viem';
import deployment from '../deployments/studio.json';

type Provider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, handler: () => void): void;
};

declare global { interface Window { ethereum?: Provider } }

export type Checkpoint = {
  creator: string;
  station: string;
  observed_at: string;
  threshold_mm: number;
  verdict: 'UNVERIFIED' | 'MET' | 'BELOW';
  measured_mm: number;
  digest: string;
};

export const explorer = 'https://explorer-studio.genlayer.com';
export const address = deployment.address ? getAddress(deployment.address) : undefined;
export const manifest = deployment;
export const reader = createClient({ chain: studionet });
export const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const hashPattern = /^0x[0-9a-f]{64}$/i;

export async function within<T>(task: Promise<T>, ms = 12000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Studio request timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readCheckpoint(id: string): Promise<Checkpoint> {
  if (!address) throw new Error('Studio deployment is unavailable in this build');
  const value = await within(reader.readContract({
    address, functionName: 'get_checkpoint', args: [id],
    transactionHashVariant: TransactionHashVariant.LATEST_FINAL,
  }));
  return JSON.parse(String(value)) as Checkpoint;
}

export async function wallet(prompt: boolean) {
  const provider = window.ethereum;
  if (!provider) throw new Error('Install an injected wallet such as MetaMask to create or verify');
  const accounts = await provider.request({ method: prompt ? 'eth_requestAccounts' : 'eth_accounts' });
  if (!Array.isArray(accounts) || !accounts[0]) throw new Error('Connect your wallet first');
  return { provider, account: getAddress(accounts[0]) };
}

export async function submit(
  functionName: string, args: (number | string)[], onBroadcast: (hash: Hash) => void,
) {
  if (!address) throw new Error('Studio deployment is unavailable in this build');
  const { provider, account } = await wallet(true);
  const chainId = '0x' + studionet.id.toString(16);
  if (Number(await provider.request({ method: 'eth_chainId' })) !== studionet.id) {
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
    } catch (error) {
      if ((error as { code?: number }).code !== 4902) throw error;
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId, chainName: 'GenLayer Studio',
          rpcUrls: [...studionet.rpcUrls.default.http], blockExplorerUrls: [explorer],
          nativeCurrency: { name: 'GEN', symbol: 'GEN', decimals: 18 },
        }],
      });
    }
  }
  if (Number(await provider.request({ method: 'eth_chainId' })) !== studionet.id) {
    throw new Error('Switch your wallet to GenLayer Studio (61999)');
  }
  const tracked: Provider = {
    async request(request) {
      const result = await provider.request(request);
      if (request.method === 'eth_sendTransaction' && typeof result === 'string' && hashPattern.test(result)) {
        onBroadcast(result as Hash);
      }
      return result;
    },
  };
  const client = createClient({ chain: studionet, account, provider: tracked });
  const quote = await within(client.estimateTransactionFees({
    leaderTimeunitsAllocation: 100n, validatorTimeunitsAllocation: 200n,
    rotations: [3n], appealRounds: 0n, totalMessageFees: 0n,
  }));
  if (quote.feeValue > 110_000_000_000_000_000n) throw new Error('Unexpected Studio fee quote');
  return client.writeContract({
    address, functionName, args, value: 0n, leaderOnly: false,
    fees: { distribution: quote.distribution, feeValue: quote.feeValue },
  });
}

export function successful(receipt: Awaited<ReturnType<typeof reader.getTransaction>>) {
  const studio = receipt as typeof receipt & { result_name?: string; leader_only?: boolean };
  return receipt.statusName === 'FINALIZED' &&
    (studio.result_name ?? receipt.resultName) === 'MAJORITY_AGREE' &&
    studio.leader_only !== true && receipt.txExecutionResultName === 'FINISHED_WITH_RETURN';
}
