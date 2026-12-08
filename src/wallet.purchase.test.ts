import { beforeEach, describe, expect, it, vi } from 'vitest'

const walletMocks = vi.hoisted(() => ({
  padmaBalance: 100n * 10n ** 18n,
  balanceOf: vi.fn(),
  badgeOwned: vi.fn(),
  sendTransaction: vi.fn(),
  transfer: vi.fn(),
  wait: vi.fn(),
}))

vi.mock('ethers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ethers')>()
  return {
    ...actual,
    BrowserProvider: class {
      async listAccounts() {
        return [{ address: '0x1111111111111111111111111111111111111111' }]
      }

      async getNetwork() {
        return { chainId: 11155111n }
      }

      async getBalance() {
        return 2n * 10n ** 18n
      }

      async getSigner() {
        return {
          getAddress: async () => '0x1111111111111111111111111111111111111111',
          sendTransaction: walletMocks.sendTransaction,
        }
      }
    },
    Contract: class {
      balanceOf = walletMocks.balanceOf
      badgeOwned = walletMocks.badgeOwned
      transfer = walletMocks.transfer
    },
  }
})

import { parseEther } from 'ethers'
import { buyCreditsWithEth, buyCreditsWithPadma, TREASURY_ADDRESS } from './wallet'

const transactionHash = `0x${'a'.repeat(64)}`
const walletAddress = '0x1111111111111111111111111111111111111111'

describe('wallet credit purchases', () => {
  beforeEach(() => {
    walletMocks.padmaBalance = 100n * 10n ** 18n
    walletMocks.balanceOf.mockImplementation(async () => walletMocks.padmaBalance)
    walletMocks.badgeOwned.mockResolvedValue(false)
    walletMocks.wait.mockResolvedValue({ status: 1 })
    walletMocks.sendTransaction.mockResolvedValue({ hash: transactionHash, wait: walletMocks.wait })
    walletMocks.transfer.mockImplementation(async () => {
      walletMocks.padmaBalance = 50n * 10n ** 18n
      return { hash: transactionHash, wait: walletMocks.wait }
    })
    window.ethereum = {
      request: async () => [],
      on: () => undefined,
      removeListener: () => undefined,
      selectedAddress: walletAddress,
    }
  })

  it('reports the approval and confirmation stages before a confirmed ETH purchase', async () => {
    let confirmReceipt: ((receipt: { status: number }) => void) | undefined
    walletMocks.wait.mockReturnValue(new Promise((resolve) => {
      confirmReceipt = resolve
    }))
    const phases: string[] = []
    const pending = buyCreditsWithEth((phase) => phases.push(phase))

    await vi.waitFor(() => expect(phases).toEqual(['awaiting-approval', 'confirming']))
    expect(walletMocks.sendTransaction).toHaveBeenCalledWith({
      to: TREASURY_ADDRESS,
      value: parseEther('0.001'),
    })
    confirmReceipt?.({ status: 1 })
    const result = await pending

    expect(result.transactionStatus).toBe('confirmed')
    expect(result.transactionHash).toBe(transactionHash)
    expect(result.balance).toBe('2.0 ETH')
  })

  it('marks a MetaMask rejection without treating it as a confirmed purchase', async () => {
    walletMocks.sendTransaction.mockRejectedValue(Object.assign(new Error('User rejected the request.'), { code: 4001 }))

    const result = await buyCreditsWithEth()

    expect(result.transactionStatus).toBe('failed')
    expect(result.transactionErrorKind).toBe('rejected')
  })

  it('rejects a PADMA purchase when fewer than 50 tokens are available', async () => {
    walletMocks.padmaBalance = 49n * 10n ** 18n

    const result = await buyCreditsWithPadma()

    expect(result.transactionStatus).toBe('failed')
    expect(result.error).toBe('Insufficient PADMA balance.')
    expect(walletMocks.transfer).not.toHaveBeenCalled()
  })

  it('transfers PADMA and refreshes the token balance after confirmation', async () => {
    const result = await buyCreditsWithPadma()

    expect(walletMocks.transfer).toHaveBeenCalledWith(TREASURY_ADDRESS, 50n * 10n ** 18n)
    expect(result.transactionStatus).toBe('confirmed')
    expect(result.padmaBalance).toBe('50.0 PADMA')
  })
})
