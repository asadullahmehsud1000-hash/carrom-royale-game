function registerFriendsHandlers(socket, friends) {
  const reply = (acknowledge, result) => { if (typeof acknowledge === 'function') acknowledge(result); };
  const safe = (fn) => async (...args) => {
    const acknowledge = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
    try { reply(acknowledge, await fn(...args)); } catch (error) { console.error('Friend request failed:', error); reply(acknowledge, { ok: false, error: 'Something went wrong. Please try again.' }); }
  };
  socket.on('friend:invite', safe(input => friends.invite(socket, input && input.username)));
  socket.on('friend:code', safe(() => friends.createCode(socket)));
  socket.on('friend:redeem', safe(input => friends.redeem(socket, input && input.code)));
  socket.on('friend:answer', safe(input => friends.answer(socket, input && input.inviteId, Boolean(input && input.accept))));
  socket.on('friend:cancel', safe(input => friends.cancel(socket, input && input.inviteId)));
}

module.exports = { registerFriendsHandlers };
