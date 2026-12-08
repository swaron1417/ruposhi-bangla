import { BrowserProvider, Contract, formatEther, formatUnits, parseEther, parseUnits } from 'ethers'
import deployment from './deployment/sepolia.json'

export const SEPOLIA_CHAIN_ID = '0xAA36A7'
export const TREASURY_ADDRESS = deployment.deployer

export type WalletStatus = 'disconnected' | 'connected' | 'wrong-network'
export type CreditPurchasePhase = 'awaiting-approval' | 'confirming'

export interface WalletDetails {
  status: WalletStatus
  address: string | null
  chainId: string | null
  balance: string
  padmaBalance?: string
  ownedBadges?: number[]
  transactionHash?: string | null
  transactionStatus?: 'idle' | 'pending' | 'confirmed' | 'failed'
  transactionErrorKind?: 'rejected' | 'failed'
  etherscanUrl?: string | null
  error: string | null
}

declare global {
  interface Window {
    ethereum?: {
      request: (args: { method: string; params?: unknown[] | Record<string, unknown>[] }) => Promise<unknown>
      on: (event: string, callback: (...args: unknown[]) => void) => void
      removeListener: (event: string, callback: (...args: unknown[]) => void) => void
      selectedAddress?: string | null
    }
  }
}

export function resolveWalletStatus(chainId: string | null | undefined, isConnected: boolean): WalletStatus {
  if (!isConnected || !chainId) {
    return 'disconnected'
  }
  return chainId.toLowerCase() === SEPOLIA_CHAIN_ID.toLowerCase() ? 'connected' : 'wrong-network'
}

export async function loadWalletDetails(): Promise<WalletDetails> {
  if (!window.ethereum) {
    return {
      status: 'disconnected',
      address: null,
      chainId: null,
      balance: '0 ETH',
      error: 'MetaMask is not installed.',
    }
  }

  try {
    const provider = new BrowserProvider(window.ethereum as never)
    const accounts = await provider.listAccounts()
    const network = await provider.getNetwork()
    const chainId = `0x${network.chainId.toString(16)}`
    const address = accounts[0]?.address ?? window.ethereum.selectedAddress ?? null

    const balance = address ? formatEther(await provider.getBalance(address)) : '0'

    return {
      status: resolveWalletStatus(chainId, accounts.length > 0),
      address,
      chainId,
      balance: `${balance} ETH`,
      error: null,
    }
  } catch (error) {
    return {
      status: 'disconnected',
      address: null,
      chainId: null,
      balance: '0 ETH',
      error: error instanceof Error ? error.message : 'Wallet lookup failed.',
    }
  }
}

export async function connectWallet(): Promise<WalletDetails> {
  if (!window.ethereum) {
    return {
      status: 'disconnected',
      address: null,
      chainId: null,
      balance: '0 ETH',
      error: 'MetaMask is not installed.',
    }
  }

  try {
    const provider = new BrowserProvider(window.ethereum as never)
    await provider.send('eth_requestAccounts', [])
    const network = await provider.getNetwork()
    const chainId = `0x${network.chainId.toString(16)}`
    const signer = await provider.getSigner()
    const address = await signer.getAddress()
    const balance = formatEther(await provider.getBalance(address))

    return {
      status: resolveWalletStatus(chainId, true),
      address,
      chainId,
      balance: `${balance} ETH`,
      error: null,
    }
  } catch (error) {
    return {
      status: 'disconnected',
      address: null,
      chainId: null,
      balance: '0 ETH',
      error: error instanceof Error ? error.message : 'Wallet connection failed.',
    }
  }
}

const PADMA_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function claimFaucet() returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
]
const BADGES_ABI = [
  'function badgeOwned(address owner, uint8 chapter) view returns (bool)',
  'function mintFreeBadge(uint8 chapter) returns (uint256)',
]

function contractAddress(value: string): string | null {
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? value : null
}

async function readContractState(details: WalletDetails, provider: BrowserProvider): Promise<WalletDetails> {
  if (details.status !== 'connected' || !details.address) return details
  const padmaAddress = contractAddress(import.meta.env.VITE_PADMA_TOKEN_ADDRESS || deployment.padmaToken)
  const badgeAddress = contractAddress(import.meta.env.VITE_RB_KEEPSAKES_ADDRESS || deployment.ruposhiKeepsakes)
  let padmaBalance = '0 PADMA'
  let ownedBadges: number[] = []
  try {
    if (padmaAddress) {
      const token = new Contract(padmaAddress, PADMA_ABI, provider)
      padmaBalance = `${formatUnits(await token.balanceOf(details.address), 18)} PADMA`
    }
  } catch { /* Contract configuration or network data may be unavailable. */ }
  try {
    if (badgeAddress) {
      const badges = new Contract(badgeAddress, BADGES_ABI, provider)
      for (let chapter = 1; chapter <= 5; chapter += 1) {
        if (await badges.badgeOwned(details.address, chapter)) ownedBadges.push(chapter)
      }
    }
  } catch { /* Badge contract is optional until deployment. */ }
  return { ...details, padmaBalance, ownedBadges, etherscanUrl: import.meta.env.VITE_ETHERSCAN_URL || deployment.network ? 'https://sepolia.etherscan.io' : null }
}

export async function loadWalletContractDetails(): Promise<WalletDetails> {
  const details = await loadWalletDetails()
  if (details.status !== 'connected' || !window.ethereum) return details
  try {
    return await readContractState(details, new BrowserProvider(window.ethereum as never))
  } catch (error) {
    return { ...details, error: error instanceof Error ? error.message : 'Contract lookup failed.' }
  }
}

export async function claimPadmaFaucet(): Promise<WalletDetails> {
  if (!window.ethereum) return { status: 'disconnected', address: null, chainId: null, balance: '0 ETH', padmaBalance: '0 PADMA', transactionStatus: 'failed', error: 'MetaMask is not installed.' }
  const details = await loadWalletContractDetails()
  if (details.status !== 'connected') return details
  const address = contractAddress(import.meta.env.VITE_PADMA_TOKEN_ADDRESS || deployment.padmaToken)
  if (!address) return { ...details, transactionStatus: 'failed', error: 'PADMA contract is not configured.' }
  try {
    const provider = new BrowserProvider(window.ethereum as never)
    const signer = await provider.getSigner()
    const contract = new Contract(address, PADMA_ABI, signer)
    const pending = await contract.claimFaucet()
    const hash = pending.hash as string
    const pendingDetails = { ...details, transactionHash: hash, transactionStatus: 'pending' as const, etherscanUrl: `https://sepolia.etherscan.io/tx/${hash}` }
    await pending.wait()
    return await readContractState({ ...pendingDetails, transactionStatus: 'confirmed' }, provider)
  } catch (error) {
    return { ...details, transactionStatus: 'failed', error: error instanceof Error ? error.message : 'Faucet claim failed.' }
  }
}

export async function mintChapterBadge(chapter: number): Promise<WalletDetails> {
  if (!window.ethereum) return { status: 'disconnected', address: null, chainId: null, balance: '0 ETH', ownedBadges: [], transactionStatus: 'failed', error: 'MetaMask is not installed.' }
  const details = await loadWalletContractDetails()
  if (details.status !== 'connected') return details
  if (!Number.isInteger(chapter) || chapter < 1 || chapter > 5) return { ...details, transactionStatus: 'failed', error: 'Invalid chapter badge.' }
  const address = contractAddress(import.meta.env.VITE_RB_KEEPSAKES_ADDRESS || deployment.ruposhiKeepsakes)
  if (!address) return { ...details, transactionStatus: 'failed', error: 'Keepsakes contract is not configured.' }
  try {
    const provider = new BrowserProvider(window.ethereum as never)
    const signer = await provider.getSigner()
    const contract = new Contract(address, BADGES_ABI, signer)
    const pending = await contract.mintFreeBadge(chapter)
    const hash = pending.hash as string
    const pendingDetails = { ...details, transactionHash: hash, transactionStatus: 'pending' as const, etherscanUrl: `https://sepolia.etherscan.io/tx/${hash}` }
    await pending.wait()
    return await readContractState({ ...pendingDetails, transactionStatus: 'confirmed' }, provider)
  } catch (error) {
    return { ...details, transactionStatus: 'failed', error: error instanceof Error ? error.message : 'Badge mint failed.' }
  }
}

function isWalletRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? error.code : undefined
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return code === 4001 || code === 'ACTION_REJECTED' || /user rejected/i.test(message)
}

async function purchaseCredits(
  payment: 'eth' | 'padma',
  onPhase?: (phase: CreditPurchasePhase) => void,
): Promise<WalletDetails> {
  onPhase?.('awaiting-approval')
  let details: WalletDetails = {
    status: 'disconnected', address: null, chainId: null, balance: '0 ETH', error: null,
  }
  let transactionHash: string | null = null

  try {
    if (!window.ethereum) throw new Error('MetaMask is not installed.')
    details = await loadWalletContractDetails()
    if (details.status !== 'connected' || !details.address) {
      throw new Error(details.status === 'wrong-network' ? 'Switch to Sepolia before purchasing credits.' : 'Connect a wallet before purchasing credits.')
    }

    const treasuryAddress = contractAddress(import.meta.env.VITE_TREASURY_ADDRESS || TREASURY_ADDRESS)
    if (!treasuryAddress) throw new Error('Treasury address is not configured correctly.')

    const provider = new BrowserProvider(window.ethereum as never)
    const network = await provider.getNetwork()
    if (network.chainId !== 11155111n) throw new Error('Switch to Sepolia before purchasing credits.')
    const signer = await provider.getSigner()

    let pending
    let token: Contract | undefined
    if (payment === 'eth') {
      pending = await signer.sendTransaction({ to: treasuryAddress, value: parseEther('0.001') })
    } else {
      const padmaAddress = contractAddress(import.meta.env.VITE_PADMA_TOKEN_ADDRESS || deployment.padmaToken)
      if (!padmaAddress) throw new Error('PADMA contract is not configured.')
      token = new Contract(padmaAddress, PADMA_ABI, signer)
      const balance = await token.balanceOf(details.address)
      const cost = parseUnits('50', 18)
      if (balance < cost) throw new Error('Insufficient PADMA balance.')
      pending = await token.transfer(treasuryAddress, cost)
    }

    transactionHash = pending.hash as string
    onPhase?.('confirming')
    const receipt = await pending.wait()
    if (!receipt || receipt.status !== 1) throw new Error('The Sepolia transaction was not confirmed successfully.')

    const balance = payment === 'eth'
      ? `${formatEther(await provider.getBalance(details.address))} ETH`
      : details.balance
    const padmaBalance = payment === 'padma' && token
      ? `${formatUnits(await token.balanceOf(details.address), 18)} PADMA`
      : details.padmaBalance
    return {
      ...details,
      balance,
      padmaBalance,
      transactionHash,
      transactionStatus: 'confirmed',
      etherscanUrl: `https://sepolia.etherscan.io/tx/${transactionHash}`,
      error: null,
    }
  } catch (error) {
    return {
      ...details,
      transactionHash,
      transactionStatus: 'failed',
      transactionErrorKind: isWalletRejection(error) ? 'rejected' : 'failed',
      error: error instanceof Error ? error.message : 'Credit purchase failed.',
    }
  }
}

export function buyCreditsWithEth(onPhase?: (phase: CreditPurchasePhase) => void): Promise<WalletDetails> {
  return purchaseCredits('eth', onPhase)
}

export function buyCreditsWithPadma(onPhase?: (phase: CreditPurchasePhase) => void): Promise<WalletDetails> {
  return purchaseCredits('padma', onPhase)
}

export async function switchToSepolia(): Promise<WalletDetails> {
  if (!window.ethereum) {
    return {
      status: 'disconnected',
      address: null,
      chainId: null,
      balance: '0 ETH',
      error: 'MetaMask is not installed.',
    }
  }

  try {
    await window.ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: SEPOLIA_CHAIN_ID }],
    })
    return loadWalletDetails()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to switch network.'
    return {
      status: 'wrong-network',
      address: null,
      chainId: null,
      balance: '0 ETH',
      error: message,
    }
  }
}
