import { describe, expect, it } from 'vitest'
import { parseMarketAssetInput } from './marketAssets'

describe('market asset configuration', () => {
  it('normalizes and validates provider-specific source records', () => {
    expect(
      parseMarketAssetInput({
        assetId: 'bitcoin',
        symbol: ' BTC ',
        displayName: ' Bitcoin ',
        provider: 'coinmarketcap',
        cmcId: 1,
      }),
    ).toEqual({
      assetId: 'bitcoin',
      symbol: 'BTC',
      displayName: 'Bitcoin',
      source: {
        provider: 'coinmarketcap',
        cmcId: 1,
        symbol: 'BTC',
      },
    })

    expect(
      parseMarketAssetInput({
        assetId: 'eth-usdt',
        symbol: 'ETH',
        displayName: 'Ethereum',
        provider: 'coinglass',
        marketType: 'spot',
        exchange: ' Binance ',
        providerSymbol: ' ETHUSDT ',
      }),
    ).toMatchObject({
      source: {
        provider: 'coinglass',
        marketType: 'spot',
        exchange: 'Binance',
        symbol: 'ETHUSDT',
      },
    })
  })

  it('rejects invalid IDs and provider-specific combinations', () => {
    expect(
      parseMarketAssetInput({
        assetId: 'Bitcoin',
        symbol: 'BTC',
        displayName: 'Bitcoin',
        provider: 'coinmarketcap',
        cmcId: 1,
      }),
    ).toBeNull()
    expect(
      parseMarketAssetInput({
        assetId: 'bitcoin',
        symbol: 'BTC',
        displayName: 'Bitcoin',
        provider: 'coinmarketcap',
        cmcId: 0,
      }),
    ).toBeNull()
    expect(
      parseMarketAssetInput({
        assetId: 'eth-usdt',
        symbol: 'ETH',
        displayName: 'Ethereum',
        provider: 'coinglass',
        marketType: 'options',
        exchange: 'Binance',
        providerSymbol: 'ETHUSDT',
      }),
    ).toBeNull()
  })
})
