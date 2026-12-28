import crypto from "node:crypto";
import express from "express";
import { v2 as cloudinary } from "cloudinary";

const router = express.Router();

const DATA_URI_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

const timingSafeMatch = (a: string, b: string) => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const verifyUtilsSecret = (secretHeader: unknown): boolean => {
  const expected = (process.env.SERVICE_SECRET || "").trim();
  const provided = typeof secretHeader === "string" ? secretHeader : "";
  if (!expected || !provided) return false;
  return timingSafeMatch(provided, expected);
};

const ALLOWED_UPLOAD_FOLDERS = new Set([
  "nextride",
  "nextride/documents",
  "nextride/vehicles",
]);

const verifyBearerJwt = (authHeader: unknown): boolean => {
  const secret = (process.env.JWT_SECRET || "").trim();
  if (!secret || typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return false;
  }

  const token = authHeader.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3) return false;

  const [encodedHeader, encodedPayload, encodedSig] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSig) return false;
  try {
    const headerJson = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8"),
    );
    if (headerJson?.alg !== "HS256") return false;

    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest("base64url");

    if (!timingSafeMatch(encodedSig, expectedSig)) return false;

    const payloadJson = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    );
    if (
      typeof payloadJson?.exp === "number" &&
      payloadJson.exp * 1000 <= Date.now()
    ) {
      return false;
    }

    return Boolean(payloadJson?.user?._id || payloadJson?._id || payloadJson?.sub);
  } catch {
    return false;
  }
};

router.post("/signature", (req, res) => {
  const isAuthorized =
    verifyUtilsSecret(req.headers["x-service-secret"]) ||
    verifyBearerJwt(req.headers.authorization);

  if (!isAuthorized) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const requestedFolder =
    typeof req.body?.folder === "string" ? req.body.folder.trim() : "nextride";
  const folder = ALLOWED_UPLOAD_FOLDERS.has(requestedFolder)
    ? requestedFolder
    : "nextride";

  const cloudName = (process.env.CLOUDINARTY_CLOUD_NAME || "").trim();
  const apiKey = (process.env.CLOUDINARTY_API_KEY || "").trim();
  const apiSecret = (process.env.CLOUDINARTY_API_SECRET || "").trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return res.status(500).json({ message: "Cloudinary credentials not configured" });
  }

  const timestamp = Math.round(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request(
    { timestamp, folder },
    apiSecret,
  );

  return res.status(200).json({
    success: true,
    signature,
    timestamp,
    folder,
    cloudName,
    apiKey,
  });
});

router.post("/upload", async (req, res) => {
  try {
    if (!verifyUtilsSecret(req.headers["x-service-secret"])) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const { fileBase64Image } = req.body;
    if (
      typeof fileBase64Image !== "string" ||
      !DATA_URI_IMAGE_REGEX.test(fileBase64Image)
    ) {
      return res.status(400).json({
        message: "Valid base64 image data URI is required",
      });
    }
    const cloud = await cloudinary.uploader.upload(fileBase64Image, {
      folder: "nextride",
    });
    res.status(200).json({ url: cloud.secure_url, public_id: cloud.public_id });
  } catch (error) {
    console.error("Error uploading image to Cloudinary:", error);
    res.status(500).json({ message: "Failed to upload image" });
  }
});

router.delete("/delete", async (req, res) => {
  try {
    if (!verifyUtilsSecret(req.headers["x-service-secret"])) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const { publicId } = req.body;
    if (typeof publicId !== "string" || !publicId.trim()) {
      return res.status(400).json({
        message: "No public_id provided for deletion in Cloudinary service",
      });
    }
    await cloudinary.uploader.destroy(publicId.trim());
    res.status(200).json({ message: "Image deleted successfully" });
  } catch (error) {
    console.error("Error deleting image from Cloudinary:", error);
    res.status(500).json({ message: "Failed to delete image" });
  }
});

router.post("/upload-multiple", async (req, res) => {
  try {
    if (!verifyUtilsSecret(req.headers["x-service-secret"])) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const { files } = req.body;

    if (!files || !Array.isArray(files) || files.length === 0 || files.length > 5) {
      return res.status(400).json({
        message: "Provide between 1 and 5 valid image files",
      });
    }

    for (const fileBase64Image of files) {
      if (
        typeof fileBase64Image !== "string" ||
        !DATA_URI_IMAGE_REGEX.test(fileBase64Image)
      ) {
        return res.status(400).json({
          message: "All files must be valid base64 image data URIs",
        });
      }
    }

    const uploadPromises = files.map((fileBase64Image: string) =>
      cloudinary.uploader.upload(fileBase64Image, {
        folder: "nextride",
      }),
    );

    const results = await Promise.all(uploadPromises);

    const response = results.map((file) => ({
      url: file.secure_url,
      public_id: file.public_id,
    }));

    return res.status(200).json({
      message: "Files uploaded successfully 🚀",
      data: response,
    });
  } catch (error) {
    console.error("Multiple Upload Error:", error);

    return res.status(500).json({
      message: "Failed to upload images",
    });
  }
});

export default router;
