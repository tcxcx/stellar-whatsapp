import { xdr } from '@stellar/stellar-sdk';

/** The network setting that tells how many ledgers the mark of a used approval stays readable. */
export function archivalSettings(minTemporaryTtl = 720) {
  const settings = new xdr.StateArchivalSettings({
    maxEntryTtl: 3_110_400,
    minTemporaryTtl,
    minPersistentTtl: 120_960,
    persistentRentRateDenominator: xdr.Int64.fromString('1'),
    tempRentRateDenominator: xdr.Int64.fromString('1'),
    maxEntriesToArchive: 1,
    liveSorobanStateSizeWindowSampleSize: 1,
    liveSorobanStateSizeWindowSamplePeriod: 1,
    evictionScanSize: 1,
    startingEvictionScanLevel: 1,
  });
  return xdr.LedgerEntryData.configSetting(
    xdr.ConfigSettingEntry.configSettingStateArchival(settings)
  ).toXdr('base64');
}
