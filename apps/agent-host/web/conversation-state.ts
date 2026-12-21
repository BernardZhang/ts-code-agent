interface WelcomeState {
  selection: string;
  sending: boolean;
  replyCount: number;
  failedSend: string | undefined;
}

export function showWelcome(state: WelcomeState): boolean {
  return (
    !state.selection &&
    !state.sending &&
    state.replyCount === 0 &&
    !state.failedSend
  );
}
