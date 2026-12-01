/**
 * The SDK's incoming call screen (`IncomingCall` in `RingingCallContent`), which the dogfood app
 * shows in its Call mode (`src/navigators/Call.tsx`). The title uses its English text; the call
 * controls use the SDK's testIDs.
 */
export const RingingPage = {
  get callForm() {
    return by.id('ringing-call-form');
  },
  get recipientIdsInputField() {
    return by.id('ring-user-ids-input');
  },
  get startCallButton() {
    return by.id('start-ringing-call-button');
  },
  get outgoingCallTitle() {
    return by.text('Calling...');
  },
  get incomingCallTitle() {
    return by.text('Incoming Call...');
  },
  get acceptCallButton() {
    return by.id('stream-accept-call');
  },
  get rejectCallButton() {
    return by.id('stream-reject-call');
  },
};
