import crypto from "node:crypto";

export const otpCreate = () => {
  return crypto.randomInt(100000, 1000000).toString();
};
