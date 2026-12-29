import { type Api, ApiError, isRefusal } from '../api';
import { newKey, openApproval } from '../approval';
import { useMachine } from '../run-machine';
import { useSense } from '../sense';
import { useWatch } from '../watch';
import { nearest } from './closeness';
import { type Effect, type Event, radioFor, START, step, watchedMeeting } from './machine';

export function useMeeting(api: Api, onSignedOut: () => void) {
  function perform(effect: Effect, send: (event: Event) => void) {
    const failed = (error: unknown, event: Event) => {
      if (error instanceof ApiError && error.status === 401) onSignedOut();
      send(event);
    };
    switch (effect.do) {
      case 'command': {
        const { run, command } = effect;
        api.meeting(command).then(
          (meeting) => send({ type: 'view', run, meeting }),
          (error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'UNAVAILABLE';
            if (code === 'MEETING_IN_PAYMENT' && command.op === 'leave') {
              api.readMeeting(command.meetingId).then(
                (meeting) => send({ type: 'view', run, meeting }),
                () => {}
              );
              return;
            }
            failed(error, { type: 'call_failed', run, code });
          }
        );
        return;
      }
      case 'prepare': {
        const { run, meetingId, amount, key } = effect;
        api.prepare(meetingId, amount, key).then(
          ({ intentId, approvalUrl }) => send({ type: 'prepared', run, intentId, approvalUrl }),
          (error: unknown) =>
            failed(error, { type: 'prepare_failed', run, refused: isRefusal(error) })
        );
        return;
      }
      case 'open_sheet':
        void openApproval(effect.url).then(() => send({ type: 'sheet_closed', run: effect.run }));
        return;
      case 'cancel_approval':
        // Success and failure both arrive as the meeting's payment state.
        api.cancelApproval(effect.intentId, newKey()).catch(() => {});
    }
  }
  const [state, send] = useMachine(START, step, perform);

  const { closeness } = useSense({
    radioFor: (toward) => radioFor(state, toward),
    partner: 'beacon' in state ? state.beacon : null,
    timed: 'expiresAt' in state,
    onSense(heard, now) {
      send({ type: 'near', nearest: nearest(heard, now) });
      send({ type: 'tick', now });
    },
    onBlocked: (problem) => send({ type: 'radio', problem }),
  });

  const meetingId = watchedMeeting(state);
  const { run } = state;
  useWatch({
    api,
    key: meetingId && `${run} ${meetingId}`,
    read: () => api.readMeeting(meetingId!),
    onRead: (meeting) => send({ type: 'view', run, meeting }),
    until: ({ expiresAt }) => expiresAt,
    onSignedOut,
  });

  return { state, send, closeness } as const;
}
