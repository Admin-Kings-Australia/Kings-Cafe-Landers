// Executable rehearsal of the phone workflow, not an extra HTTP endpoint.
// Events are inputs from the trusted workflow. Never expose them as model-filled consent fields.
export function readbackGate(proposal, context) {
  if (proposal.result !== 'prepared' || !proposal.readback) throw Error('No read-back');
  const { call, venue, turn } = context;
  let state = 'reading';
  return (event) => {
    if (state === 'closed') return;
    if (event.call !== call || event.venue !== venue || event.action_id !== proposal.action_id) {
      state = 'closed';
      return;
    }
    if (state === 'reading' && event.type === 'readback_completed') {
      state = 'awaiting_guest';
      return;
    }
    const eligible = state === 'awaiting_guest' && event.type === 'explicit_yes' && event.turn > turn;
    state = 'closed';
    if (eligible) return { venue, action_id: proposal.action_id, caller_confirmed: true };
  };
}
