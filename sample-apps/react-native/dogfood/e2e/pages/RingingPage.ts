/**
 * Ringing-call setup, incoming and outgoing screens in the dogfood app's Call mode.
 * Titles use their English text; controls use the app's and SDK's testIDs.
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
