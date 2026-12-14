const { Op } = require("sequelize");
const { User, Swipe, Block } = require("../../models");
const { publicProfile } = require("../../utils/warom/profile");
const { oppositeAccountType } = require("../../utils/warom/accountSides");

/**
 * Home / Discover only show the opposite side of the marketplace:
 * - Users see Chatters
 * - Chatters see Users
 */
const homeFeed = async (viewerId, { limit = 40, viewerAccountType } = {}) => {
  const viewer = viewerAccountType
    ? { account_type: viewerAccountType }
    : await User.findByPk(viewerId, { attributes: ["account_type"] });
  const targetType = oppositeAccountType(viewer?.account_type || "user");

  const blocked = await Block.findAll({
    where: {
      [Op.or]: [{ blocker_id: viewerId }, { blocked_id: viewerId }],
    },
  });
  const blockedIds = blocked.flatMap((b) => [b.blocker_id, b.blocked_id]);
  const swiped = await Swipe.findAll({
    where: { swiper_id: viewerId },
    attributes: ["target_id"],
  });
  const exclude = new Set([viewerId, ...blockedIds, ...swiped.map((s) => s.target_id)]);

  const users = await User.findAll({
    where: {
      status: "active",
      account_type: targetType,
      id: { [Op.notIn]: [...exclude] },
    },
    order: [
      ["is_online", "DESC"],
      ["is_vip", "DESC"],
      ["last_active_at", "DESC"],
    ],
    limit,
  });

  const online = [];
  const offline = [];
  const trending = [];
  for (const u of users) {
    const profile = publicProfile(u);
    if (u.is_online) online.push(profile);
    else offline.push(profile);
    if (u.is_vip || u.is_verified) trending.push(profile);
  }

  return {
    online,
    offline,
    trending,
    side: targetType,
    viewer_account_type: viewer?.account_type || null,
  };
};

const discoverByLocation = async (
  viewerId,
  { country, city, gender, limit = 40, viewerAccountType, viewerIsVip = false } = {}
) => {
  const viewer = viewerAccountType
    ? { account_type: viewerAccountType, is_vip: viewerIsVip }
    : await User.findByPk(viewerId, {
        attributes: ["account_type", "is_vip", "vip_expires_at"],
      });
  const targetType = oppositeAccountType(viewer?.account_type || "user");

  const where = {
    status: "active",
    account_type: targetType,
    id: { [Op.ne]: viewerId },
  };
  // Never surface the viewer, even if account_type were mis-set.
  if (country) where.country = country;
  if (city) where.city = city;

  // Exclusive filters (gender) are VIP-only.
  if (gender) {
    const { isVipActive } = require("./vipPerksService");
    if (!isVipActive(viewer)) {
      const err = new Error("Gender filter is a VIP exclusive perk");
      err.status = 402;
      throw err;
    }
    where.gender = gender;
  }

  const users = await User.findAll({
    where,
    order: [
      ["is_vip", "DESC"],
      ["is_online", "DESC"],
      ["created_at", "DESC"],
    ],
    limit,
  });
  return users.map(publicProfile);
};

module.exports = { homeFeed, discoverByLocation };
