const discoveryService = require("../../services/warom/discoveryService");
const { ok, fail, asyncHandler } = require("../../utils/warom/response");

exports.home = asyncHandler(async (req, res) => {
  const data = await discoveryService.homeFeed(req.userId, {
    limit: Number(req.query.limit) || 40,
    viewerAccountType: req.accountType,
  });
  return ok(res, data);
});

exports.discover = asyncHandler(async (req, res) => {
  try {
    const data = await discoveryService.discoverByLocation(req.userId, {
      country: req.query.country,
      city: req.query.city,
      gender: req.query.gender,
      limit: Number(req.query.limit) || 40,
      viewerAccountType: req.accountType,
      viewerIsVip: require("../../services/warom/vipPerksService").isVipActive(req.user),
    });
    return ok(res, data);
  } catch (err) {
    return fail(res, err.message, err.status || 400);
  }
});
