/**
 * WAROM dual-sided marketplace rules (Users ↔ Chatters).
 * Same-side discovery and interactions are not part of the product model.
 */

const CROSS_SIDE_MESSAGE =
  "WAROM only connects Users with Chatters. Same-side interaction is not allowed.";

const oppositeAccountType = (accountType) =>
  accountType === "chatter" ? "user" : "chatter";

const isCrossSide = (a, b) =>
  (a === "user" && b === "chatter") || (a === "chatter" && b === "user");

/**
 * @param {string} actorType
 * @param {string} targetType
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
const checkCrossSide = (actorType, targetType) => {
  if (!actorType || !targetType) {
    return { ok: false, message: "Account type is required" };
  }
  if (actorType === targetType || !isCrossSide(actorType, targetType)) {
    return { ok: false, message: CROSS_SIDE_MESSAGE };
  }
  return { ok: true };
};

module.exports = {
  CROSS_SIDE_MESSAGE,
  oppositeAccountType,
  isCrossSide,
  checkCrossSide,
};
