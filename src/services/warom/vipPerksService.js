const { Op } = require("sequelize");
const { Swipe } = require("../../models");

const FREE_DAILY_LIKES = Number(process.env.FREE_DAILY_LIKES || 25);

const isVipActive = (user) => {
  if (!user?.is_vip) return false;
  if (!user.vip_expires_at) return true;
  return new Date(user.vip_expires_at).getTime() > Date.now();
};

const perksFor = (user) => {
  const vip = isVipActive(user);
  return {
    is_vip: vip,
    higher_visibility: vip,
    unlimited_likes: vip,
    exclusive_filters: vip,
    priority_matching: vip,
    vip_badge: vip,
    daily_like_limit: vip ? null : FREE_DAILY_LIKES,
  };
};

const countLikesToday = async (userId) => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return Swipe.count({
    where: {
      swiper_id: userId,
      action: "like",
      updated_at: { [Op.gte]: start },
    },
  });
};

/**
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>}
 */
const assertCanLike = async (user) => {
  const perks = perksFor(user);
  if (perks.unlimited_likes) return { ok: true };
  const used = await countLikesToday(user.id);
  if (used >= FREE_DAILY_LIKES) {
    return {
      ok: false,
      message: `Daily like limit reached (${FREE_DAILY_LIKES}). Upgrade to VIP for unlimited likes.`,
    };
  }
  return { ok: true, used, limit: FREE_DAILY_LIKES };
};

module.exports = {
  FREE_DAILY_LIKES,
  isVipActive,
  perksFor,
  countLikesToday,
  assertCanLike,
};
