const { Op } = require("sequelize");
const { Conversation, Message, User } = require("../../models");
const { orderedPair } = require("../../utils/warom/profile");
const { checkCrossSide } = require("../../utils/warom/accountSides");
const notificationService = require("../../services/warom/notificationService");
const monetizationService = require("../../services/warom/monetizationService");
const { emitToUser, getIo } = require("../../realtime/socket");
const { ok, fail, asyncHandler } = require("../../utils/warom/response");

exports.listConversations = asyncHandler(async (req, res) => {
  const rows = await Conversation.findAll({
    where: {
      [Op.or]: [
        { participant_a_id: req.userId },
        { participant_b_id: req.userId },
      ],
    },
    order: [["last_message_at", "DESC"]],
  });

  // Hide legacy same-side threads (Users ↔ Chatters only).
  const otherIds = rows.map((c) =>
    c.participant_a_id === req.userId ? c.participant_b_id : c.participant_a_id
  );
  const others = await User.findAll({
    where: { id: otherIds },
    attributes: ["id", "account_type"],
  });
  const typeById = Object.fromEntries(others.map((u) => [u.id, u.account_type]));
  const filtered = rows.filter((c) => {
    const otherId =
      c.participant_a_id === req.userId ? c.participant_b_id : c.participant_a_id;
    const otherType = typeById[otherId];
    return checkCrossSide(req.accountType, otherType).ok;
  });
  return ok(res, filtered);
});

exports.openConversation = asyncHandler(async (req, res) => {
  const otherId = req.body.user_id;
  if (!otherId) return fail(res, "user_id is required");
  if (String(otherId) === String(req.userId)) {
    return fail(res, "You cannot chat with yourself", 400);
  }
  const other = await User.findByPk(otherId);
  if (!other || other.status !== "active") return fail(res, "User not found", 404);
  const side = checkCrossSide(req.accountType, other.account_type);
  if (!side.ok) return fail(res, side.message, 403);
  const [a, b] = orderedPair(req.userId, otherId);
  const [conversation] = await Conversation.findOrCreate({
    where: { participant_a_id: a, participant_b_id: b },
  });
  return ok(res, conversation);
});

exports.listMessages = asyncHandler(async (req, res) => {
  const conversation = await Conversation.findByPk(req.params.id);
  if (!conversation) return fail(res, "Conversation not found", 404);
  if (
    ![conversation.participant_a_id, conversation.participant_b_id].includes(
      req.userId
    )
  ) {
    return fail(res, "Forbidden", 403);
  }

  const messages = await Message.findAll({
    where: { conversation_id: conversation.id },
    order: [["created_at", "DESC"]],
    limit: Number(req.query.limit) || 50,
  });
  return ok(res, messages);
});

exports.sendMessage = asyncHandler(async (req, res) => {
  const conversation = await Conversation.findByPk(req.params.id);
  if (!conversation) return fail(res, "Conversation not found", 404);
  if (
    ![conversation.participant_a_id, conversation.participant_b_id].includes(
      req.userId
    )
  ) {
    return fail(res, "Forbidden", 403);
  }

  const {
    message_type = "text",
    body = null,
    media_url = null,
    gift_id = null,
    coin_cost = null,
  } = req.body;

  const peer = await monetizationService.resolvePeer(conversation, req.userId);
  if (!peer) return fail(res, "Conversation peer not found", 404);
  const side = checkCrossSide(req.accountType, peer.account_type);
  if (!side.ok) return fail(res, side.message, 403);

  let charge = null;

  // Users pay when messaging a chatter (or when an explicit coin_cost is provided).
  const shouldCharge =
    peer.account_type === "chatter" &&
    req.accountType === "user" &&
    ["text", "voice", "photo", "video", "sticker", "gif"].includes(message_type);

  if (shouldCharge) {
    try {
      charge = await monetizationService.chargeAndCreditChatter({
        spender: req.user,
        chatter: peer,
        transactionType: "messaging",
        coinCost:
          Number(coin_cost) ||
          monetizationService.defaultCostFor("messaging"),
        referenceType: "messaging",
        description: "Chat message",
        metadata: { conversation_id: conversation.id },
      });
    } catch (err) {
      return fail(res, err.message, 402);
    }
  }

  const message = await Message.create({
    conversation_id: conversation.id,
    sender_id: req.userId,
    message_type,
    body,
    media_url,
    gift_id,
    coin_cost: charge ? charge.cost : 0,
    is_paid_unlock: Boolean(charge),
  });

  if (charge?.hold) {
    await charge.hold.update({ source_id: message.id });
  }

  await conversation.update({
    last_message_at: new Date(),
    last_message_preview: body || message_type,
  });

  const recipientId =
    conversation.participant_a_id === req.userId
      ? conversation.participant_b_id
      : conversation.participant_a_id;

  await notificationService.createNotification({
    userId: recipientId,
    type: "message",
    title: "New message",
    body: body || message_type,
    data: { conversation_id: conversation.id, message_id: message.id },
  });

  const packed = { conversation_id: conversation.id, message };
  try {
    const io = getIo();
    if (io) {
      io.to(`conversation:${conversation.id}`).emit("chat:message", packed);
      emitToUser(recipientId, "chat:message", packed);
    }
  } catch (_err) {
    // realtime optional
  }

  return ok(res, message, "Sent", 201);
});

exports.markRead = asyncHandler(async (req, res) => {
  const conversation = await Conversation.findByPk(req.params.id);
  if (!conversation) return fail(res, "Conversation not found", 404);
  if (
    ![conversation.participant_a_id, conversation.participant_b_id].includes(
      req.userId
    )
  ) {
    return fail(res, "Forbidden", 403);
  }

  const [count] = await Message.update(
    { read_at: new Date() },
    {
      where: {
        conversation_id: conversation.id,
        sender_id: { [Op.ne]: req.userId },
        read_at: null,
      },
    }
  );
  return ok(res, { marked: count });
});
