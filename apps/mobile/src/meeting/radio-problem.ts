export type RadioProblem =
  | 'denied'
  | 'off'
  | 'unsupported'
  | 'cannot_receive'
  | 'location_off'
  | 'failed';

/** Null means nothing went wrong, because this app stopped or replaced the broadcast itself. */
export function radioProblem(error: unknown, receiving: boolean): RadioProblem | null {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  switch (code) {
    case 'ERR_BEACON_STOPPED':
      return null;
    case 'ERR_BEACON_DENIED':
      return 'denied';
    case 'ERR_BEACON_OFF':
      return 'off';
    case 'ERR_BEACON_LOCATION_OFF':
      return 'location_off';
    case 'ERR_BEACON_UNSUPPORTED':
      // Some Android phones can listen but not broadcast, and only the start call says so.
      return receiving ? 'cannot_receive' : 'unsupported';
    default:
      return 'failed';
  }
}
