export function recurringHandler(code: string) {
  return /\b(?:setInterval|pollTransaction|pollForTransaction|waitForTransactionReceipt|scheduled)\s*\(|\b(?:scheduled|refetchInterval|refreshInterval|pollingInterval)\s*:/.exec(
    code
  )?.[0];
}
