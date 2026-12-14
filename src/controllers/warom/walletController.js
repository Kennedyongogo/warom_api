const crypto = require("crypto");
const {
  CoinPackage,
  Payment,
  Gift,
  VipPlan,
  LedgerEntry,
  User,
} = require("../../models");
const walletService = require("../../services/warom/walletService");
const paystackService = require("../../services/warom/paystackService");
const { ok, fail, asyncHandler } = require("../../utils/warom/response");

exports.summary = asyncHandler(async (req, res) => {
  const data = await walletService.getWalletSummary(req.user);
  return ok(res, data);
});

const STICKERS = [
  { id: "heart", label: "Heart", media_url: "/uploads/gifts/sticker-heart.svg", coin_cost: 0 },
  { id: "fire", label: "Fire", media_url: "/uploads/gifts/sticker-fire.svg", coin_cost: 0 },
  { id: "wave", label: "Wave", media_url: "/uploads/gifts/sticker-wave.svg", coin_cost: 0 },
  { id: "kiss", label: "Kiss", media_url: "/uploads/gifts/sticker-kiss.svg", coin_cost: 0 },
  { id: "laugh", label: "Laugh", media_url: "/uploads/gifts/sticker-laugh.svg", coin_cost: 0 },
];

const GIFS = [
  { id: "cheer", label: "Cheer", media_url: "https://media.giphy.com/media/artGifsPlaceholder/cheer.gif" },
  { id: "dance", label: "Dance", media_url: "https://media.giphy.com/media/artGifsPlaceholder/dance.gif" },
];

exports.catalogue = asyncHandler(async (_req, res) => {
  const [coinPackages, gifts, vipPlans] = await Promise.all([
    CoinPackage.findAll({ where: { is_active: true }, order: [["sort_order", "ASC"]] }),
    Gift.findAll({ where: { is_active: true }, order: [["sort_order", "ASC"]] }),
    VipPlan.findAll({ where: { is_active: true }, order: [["sort_order", "ASC"]] }),
  ]);
  return ok(res, {
    coinPackages,
    gifts,
    vipPlans,
    stickers: STICKERS,
    gifs: GIFS,
    paystack_public_key: paystackService.publicKey() || null,
    paystack_configured: paystackService.configured(),
  });
});

const creditIfNeeded = async ({ payment, user, packageRow }) => {
  if (payment.status === "success") return payment;
  await payment.update({
    status: "success",
    provider_reference: payment.provider_reference || payment.id,
  });
  await walletService.creditCoinsFromPurchase({
    user,
    packageRow,
    payment,
  });
  await payment.reload();
  return payment;
};

exports.createCoinPurchase = asyncHandler(async (req, res) => {
  const packageRow = await CoinPackage.findByPk(req.body.package_id);
  if (!packageRow || !packageRow.is_active) return fail(res, "Package not found", 404);

  const reference = `warom_${crypto.randomUUID().replace(/-/g, "")}`;
  const payment = await Payment.create({
    user_id: req.userId,
    purpose: "coin_purchase",
    package_id: packageRow.id,
    amount: packageRow.price_amount,
    currency: packageRow.currency || "KES",
    status: "pending",
    provider: "paystack",
    provider_reference: reference,
  });

  // Dev-only simulate when Paystack is not configured.
  const canSimulate =
    req.body.simulate_success === true &&
    (!paystackService.configured() || process.env.NODE_ENV !== "production");

  if (canSimulate) {
    await creditIfNeeded({ payment, user: req.user, packageRow });
    return ok(
      res,
      {
        payment,
        simulated: true,
        authorization_url: null,
      },
      "Coins credited (simulated)",
      201
    );
  }

  if (!paystackService.configured()) {
    return fail(
      res,
      "Paystack is not configured. Set PAYSTACK_SECRET_KEY (and optionally PAYSTACK_PUBLIC_KEY).",
      503
    );
  }

  const email =
    req.user.email ||
    `${req.user.username || "user"}@warom.app`;

  try {
    const init = await paystackService.initializeTransaction({
      email,
      amount: packageRow.price_amount,
      currency: packageRow.currency || "KES",
      reference,
      callbackUrl: req.body.callback_url || process.env.PAYSTACK_CALLBACK_URL || undefined,
      metadata: {
        payment_id: payment.id,
        user_id: req.userId,
        package_id: packageRow.id,
        coins: packageRow.coins,
      },
    });

    await payment.update({
      provider_reference: init.reference || reference,
      raw_payload: {
        access_code: init.access_code,
        authorization_url: init.authorization_url,
      },
    });

    return ok(
      res,
      {
        payment,
        authorization_url: init.authorization_url,
        access_code: init.access_code,
        reference: init.reference || reference,
        public_key: paystackService.publicKey() || null,
      },
      "Payment initialized",
      201
    );
  } catch (err) {
    await payment.update({ status: "failed" });
    return fail(res, err.message || "Could not start Paystack payment", 502);
  }
});

exports.verifyCoinPurchase = asyncHandler(async (req, res) => {
  const reference = req.body.reference || req.query.reference;
  if (!reference) return fail(res, "reference is required");

  const payment = await Payment.findOne({
    where: { provider_reference: reference, user_id: req.userId },
  });
  if (!payment) return fail(res, "Payment not found", 404);
  if (payment.status === "success") {
    return ok(res, { payment, already_credited: true }, "Already credited");
  }

  const packageRow = await CoinPackage.findByPk(payment.package_id);
  if (!packageRow) return fail(res, "Package missing", 404);

  if (!paystackService.configured()) {
    return fail(res, "Paystack is not configured", 503);
  }

  try {
    const verified = await paystackService.verifyTransaction(reference);
    if (verified.status !== "success") {
      await payment.update({ status: "failed" });
      return fail(res, `Payment status: ${verified.status}`, 402);
    }
    const expected = Math.round(Number(packageRow.price_amount) * 100);
    if (Number(verified.amount) !== expected) {
      return fail(res, "Paid amount does not match package price", 400);
    }
    const user = await User.findByPk(payment.user_id);
    await creditIfNeeded({ payment, user, packageRow });
    return ok(res, { payment, verified: true }, "Coins credited");
  } catch (err) {
    return fail(res, err.message || "Verification failed", 502);
  }
});

exports.paystackWebhook = asyncHandler(async (req, res) => {
  const signature = req.headers["x-paystack-signature"];
  if (!paystackService.verifyWebhookSignature(req.rawBody, signature)) {
    return fail(res, "Invalid signature", 401);
  }

  const event = req.body;
  if (event?.event !== "charge.success") {
    return ok(res, { ignored: true });
  }

  const data = event.data || {};
  const reference = data.reference;
  if (!reference) return ok(res, { ignored: true });

  const payment = await Payment.findOne({ where: { provider_reference: reference } });
  if (!payment) return ok(res, { ignored: true, reason: "unknown_reference" });
  if (payment.status === "success") return ok(res, { already_credited: true });

  const packageRow = await CoinPackage.findByPk(payment.package_id);
  const user = await User.findByPk(payment.user_id);
  if (!packageRow || !user) return ok(res, { ignored: true });

  await creditIfNeeded({ payment, user, packageRow });
  return ok(res, { credited: true, payment_id: payment.id });
});

exports.sendGift = asyncHandler(async (req, res) => {
  try {
    const tx = await walletService.sendGift({
      sender: req.user,
      receiverId: req.body.receiver_id,
      giftId: req.body.gift_id,
      conversationId: req.body.conversation_id || null,
    });
    return ok(res, tx, "Gift sent", 201);
  } catch (err) {
    return fail(res, err.message, 400);
  }
});

exports.history = asyncHandler(async (req, res) => {
  const rows = await LedgerEntry.findAll({
    where: { actor_user_id: req.userId },
    order: [["posted_at", "DESC"]],
    limit: Number(req.query.limit) || 50,
  });
  return ok(res, rows);
});
