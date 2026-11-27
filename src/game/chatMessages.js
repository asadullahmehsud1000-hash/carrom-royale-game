/*
 * Quick chat: players can only send one of these preset messages (the text and emoji live in the game client).
 * No free text means nothing to moderate, no abuse, no language barrier. Add new ids here AND in the client's CHAT lists.
 */
const CHAT_IDS = [
  'gs', 'nt', 'wp', 'gl', 'hu', 'ty', 'ou', 'gg',          // Good shot! Nice try! Well played! Good luck! Hurry up! Thanks! Oops! GG
  'e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8'           // emoji reactions
];

module.exports = { CHAT_IDS };
