const crypto = require("crypto");
const axios = require("axios");

const secretKey = () => process.env.PAYSTACK_SECRET_KEY || "";
const publicKey = () => process.env.PAYSTACK_PUBLIC_KEY || "";
const configured = () => Boolean(secretKey());

const headers = () => ({
  Authorization: `Bearer ${secretKey()}`,
  "Content-Type": "application/json",
});

/**
 * Initialize a Paystack transaction. Amount must be in the smallest currency unit (kobo/cents).
 */
const initializeTransaction = async ({
  email,
  amount,
  currency = "KES",
  reference,
  metadata = {},
  callbackUrl,
}) => {
  if (!configured()) {
    throw new Error("Paystack is not configured (PAYSTACK_SECRET_KEY missing)");
  }
  const body = {
    email,
    amount: Math.round(Number(amount) * 100),
    currency,
    reference,
    metadata,
  };
  if (callbackUrl) body.callback_url = callbackUrl;

  const { data } = await axios.post(
    "https://api.paystack.co/transaction/initialize",
    body,
    { headers: headers(), timeout: 20000 }
  );
  if (!data?.status) {
    throw new Error(data?.message || "Paystack initialize failed");
  }
  return data.data;
};

const verifyTransaction = async (reference) => {
  if (!configured()) {
    throw new Error("Paystack is not configured (PAYSTACK_SECRET_KEY missing)");
  }
  const { data } = await axios.get(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: headers(), timeout: 20000 }
  );
  if (!data?.status) {
    throw new Error(data?.message || "Paystack verify failed");
  }
  return data.data;
};

const verifyWebhookSignature = (rawBody, signature) => {
  if (!configured()) return false;
  const hash = crypto
    .createHmac("sha512", secretKey())
    .update(rawBody || "")
    .digest("hex");
  return hash === signature;
};

module.exports = {
  configured,
  publicKey,
  initializeTransaction,
  verifyTransaction,
  verifyWebhookSignature,
};
